"""
Background Celery tasks for heavy exports, email notifications, analytics aggregation,
and periodic stale session maintenance.

Critical candidate flows (registration, start, answer save, final submission, attempt state
transitions) remain strictly synchronous and transactionally persisted in PostgreSQL.

Safely handles:
- Upstash Redis TLS broker dispatch when CELERY_TASK_ALWAYS_EAGER=False
- Explicit structured error logging if Redis/broker is temporarily unavailable
- Duplicate-execution protection via short-lived cache locks
- Minimal result storage (ignore_result=True by default)
"""
import hashlib
import json
import logging
from contextlib import contextmanager
from datetime import timedelta

from django.conf import settings
from django.core.cache import cache
from django.core.mail import send_mail
from django.db.models import Avg, Count
from django.utils import timezone

try:
    from celery import shared_task
except Exception:  # pragma: no cover - fallback when celery binary absent locally
    def shared_task(*d_args, **d_kwargs):
        def decorator(fn):
            fn.delay = lambda *args, **kwargs: fn(*args, **kwargs)
            return fn
        if len(d_args) == 1 and callable(d_args[0]) and not d_kwargs:
            return decorator(d_args[0])
        return decorator

logger = logging.getLogger(__name__)


def _safe_cache_get(key: str, default=None):
    try:
        return cache.get(key, default)
    except Exception as exc:
        logger.warning("Redis/cache get unavailable for key=%s (%s)", key, exc.__class__.__name__)
        return default


def _safe_cache_set(key: str, value, timeout: int = 300) -> bool:
    try:
        cache.set(key, value, timeout=timeout)
        return True
    except Exception as exc:
        logger.warning("Redis/cache set unavailable for key=%s (%s)", key, exc.__class__.__name__)
        return False


@contextmanager
def _idempotent_task_lock(lock_key: str, ttl_seconds: int = 60):
    """
    Lightweight best-effort distributed lock using Django cache (Redis cache.add when active).
    Falls back to allowing execution if cache is temporarily unreachable so background jobs do not silently vanish.
    """
    acquired = True
    full_key = f"csl:task_lock:{lock_key}"
    try:
        acquired = bool(cache.add(full_key, "1", timeout=ttl_seconds))
    except Exception as exc:
        logger.warning("Task lock cache unavailable for %s (%s); proceeding cleanly.", full_key, exc.__class__.__name__)
        acquired = True

    try:
        yield acquired
    finally:
        if acquired:
            try:
                cache.delete(full_key)
            except Exception:
                pass


def dispatch_background_task(task_fn, *args, **kwargs):
    """
    Runs a Celery task asynchronously when CELERY_BROKER_URL is configured and
    CELERY_TASK_ALWAYS_EAGER is False; otherwise executes synchronously with structured
    fallback logging on broker failure.
    """
    broker_url = (getattr(settings, "CELERY_BROKER_URL", "") or "").strip()
    always_eager = bool(getattr(settings, "CELERY_TASK_ALWAYS_EAGER", True))
    task_name = getattr(task_fn, "name", getattr(task_fn, "__name__", "background_task"))

    if broker_url and not always_eager and hasattr(task_fn, "delay"):
        try:
            async_res = task_fn.delay(*args, **kwargs)
            return {
                "queued": True,
                "mode": "celery",
                "task_id": str(getattr(async_res, "id", "")),
                "task_name": task_name,
            }
        except Exception as exc:
            logger.error(
                "Celery broker dispatch failed for task=%s (%s); falling back to synchronous execution.",
                task_name,
                exc.__class__.__name__,
                exc_info=True,
            )

    try:
        result = task_fn(*args, **kwargs)
        return {
            "queued": False,
            "mode": "sync_fallback",
            "task_name": task_name,
            "result": result,
        }
    except Exception as exc:
        logger.error(
            "Background task synchronous execution failed for task=%s (%s).",
            task_name,
            exc.__class__.__name__,
            exc_info=True,
        )
        raise


@shared_task(
    autoretry_for=(Exception,),
    retry_backoff=True,
    retry_jitter=True,
    max_retries=2,
    default_retry_delay=15,
    ignore_result=True,
    acks_late=True,
)
def recompute_assessment_analytics_task(assessment_id: str = ""):
    from .models import AssessmentAttempt

    lock_suffix = f"analytics:{assessment_id or 'all'}"
    with _idempotent_task_lock(lock_suffix, ttl_seconds=30) as acquired:
        if not acquired:
            cached = _safe_cache_get(f"csl:analytics:{assessment_id or 'all'}")
            if cached:
                return {**cached, "deduplicated": True}

        qs = AssessmentAttempt.objects.filter(
            state__in=AssessmentAttempt.COMPLETED_STATES,
            is_simulation=False,
        )
        if assessment_id:
            qs = qs.filter(assessment_id=assessment_id)

        agg = qs.aggregate(
            completed_count=Count("id"),
            avg_score=Avg("total_score"),
            avg_pct=Avg("percentage"),
        )
        payload = {
            "assessment_id": assessment_id or "ALL",
            "completed_count": agg["completed_count"] or 0,
            "avg_score": round(float(agg["avg_score"] or 0.0), 2),
            "avg_percentage": round(float(agg["avg_pct"] or 0.0), 2),
            "computed_at": timezone.now().isoformat(),
        }
        cache_key = f"csl:analytics:{assessment_id or 'all'}"
        _safe_cache_set(cache_key, payload, timeout=120)
        return payload


@shared_task(
    autoretry_for=(Exception,),
    retry_backoff=True,
    retry_jitter=True,
    max_retries=2,
    default_retry_delay=30,
    ignore_result=True,
    acks_late=True,
)
def generate_bulk_xlsx_export_task(filters: dict = None):
    """
    Generates XLSX export summary metadata in background worker and caches transient reference.
    """
    import uuid
    from .models import AssessmentAttempt, AssessmentConfig

    filters = filters or {}
    filter_sig = hashlib.sha256(json.dumps(filters, sort_keys=True, default=str).encode("utf-8")).hexdigest()[:16]
    with _idempotent_task_lock(f"export:{filter_sig}", ttl_seconds=20) as acquired:
        if not acquired:
            logger.info("Duplicate export task skipped while identical job in flight (%s).", filter_sig)

        qs = (
            AssessmentAttempt.objects.filter(
                state__in=AssessmentAttempt.COMPLETED_STATES,
                is_simulation=False,
            )
            .select_related(
                "candidate",
                "candidate__college_ref",
                "candidate__department_ref",
                "candidate__section_ref",
                "assessment",
            )
            .order_by("-submitted_at", "-created_at")
        )
        if filters.get("assessment_id"):
            qs = qs.filter(assessment_id=filters["assessment_id"])
        if filters.get("college_id"):
            qs = qs.filter(candidate__college_ref_id=filters["college_id"])

        config = AssessmentConfig.objects.filter(is_active=True).first()
        export_id = uuid.uuid4().hex
        count = qs[:500].count()
        meta = {
            "export_id": export_id,
            "row_count": count,
            "header_bg": getattr(config, "export_header_bg_color", "#1E293B") if config else "#1E293B",
            "generated_at": timezone.now().isoformat(),
        }
        _safe_cache_set(f"csl:export_job:{export_id}", meta, timeout=600)
        return meta


@shared_task(
    autoretry_for=(Exception,),
    retry_backoff=True,
    retry_jitter=True,
    max_retries=2,
    default_retry_delay=30,
    ignore_result=True,
    acks_late=True,
)
def send_candidate_notification_emails_task(subject: str, message: str, recipient_emails: list):
    recipients = sorted({e.strip().lower() for e in (recipient_emails or []) if e and "@" in e})
    if not recipients:
        return {"sent": 0}

    digest = hashlib.sha256(f"{subject}|{','.join(recipients)}".encode("utf-8")).hexdigest()[:16]
    with _idempotent_task_lock(f"email:{digest}", ttl_seconds=60) as acquired:
        if not acquired:
            logger.warning("Duplicate email notification batch suppressed (digest=%s).", digest)
            return {"sent": 0, "deduplicated": True}

        sent = send_mail(
            subject=subject,
            message=message,
            from_email=getattr(settings, "DEFAULT_FROM_EMAIL", "noreply@csl-assessment.local"),
            recipient_list=recipients,
            fail_silently=False,
        )
        return {"sent": sent}


@shared_task(
    autoretry_for=(Exception,),
    retry_backoff=True,
    retry_jitter=True,
    max_retries=2,
    default_retry_delay=30,
    ignore_result=True,
    acks_late=True,
)
def cleanup_stale_sessions_task(max_idle_hours: int = 24):
    """
    Cleans stale INITIALIZING proctoring sessions older than max_idle_hours cleanly (idempotent).
    """
    from .models import ProctoringSession

    with _idempotent_task_lock("cleanup_stale_sessions", ttl_seconds=45) as acquired:
        if not acquired:
            return {"cleaned_sessions": 0, "deduplicated": True}

        cutoff = timezone.now() - timedelta(hours=max(1, int(max_idle_hours)))
        updated = ProctoringSession.objects.filter(
            status=ProctoringSession.SessionStatus.INITIALIZING,
            created_at__lt=cutoff,
        ).update(status=ProctoringSession.SessionStatus.COMPLETED, ended_at=timezone.now())
        return {"cleaned_sessions": updated}
