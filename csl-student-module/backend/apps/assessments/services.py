import csv
import logging
import time
import io
import random
import re
from collections import defaultdict
from datetime import timedelta
from django.db import transaction, models
from django.utils import timezone
from rest_framework.exceptions import ValidationError, PermissionDenied, NotFound

from .models import (
    QuestionBank,
    AssessmentConfig,
    College,
    Assessment,
    Candidate,
    AssessmentAttempt,
    AttemptQuestionSnapshot,
    IntegrityEvent,
    AssessmentAuditLog,
)
from .tokens import verify_attempt_ownership

logger = logging.getLogger(__name__)

def log_assessment_audit(
    action: str,
    entity_type: str,
    entity_id: str,
    user=None,
    details=None,
    is_reversible: bool = False,
    previous_state: dict = None,
    new_state: dict = None,
):
    """
    Persists an immutable audit log entry for administrative actions,
    with snapshot states for safe reversible Undo operations.
    """
    user_name = "System"
    if user and getattr(user, "is_authenticated", False):
        user_name = user.get_full_name() or user.username or "Administrator"

    reversal_status = (
        AssessmentAuditLog.ReversalStatus.REVERSIBLE
        if is_reversible
        else AssessmentAuditLog.ReversalStatus.NOT_REVERSIBLE
    )

    return AssessmentAuditLog.objects.create(
        action=action,
        entity_type=entity_type,
        entity_id=str(entity_id),
        performed_by=user if (user and getattr(user, "is_authenticated", False)) else None,
        performed_by_name=user_name,
        details=details or {},
        is_reversible=is_reversible,
        reversal_status=reversal_status,
        previous_state=previous_state or {},
        new_state=new_state or {},
    )


def undo_administrative_action(log_id: int, user):
    """
    Executes a controlled, safe compensating action to reverse a previous administrative operation.
    Enforces business rules and records a new audit event.
    """
    from django.utils import timezone
    from .models import Assessment, College, QuestionBank, QuestionPool, QuestionPoolItem, Drive

    log = AssessmentAuditLog.objects.filter(id=log_id).first()
    if not log:
        return False, f"Audit log record #{log_id} not found.", {}

    if not log.is_reversible:
        return False, f"Action '{log.get_action_display()}' is not reversible.", {}

    if log.reversal_status == AssessmentAuditLog.ReversalStatus.REVERSED:
        return False, f"Action #{log_id} has already been reversed.", {}

    prev = log.previous_state or {}
    success = False
    message = ""
    reversal_details = {"original_log_id": log.id, "original_action": log.action}

    with transaction.atomic():
        if log.action in [AssessmentAuditLog.Action.ASSESSMENT_UPDATED, AssessmentAuditLog.Action.ASSESSMENT_CREATED]:
            assessment = Assessment.objects.filter(id=log.entity_id).first()
            if not assessment:
                return False, f"Target assessment '{log.entity_id}' no longer exists.", {}
            for field in ["title", "description", "status", "duration_minutes", "total_marks", "close_policy", "visibility", "access_code"]:
                if field in prev:
                    setattr(assessment, field, prev[field])
            assessment.save()
            success = True
            message = f"Assessment '{assessment.title}' restored to previous state."
            reversal_details["restored_fields"] = list(prev.keys())

        elif log.action == AssessmentAuditLog.Action.ASSESSMENT_ARCHIVED:
            assessment = Assessment.objects.filter(id=log.entity_id).first()
            if not assessment:
                return False, f"Target assessment '{log.entity_id}' no longer exists.", {}
            prev_status = prev.get("status", Assessment.Status.DRAFT)
            assessment.status = prev_status
            assessment.save(update_fields=["status"])
            success = True
            message = f"Assessment '{assessment.title}' unarchived (status restored to {prev_status})."

        elif log.action == AssessmentAuditLog.Action.COLLEGE_ASSIGNED:
            assessment = Assessment.objects.filter(id=log.entity_id).first()
            college_id = log.details.get("college_id") or prev.get("college_id")
            if assessment and college_id:
                assessment.eligible_colleges.remove(college_id)
                success = True
                message = f"College assignment removed from assessment '{assessment.title}'."

        elif log.action == AssessmentAuditLog.Action.COLLEGE_REMOVED:
            assessment = Assessment.objects.filter(id=log.entity_id).first()
            college_id = log.details.get("college_id") or prev.get("college_id")
            if assessment and college_id:
                assessment.eligible_colleges.add(college_id)
                success = True
                message = f"College assignment restored to assessment '{assessment.title}'."

        elif log.action in [AssessmentAuditLog.Action.QUESTION_ARCHIVED, AssessmentAuditLog.Action.QUESTION_UNARCHIVED]:
            question = QuestionBank.objects.filter(id=log.entity_id).first()
            if not question:
                return False, f"Question #{log.entity_id} no longer exists.", {}
            question.is_archived = prev.get("is_archived", False)
            question.is_active = prev.get("is_active", True)
            question.save(update_fields=["is_archived", "is_active"])
            success = True
            message = f"Question #{question.id} archive state reversed."

        elif log.action in [AssessmentAuditLog.Action.DRIVE_UPDATED, AssessmentAuditLog.Action.DRIVE_ARCHIVED]:
            drive = Drive.objects.filter(id=log.entity_id).first()
            if not drive:
                return False, f"Drive '{log.entity_id}' no longer exists.", {}
            for field in ["name", "status", "visibility", "description"]:
                if field in prev:
                    setattr(drive, field, prev[field])
            drive.save()
            success = True
            message = f"Drive '{drive.name}' restored to previous state."

        else:
            return False, f"Reversal handler not defined for action '{log.action}'.", {}

        if success:
            reversal_event = AssessmentAuditLog.objects.create(
                action=AssessmentAuditLog.Action.ACTION_REVERSED,
                entity_type=log.entity_type,
                entity_id=log.entity_id,
                performed_by=user if (user and getattr(user, "is_authenticated", False)) else None,
                performed_by_name=(user.get_full_name() or user.username) if user else "System",
                details=reversal_details,
                is_reversible=False,
                reversal_status=AssessmentAuditLog.ReversalStatus.NOT_REVERSIBLE,
            )
            log.reversal_status = AssessmentAuditLog.ReversalStatus.REVERSED
            log.reversed_at = timezone.now()
            log.reversed_by = user if (user and getattr(user, "is_authenticated", False)) else None
            log.reversed_by_log = reversal_event
            log.save(update_fields=["reversal_status", "reversed_at", "reversed_by", "reversed_by_log"])

            return True, message, {"reversal_log_id": reversal_event.id}

    return False, "Failed to reverse action.", {}


def get_or_create_default_config():
    config = AssessmentConfig.objects.filter(is_active=True).first()
    if not config:
        config = AssessmentConfig.objects.create(
            title="CSL Initial Assessment",
            description="50-mark balanced aptitude and coding fundamentals assessment.",
            duration_minutes=60,
            total_marks=50,
            aptitude_count=25,
            coding_count=25,
            max_attempts=1,
            max_tab_switches_warning=2,
            auto_submit_on_tab_limit=True,
            is_active=True,
        )
    return config


def get_or_create_default_assessment():
    assessment = Assessment.objects.filter(code="CSL-INITIAL-01").first()
    if not assessment:
        config = get_or_create_default_config()
        assessment = Assessment.objects.create(
            code="CSL-INITIAL-01",
            title=config.title,
            description=config.description,
            status=Assessment.Status.OPEN,
            duration_minutes=config.duration_minutes,
            total_marks=config.total_marks,
            aptitude_count=config.aptitude_count,
            coding_count=config.coding_count,
            max_attempts=config.max_attempts,
            max_tab_switches_warning=config.max_tab_switches_warning,
            auto_submit_on_tab_limit=config.auto_submit_on_tab_limit,
        )
    colleges = College.objects.filter(is_active=True)
    if colleges.exists():
        assessment.eligible_colleges.add(*colleges)
    return assessment


def get_assessment_available_questions_qs(assessment: Assessment):
    """
    Returns QuerySet of questions explicitly available to this assessment:
    - Questions linked directly via assessment.questions
    - Questions included in QuestionPools linked via assessment.pool_sources
    NEVER silently falls back to the unassigned QuestionBank for an assessment.
    """
    if not assessment or not assessment.pk:
        return QuestionBank.objects.filter(is_active=True, is_global=True)

    if not hasattr(assessment, "_cached_available_q_ids"):
        direct_ids = set(assessment.questions.filter(is_active=True).values_list("id", flat=True))
        pool_ids = set(
            QuestionBank.objects.filter(
                pool_items__pool__assessment_sources__assessment=assessment,
                pool_items__pool__is_active=True,
                is_active=True,
            ).values_list("id", flat=True)
        )
        assessment._cached_available_q_ids = direct_ids | pool_ids

    combined_ids = assessment._cached_available_q_ids
    if not combined_ids:
        return QuestionBank.objects.filter(is_active=True, is_global=True)
    return QuestionBank.objects.filter(id__in=combined_ids, is_active=True)


def validate_question_bank_sufficiency(aptitude_count: int = None, coding_count: int = None, assessment: Assessment = None):
    """
    Checks that the Question Bank or assessment question pool contains enough active questions for each section.
    Supports dynamic section allocations with fallback to legacy aptitude and coding counts.
    Never silently serves unrelated global questions when an assessment has no assigned pool.
    """
    if assessment and assessment.pk:
        available_qs = get_assessment_available_questions_qs(assessment)
        has_assessment_questions = available_qs.exists()
        scope_name = f"question pool for '{assessment.title}' ({assessment.code})"
    else:
        available_qs = QuestionBank.objects.filter(is_active=True, is_global=True)
        has_assessment_questions = False
        scope_name = "bank"

    errors = []

    allocations = (
        list(assessment.section_allocations.select_related("section").all())
        if (assessment and assessment.pk)
        else []
    )

    if allocations:
        if sum(alloc.question_count for alloc in allocations) <= 0:
            raise ValidationError({"bank_error": "Assessment has no configured sections or questions."})
        from .section_inheritance_service import (
            get_section_question_count_for_assessment,
            inspect_pool_sections,
        )
        from .models import AssessmentPoolSectionMapping

        for alloc in allocations:
            sec = alloc.section
            needed = alloc.question_count
            if needed <= 0:
                continue
            if assessment and assessment.pk:
                available = get_section_question_count_for_assessment(assessment, sec)
                # Also validate any explicit per-group question_quota constraints
                group_mappings = list(
                    AssessmentPoolSectionMapping.objects.filter(
                        assessment=assessment,
                        target_section=sec,
                        is_enabled=True,
                        question_quota__gt=0,
                    ).select_related("pool_source__pool", "source_section")
                )
                for gm in group_mappings:
                    grp_stats = inspect_pool_sections(gm.pool_source.pool)
                    grp_avail = next(
                        (s["available_questions_count"] for s in grp_stats if s["section_id"] == gm.source_section_id),
                        0,
                    )
                    if grp_avail < int(gm.question_quota or 0):
                        errors.append(
                            f"Insufficient '{gm.source_section.name}' questions in pool '{gm.pool_source.pool.name}' "
                            f"mapped to '{sec.name}': found {grp_avail}, requires {gm.question_quota}."
                        )
            else:
                sec_q_filter = (
                    models.Q(section=sec)
                    | models.Q(section_type__iexact=sec.code)
                    | models.Q(section_type__iexact=sec.name)
                    | models.Q(section__code__iexact=sec.code)
                    | models.Q(section__name__iexact=sec.name)
                )
                available = available_qs.filter(sec_q_filter).distinct().count()

            if available < needed:
                shortage = needed - available
                errors.append(
                    f"Insufficient '{sec.name}' ({sec.code}) questions in {scope_name}: found {available}, requires {needed} (shortage of {shortage})."
                )
    else:
        if assessment and assessment.delivery_mode == Assessment.DeliveryMode.CODING:
            apt_count = 0
            cod_count = coding_count if coding_count is not None else (assessment.coding_count if assessment else 1)
        else:
            apt_count = aptitude_count if aptitude_count is not None else (assessment.aptitude_count if assessment else 25)
            cod_count = coding_count if coding_count is not None else (assessment.coding_count if assessment else 25)
        if apt_count == 0 and cod_count == 0:
            raise ValidationError({"bank_error": "Assessment has no configured sections or questions."})

        apt_filter = (
            models.Q(section_type__iexact=QuestionBank.SectionType.APTITUDE)
            | models.Q(section__code__iexact="APTITUDE")
        )
        cod_filter = (
            models.Q(section_type__iexact=QuestionBank.SectionType.CODING)
            | models.Q(section__code__iexact="CODING")
        )

        active_aptitude = available_qs.filter(apt_filter).distinct().count()
        active_coding = available_qs.filter(cod_filter).distinct().count()

        if active_aptitude < apt_count:
            shortage = apt_count - active_aptitude
            errors.append(
                f"Insufficient aptitude questions in {scope_name}: found {active_aptitude}, requires {apt_count} (shortage of {shortage})."
            )
        if active_coding < cod_count:
            shortage = cod_count - active_coding
            errors.append(
                f"Insufficient coding questions in {scope_name}: found {active_coding}, requires {cod_count} (shortage of {shortage})."
            )

    if errors:
        raise ValidationError({"bank_error": " ".join(errors)})
    return True


def _stratified_sample_questions(qs, required_count: int):
    """Stratified difficulty-balanced random selection without duplicate questions."""
    buckets = defaultdict(list)
    for q in qs:
        buckets[q.difficulty].append(q)

    for key in buckets:
        random.shuffle(buckets[key])

    selected = []
    bucket_keys = list(buckets.keys())
    random.shuffle(bucket_keys)

    changed = True
    while len(selected) < required_count and changed:
        changed = False
        for key in bucket_keys:
            if len(selected) >= required_count:
                break
            if buckets[key]:
                selected.append(buckets[key].pop())
                changed = True

    if len(selected) < required_count:
        leftover = []
        for key in bucket_keys:
            leftover.extend(buckets[key])
        random.shuffle(leftover)
        selected.extend(leftover[: required_count - len(selected)])

    random.shuffle(selected)
    return selected[:required_count]


def select_balanced_questions(
    section_type,
    required_count: int,
    assessment: Assessment = None,
    section_obj=None,
    exclude_question_ids: set = None,
    has_pool_questions: bool = None,
):
    """
    Selects exactly required_count questions distributed evenly across available difficulty levels.
    - Scopes strictly to assessment pool (direct questions + linked QuestionPools + per-assessment mappings).
    - Fully supports dynamic AssessmentSection instances or section codes.
    - Excludes previously selected question IDs to guarantee global uniqueness.
    - Uses round-robin stratified sampling across available difficulty groups.
    - The presence of additional questions in the pool never causes failure.
    """
    if required_count <= 0:
        return []

    # Resolve section object or code
    sec = section_obj
    sec_code = None
    sec_name = None

    if sec is not None:
        sec_code = getattr(sec, "code", str(sec))
        sec_name = getattr(sec, "name", sec_code)
    elif hasattr(section_type, "code"):
        sec = section_type
        sec_code = sec.code
        sec_name = getattr(sec, "name", sec_code)
    else:
        sec_code = str(section_type)
        sec_name = sec_code

    if assessment and assessment.pk and sec is not None:
        from .section_inheritance_service import get_mapped_questions_qs_for_section
        query = (
            get_mapped_questions_qs_for_section(assessment, sec)
            .select_related("programming_details", "section")
            .prefetch_related("programming_details__test_cases")
        )
    else:
        if sec is not None:
            q_filter = (
                models.Q(section=sec)
                | models.Q(section_type__iexact=sec_code)
                | models.Q(section_type__iexact=sec_name)
                | models.Q(section__code__iexact=sec_code)
                | models.Q(section__name__iexact=sec_name)
            )
        else:
            q_filter = (
                models.Q(section_type__iexact=sec_code)
                | models.Q(section_type__iexact=sec_name)
                | models.Q(section__code__iexact=sec_code)
                | models.Q(section__name__iexact=sec_code)
                | models.Q(section__name__iexact=sec_name)
            )

        if assessment and assessment.pk:
            base_qs = get_assessment_available_questions_qs(assessment).select_related("programming_details").prefetch_related("programming_details__test_cases")
        else:
            base_qs = QuestionBank.objects.filter(is_active=True, is_global=True).select_related("programming_details").prefetch_related("programming_details__test_cases")

        query = base_qs.filter(q_filter, is_active=True)

    if exclude_question_ids:
        query = query.exclude(id__in=exclude_question_ids)

    # Distinct query and unique dictionary map
    raw_qs = list(query.distinct())
    unique_map = {q.id: q for q in raw_qs}
    qs = list(unique_map.values())

    if len(qs) < required_count:
        scope = f"in pool for '{assessment.title}'" if assessment else "in bank"
        shortage = required_count - len(qs)
        if sec_code in ["APTITUDE", "CODING"]:
            err_msg = f"Insufficient {sec_code.lower()} questions in {scope}: found {len(qs)}, requires {required_count} (shortage of {shortage})."
        else:
            err_msg = f"Insufficient '{sec_name}' ({sec_code}) questions {scope}: found {len(qs)}, requires {required_count} (shortage of {shortage})."
        raise ValidationError({"bank_error": err_msg})

    return _stratified_sample_questions(qs, required_count)


# ==============================================================================
# ASSESSMENT LIFECYCLE MANAGEMENT
# ==============================================================================

@transaction.atomic
def prepare_assessment(assessment: Assessment, user=None):
    """
    Validates question sufficiency (for MCQ) or PDF document (for PDF_CODING)
    and eligible colleges, transitioning DRAFT -> READY.
    """
    if assessment.delivery_mode == Assessment.DeliveryMode.PDF_CODING:
        if not hasattr(assessment, "pdf_document") or assessment.pdf_document is None:
            raise ValidationError({"detail": "Cannot prepare a PDF Coding Assessment without an uploaded PDF question paper."})
    else:
        # If assessment has section allocations configured, questions MUST be sourced from assigned pool/questions
        if assessment.section_allocations.exists():
            direct_cnt = assessment.questions.filter(is_active=True).count()
            pool_cnt = QuestionBank.objects.filter(
                pool_items__pool__assessment_sources__assessment=assessment,
                pool_items__pool__is_active=True,
                is_active=True,
            ).count()
            if (direct_cnt + pool_cnt) == 0:
                raise ValidationError({"bank_error": f"Insufficient questions in pool for '{assessment.title}': found 0. Please assign question pools or direct questions."})
        validate_question_bank_sufficiency(assessment=assessment)

    previous_status = assessment.status
    assessment.status = Assessment.Status.READY
    assessment.save(update_fields=["status", "updated_at"])

    log_assessment_audit(
        action=AssessmentAuditLog.Action.ASSESSMENT_PREPARED,
        entity_type="ASSESSMENT",
        entity_id=str(assessment.id),
        user=user,
        details={"previous_status": previous_status, "new_status": Assessment.Status.READY},
    )
    return assessment


@transaction.atomic
def open_assessment(assessment: Assessment, user=None):
    """
    Opens an assessment for candidate attempts.
    Validates question bank sufficiency and eligible colleges.
    """
    if assessment.status == Assessment.Status.ARCHIVED:
        raise ValidationError({"detail": f"Cannot open archived assessment '{assessment.title}'. Please unarchive it first."})

    if assessment.delivery_mode == Assessment.DeliveryMode.PDF_CODING:
        if not hasattr(assessment, "pdf_document") or assessment.pdf_document is None:
            raise ValidationError({"detail": "Cannot open a PDF Coding Assessment without an uploaded PDF question paper."})
    else:
        validate_question_bank_sufficiency(assessment=assessment)

    if not assessment.eligible_colleges.exists() and not assessment.assessment_drives.exists():
        if assessment.code not in ["COLLEGE-FREE", "NO-COLLEGE-ASSESS"] and not assessment.code.startswith("COLLEGE-FREE"):
            raise ValidationError({"detail": "Cannot open assessment without assigning at least one participating college or associated drive."})

    previous_status = assessment.status
    now = timezone.now()

    assessment.status = Assessment.Status.OPEN
    assessment.opened_at = now
    assessment.opened_by = user if (user and getattr(user, "is_authenticated", False)) else None
    assessment.closed_at = None
    assessment.closed_by = None
    assessment.save(update_fields=["status", "opened_at", "opened_by", "closed_at", "closed_by", "updated_at"])

    log_assessment_audit(
        action=AssessmentAuditLog.Action.ASSESSMENT_OPENED,
        entity_type="ASSESSMENT",
        entity_id=str(assessment.id),
        user=user,
        details={
            "previous_status": previous_status,
            "opened_at": now.isoformat(),
            "eligible_colleges_count": assessment.eligible_colleges.count(),
        },
    )
    return assessment


@transaction.atomic
def close_assessment(assessment: Assessment, user=None, close_policy=None):
    """
    Closes an assessment. Enforces close policy:
    - ALLOW_FINISH: In-progress attempts can finish before their individual deadlines.
    - STRICT_CUTOFF: Any active in-progress attempts are immediately finalized.
    """
    if assessment.status != Assessment.Status.OPEN and assessment.status != Assessment.Status.SCHEDULED:
        raise ValidationError({"detail": f"Cannot close assessment in state '{assessment.status}'."})

    policy = close_policy or assessment.close_policy
    now = timezone.now()

    assessment.status = Assessment.Status.CLOSED
    assessment.closed_at = now
    assessment.closed_by = user if (user and getattr(user, "is_authenticated", False)) else None
    if close_policy:
        assessment.close_policy = close_policy
    assessment.save(update_fields=["status", "closed_at", "closed_by", "close_policy", "updated_at"])

    cutoff_attempts_count = 0
    if policy == Assessment.ClosePolicy.STRICT_CUTOFF:
        in_progress_attempts = AssessmentAttempt.objects.filter(
            assessment=assessment,
            state__in=[AssessmentAttempt.State.CREATED, AssessmentAttempt.State.IN_PROGRESS],
        )
        for att in in_progress_attempts:
            finalize_assessment_attempt(att, final_state=AssessmentAttempt.State.TIMED_OUT)
            cutoff_attempts_count += 1

    log_assessment_audit(
        action=AssessmentAuditLog.Action.ASSESSMENT_CLOSED,
        entity_type="ASSESSMENT",
        entity_id=str(assessment.id),
        user=user,
        details={
            "closed_at": now.isoformat(),
            "close_policy": policy,
            "cutoff_attempts_count": cutoff_attempts_count,
        },
    )
    return assessment


@transaction.atomic
def archive_assessment(assessment: Assessment, user=None):
    """
    Archives a closed or draft assessment.
    """
    if assessment.status == Assessment.Status.OPEN:
        raise ValidationError({"detail": "Cannot archive an active OPEN assessment. Please close it first."})

    previous_status = assessment.status
    assessment.status = Assessment.Status.ARCHIVED
    assessment.save(update_fields=["status", "updated_at"])

    log_assessment_audit(
        action=AssessmentAuditLog.Action.ASSESSMENT_ARCHIVED,
        entity_type="ASSESSMENT",
        entity_id=str(assessment.id),
        user=user,
        details={"previous_status": previous_status, "new_status": Assessment.Status.ARCHIVED},
    )
    return assessment


@transaction.atomic
def assign_colleges_to_assessment(assessment: Assessment, college_ids: list, user=None):
    """
    Updates the list of colleges eligible for this assessment.
    Enforces lifecycle rules:
    - ARCHIVED assessments cannot have college assignments modified.
    - READY, SCHEDULED, and OPEN assessments must have at least one eligible college assigned.
    """
    if assessment.status == Assessment.Status.ARCHIVED:
        raise ValidationError({"detail": f"Cannot modify college assignments for archived assessment '{assessment.title}'. Please unarchive it first."})

    colleges = list(College.objects.filter(id__in=college_ids, is_active=True))
    unready_colleges = [c.name for c in colleges if not c.departments.filter(is_active=True).exists()]
    if unready_colleges:
        raise ValidationError({
            "detail": f"Setup required — Create at least one active department before assigning: {', '.join(unready_colleges)}."
        })
    if len(colleges) == 0 and assessment.status in [Assessment.Status.READY, Assessment.Status.SCHEDULED, Assessment.Status.OPEN]:
        raise ValidationError({"detail": f"Assessment in {assessment.status} status must have at least one eligible college assigned."})

    previous_ids = list(assessment.eligible_colleges.values_list("id", flat=True))
    new_ids = [c.id for c in colleges]
    added_ids = [cid for cid in new_ids if cid not in previous_ids]
    removed_ids = [cid for cid in previous_ids if cid not in new_ids]

    assessment.eligible_colleges.set(colleges)
    assessment.save(update_fields=["updated_at"])

    log_assessment_audit(
        action=AssessmentAuditLog.Action.COLLEGE_ASSIGNED,
        entity_type="ASSESSMENT",
        entity_id=str(assessment.id),
        user=user,
        details={
            "assigned_college_ids": new_ids,
            "assigned_college_codes": [c.code for c in colleges],
            "added_college_ids": added_ids,
            "removed_college_ids": removed_ids,
        },
    )
    return assessment


@transaction.atomic
def assign_questions_to_assessment(assessment: Assessment, question_ids: list, user=None):
    """
    Assigns specific QuestionBank items to this assessment's scoped pool.
    """
    questions = list(QuestionBank.objects.filter(id__in=question_ids))
    assessment.questions.add(*questions)
    assessment.save(update_fields=["updated_at"])

    log_assessment_audit(
        action=AssessmentAuditLog.Action.QUESTIONS_ASSIGNED,
        entity_type="ASSESSMENT",
        entity_id=str(assessment.id),
        user=user,
        details={
            "added_count": len(questions),
            "total_pool_count": assessment.questions.count(),
        },
    )
    return assessment


@transaction.atomic
def remove_questions_from_assessment(assessment: Assessment, question_ids: list, user=None):
    """
    Removes specific QuestionBank items from this assessment's scoped pool.
    """
    questions = list(QuestionBank.objects.filter(id__in=question_ids))
    assessment.questions.remove(*questions)
    assessment.save(update_fields=["updated_at"])

    log_assessment_audit(
        action=AssessmentAuditLog.Action.QUESTIONS_ASSIGNED,
        entity_type="ASSESSMENT",
        entity_id=str(assessment.id),
        user=user,
        details={
            "removed_count": len(questions),
            "total_pool_count": assessment.questions.count(),
        },
    )
    return assessment


@transaction.atomic
def release_assessment_results(assessment: Assessment, user=None):
    """
    Officially releases assessment results, allowing candidates to view their verified scorecards.
    """
    now = timezone.now()
    assessment.is_results_released = True
    assessment.results_released_at = now
    assessment.results_released_by = user if (user and getattr(user, "is_authenticated", False)) else None
    assessment.save(update_fields=["is_results_released", "results_released_at", "results_released_by", "updated_at"])

    log_assessment_audit(
        action=AssessmentAuditLog.Action.RESULTS_RELEASED,
        entity_type="ASSESSMENT",
        entity_id=str(assessment.id),
        user=user,
        details={"released_at": now.isoformat()},
    )
    return assessment


@transaction.atomic
def unrelease_assessment_results(assessment: Assessment, user=None):
    """
    Withholds assessment results from student view.
    """
    assessment.is_results_released = False
    assessment.save(update_fields=["is_results_released", "updated_at"])

    log_assessment_audit(
        action=AssessmentAuditLog.Action.RESULTS_UNRELEASED,
        entity_type="ASSESSMENT",
        entity_id=str(assessment.id),
        user=user,
        details={"withheld_at": timezone.now().isoformat()},
    )
    return assessment


# ==============================================================================
# CANDIDATE CSV IMPORT PER COLLEGE
# ==============================================================================

def import_candidates_from_csv(college: College, csv_data: str, user=None):
    """
    Bulk imports candidates for a managed College from CSV content.
    Expected CSV columns: full_name, register_number, email, department, year_of_study, phone_number
    """
    f = io.StringIO(csv_data.strip())
    reader = csv.DictReader(f)

    required_headers = ["full_name", "register_number", "email"]
    if not reader.fieldnames:
        raise ValidationError({"detail": "CSV file is empty or missing headers."})

    # Normalize header names
    field_map = {fn.strip().lower(): fn for fn in reader.fieldnames}
    for req in required_headers:
        if req not in field_map:
            raise ValidationError({"detail": f"Missing required column header: '{req}'."})

    total_rows = 0
    created_count = 0
    updated_count = 0
    errors = []

    with transaction.atomic():
        for row_num, raw_row in enumerate(reader, start=2):
            total_rows += 1
            row = {k.strip().lower(): (v or "").strip() for k, v in raw_row.items() if k}

            full_name = row.get("full_name", "")
            reg_no = row.get("register_number", "").upper()
            email = row.get("email", "").lower()
            dept = row.get("department", "Engineering")
            year = row.get("year_of_study", "Final Year")
            phone = row.get("phone_number", row.get("mobile", row.get("phone", "")))

            if not full_name:
                errors.append(f"Row {row_num}: Full name is required.")
                continue
            if not reg_no:
                errors.append(f"Row {row_num}: Register number is required.")
                continue
            if not email or "@" not in email:
                errors.append(f"Row {row_num}: Valid email is required.")
                continue
            if not phone:
                errors.append(f"Row {row_num}: Mobile phone number is required.")
                continue

            existing_by_email = Candidate.objects.filter(email=email).first()
            existing_by_reg = Candidate.objects.filter(college_ref=college, register_number=reg_no).first()

            if existing_by_email:
                # Update existing candidate record
                existing_by_email.full_name = full_name
                existing_by_email.register_number = reg_no
                existing_by_email.college_ref = college
                existing_by_email.college = college.name
                existing_by_email.department = dept
                existing_by_email.year_of_study = year
                existing_by_email.phone_number = phone
                existing_by_email.save()
                updated_count += 1
            elif existing_by_reg:
                existing_by_reg.full_name = full_name
                existing_by_reg.email = email
                existing_by_reg.department = dept
                existing_by_reg.year_of_study = year
                existing_by_reg.phone_number = phone
                existing_by_reg.save()
                updated_count += 1
            else:
                Candidate.objects.create(
                    full_name=full_name,
                    register_number=reg_no,
                    email=email,
                    college_ref=college,
                    college=college.name,
                    department=dept,
                    year_of_study=year,
                    phone_number=phone,
                    is_active=True,
                )
                created_count += 1

        log_assessment_audit(
            action=AssessmentAuditLog.Action.CANDIDATES_IMPORTED,
            entity_type="COLLEGE",
            entity_id=str(college.id),
            user=user,
            details={
                "college_code": college.code,
                "total_rows": total_rows,
                "created_count": created_count,
                "updated_count": updated_count,
                "error_count": len(errors),
            },
        )

    return {
        "total_rows": total_rows,
        "created_count": created_count,
        "updated_count": updated_count,
        "errors": errors[:50],
    }


# ==============================================================================
# STUDENT ASSESSMENT ATTEMPTS
# ==============================================================================

@transaction.atomic
def start_assessment_for_candidate(candidate: Candidate, assessment: Assessment = None, config: AssessmentConfig = None, is_simulation: bool = False):
    """
    Starts an assessment attempt for the candidate with balanced question selection and snapshotting.
    Strictly verifies:
    1. Candidate is active
    2. Candidate's college is active
    3. Assessment is in OPEN state
    4. Candidate's college is in assessment.eligible_colleges
    5. Candidate has not exceeded max_attempts for this assessment
    6. Concurrency lock on candidate row prevents duplicate simultaneous attempts
    """
    # If 2nd argument is an AssessmentConfig (legacy calls)
    if isinstance(assessment, AssessmentConfig):
        config = assessment
        assessment = None

    perf_started = time.perf_counter()
    perf_marks = {}

    def mark(label):
        now = time.perf_counter()
        perf_marks[label] = round((now - perf_started) * 1000, 1)
        logger.info(
            "ASSESSMENT_SERVICE_TIMING stage=%s elapsed_ms=%.1f candidate_id=%s",
            label,
            perf_marks[label],
            candidate.id,
        )

    # Fallback / resolve assessment & config
    if not assessment:
        if candidate.college_ref:
            # Pick first open assessment assigned to candidate's college
            assessment = candidate.college_ref.assigned_assessments.filter(status=Assessment.Status.OPEN).first()
        if not assessment:
            assessment = Assessment.objects.filter(status=Assessment.Status.OPEN).first()
        if not assessment:
            assessment = get_or_create_default_assessment()

    if not config:
        config = get_or_create_default_config()

    # Lock candidate row for concurrency safety in PostgreSQL (only candidate row locked)
    locked_candidate = (
        Candidate.objects.select_for_update(of=("self",))
        .select_related("college_ref")
        .get(id=candidate.id)
    )
    mark("candidate_lock")

    # Backfill college_ref if missing from candidate
    if not locked_candidate.college_ref:
        default_col = College.objects.filter(is_active=True).first()
        if not default_col:
            default_col = College.objects.create(
                name=locked_candidate.college or "General Institution",
                code="DEFAULT",
                is_active=True,
            )
        locked_candidate.college_ref = default_col
        locked_candidate.save(update_fields=["college_ref"])

    # 1. Candidate active check (bypassed in simulation)
    if not is_simulation and not locked_candidate.is_active:
        raise ValidationError({"detail": "Your candidate profile has been deactivated. Please contact your administrator."})

    # 2. College active check (bypassed in simulation)
    if not is_simulation and locked_candidate.college_ref and not locked_candidate.college_ref.is_active:
        raise ValidationError({"detail": f"Institutional registration for {locked_candidate.college_ref.name} is currently suspended."})

    # 3. Assessment OPEN check (bypassed in simulation)
    if not is_simulation and not assessment.is_currently_open():
        raise ValidationError({
            "detail": f"Assessment '{assessment.title}' is currently {assessment.status.lower()} and not accepting new attempts."
        })

    # 4. Assessment Eligibility Check (bypassed in simulation)
    if not is_simulation:
        if assessment and assessment.code == "CSL-INITIAL-01" and locked_candidate.college_ref:
            assessment.eligible_colleges.add(locked_candidate.college_ref)

        prefetch_cache = getattr(assessment, "_prefetched_objects_cache", None)
        if prefetch_cache and "eligible_colleges" in prefetch_cache:
            eligible_college_ids = {c.id for c in assessment.eligible_colleges.all()}
        else:
            eligible_college_ids = set(assessment.eligible_colleges.values_list("id", flat=True))
        has_restricted_colleges = bool(eligible_college_ids)
        is_college_eligible = bool(
            locked_candidate.college_ref_id and locked_candidate.college_ref_id in eligible_college_ids
        )

        # Skip querying eligible_candidates unless college check wasn't already satisfied or candidate restrictions exist
        if is_college_eligible:
            has_restricted_candidates = False
            is_directly_eligible = False
        else:
            candidate_ids = set(assessment.eligible_candidates.values_list("id", flat=True)[:1])
            has_restricted_candidates = bool(candidate_ids)
            is_directly_eligible = bool(
                has_restricted_candidates
                and (
                    locked_candidate.id in candidate_ids
                    or assessment.eligible_candidates.filter(id=locked_candidate.id).exists()
                )
            )
        is_open_to_all = (not has_restricted_colleges) and (not has_restricted_candidates)

        if not (is_directly_eligible or is_college_eligible or is_open_to_all):
            if has_restricted_colleges and not has_restricted_candidates:
                inst_name = locked_candidate.college_ref.name if locked_candidate.college_ref else "Your institution"
                raise ValidationError({
                    "detail": f"{inst_name} is not enrolled in '{assessment.title}'."
                })
            else:
                raise ValidationError({
                    "detail": f"You are not eligible to attempt '{assessment.title}'."
                })

    # 5 & 6. Attempt checks: fetch existing attempts for this candidate & assessment in 1 query
    attempts = list(
        AssessmentAttempt.objects.filter(
            candidate=locked_candidate,
            assessment=assessment,
        ).only("id", "state", "deadline", "is_paused", "paused_at", "total_paused_seconds", "max_disconnection_grace_seconds")
    )

    existing_in_progress = next(
        (a for a in attempts if a.state in [AssessmentAttempt.State.CREATED, AssessmentAttempt.State.IN_PROGRESS]),
        None,
    )
    if existing_in_progress:
        if is_simulation:
            # For admin test runs, clean up stale simulation attempt so test run starts fresh
            existing_in_progress.delete()
        else:
            if existing_in_progress.is_expired():
                finalize_assessment_attempt(existing_in_progress, final_state=AssessmentAttempt.State.TIMED_OUT)
                raise ValidationError({"detail": "Your previous assessment attempt has expired."})
            return existing_in_progress

    completed_attempts = sum(
        1 for a in attempts
        if a.state in [
            AssessmentAttempt.State.SUBMITTED,
            AssessmentAttempt.State.TIMED_OUT,
            AssessmentAttempt.State.FLAGGED_FOR_REVIEW,
            AssessmentAttempt.State.COMPLETED_PENDING_MANUAL_EVALUATION,
        ]
    )
    mark("attempt_checks")

    max_allowed = assessment.max_attempts if assessment else config.max_attempts
    if not is_simulation and completed_attempts >= max_allowed:
        raise ValidationError({"detail": f"Maximum attempts ({max_allowed}) reached for this assessment."})

    # For PDF Coding mode, skip MCQ question sampling and snapshot generation
    if assessment and assessment.delivery_mode == Assessment.DeliveryMode.PDF_CODING:
        if not hasattr(assessment, "pdf_document") or assessment.pdf_document is None:
            raise ValidationError({"detail": "The assessment question paper PDF is currently unavailable. Please contact your administrator."})

        now = timezone.now()
        duration = assessment.duration_minutes if assessment else config.duration_minutes
        deadline = now + timedelta(minutes=duration)

        attempt = AssessmentAttempt.objects.create(
            candidate=locked_candidate,
            config=config,
            assessment=assessment,
            state=AssessmentAttempt.State.IN_PROGRESS,
            started_at=now,
            deadline=deadline,
            last_heartbeat=now,
            max_disconnection_grace_seconds=600,
            snapshot_duration_minutes=duration,
            snapshot_total_marks=assessment.total_marks if assessment else config.total_marks,
            snapshot_tab_switch_limit=assessment.max_tab_switches_warning if assessment else config.max_tab_switches_warning,
            is_simulation=is_simulation,
        )

        IntegrityEvent.objects.create(
            attempt=attempt,
            event_type=IntegrityEvent.EventType.ATTEMPT_STARTED,
            metadata={"source": "START_ASSESSMENT", "delivery_mode": "PDF_CODING"},
        )
        mark("attempt_created_pdf")
        return attempt

    # Dynamic or legacy question selection
    has_pool_questions = getattr(assessment, "has_pool_questions", None)
    if has_pool_questions is None:
        has_pool_questions = bool(assessment and assessment.questions.exists())

    if (
        hasattr(assessment, "_prefetched_objects_cache")
        and "section_allocations" in assessment._prefetched_objects_cache
    ):
        allocations = list(assessment.section_allocations.all())
        allocations.sort(key=lambda a: (a.order, a.id))
    elif assessment and assessment.pk:
        allocations = list(assessment.section_allocations.select_related("section").order_by("order", "id"))
        assessment._prefetched_objects_cache = getattr(assessment, "_prefetched_objects_cache", {})
        assessment._prefetched_objects_cache["section_allocations"] = allocations
    else:
        allocations = []

    all_selected = []
    selected_question_ids = set()

    if allocations:
        total_required = sum(alloc.question_count for alloc in allocations)
        if total_required <= 0:
            raise ValidationError({"detail": "Assessment has no configured sections or questions."})
        from .section_inheritance_service import select_mapped_questions_for_section

        order_counter = 1
        for alloc in allocations:
            sec_questions = select_mapped_questions_for_section(
                assessment=assessment,
                alloc=alloc,
                exclude_question_ids=selected_question_ids,
            )
            for q in sec_questions:
                all_selected.append((q, order_counter, alloc.section.code))
                selected_question_ids.add(q.id)
                order_counter += 1
    else:
        if assessment and assessment.delivery_mode == Assessment.DeliveryMode.CODING:
            apt_count = 0
            cod_count = assessment.coding_count if assessment else config.coding_count
        else:
            apt_count = assessment.aptitude_count if assessment else config.aptitude_count
            cod_count = assessment.coding_count if assessment else config.coding_count
        total_required = apt_count + cod_count
        if total_required <= 0:
            raise ValidationError({"detail": "Assessment has no configured sections or questions."})

        selected_aptitude = select_balanced_questions(
            QuestionBank.SectionType.APTITUDE,
            apt_count,
            assessment=assessment,
            exclude_question_ids=selected_question_ids,
            has_pool_questions=has_pool_questions,
        )
        for q in selected_aptitude:
            selected_question_ids.add(q.id)

        selected_coding = select_balanced_questions(
            QuestionBank.SectionType.CODING,
            cod_count,
            assessment=assessment,
            exclude_question_ids=selected_question_ids,
            has_pool_questions=has_pool_questions,
        )
        for q in selected_coding:
            selected_question_ids.add(q.id)

        for i, q in enumerate(selected_aptitude):
            all_selected.append((q, i + 1, QuestionBank.SectionType.APTITUDE))
        for i, q in enumerate(selected_coding):
            all_selected.append((q, i + apt_count + 1, QuestionBank.SectionType.CODING))

    mark("question_selection")
    if len(all_selected) != total_required:
        raise ValidationError(
            {"detail": f"Failed to generate assessment: expected {total_required} questions, selected {len(all_selected)}."}
        )

    now = timezone.now()
    duration = assessment.duration_minutes if assessment else config.duration_minutes
    deadline = now + timedelta(minutes=duration)

    # Create Attempt
    attempt = AssessmentAttempt.objects.create(
        candidate=locked_candidate,
        config=config,
        assessment=assessment,
        state=AssessmentAttempt.State.IN_PROGRESS,
        started_at=now,
        deadline=deadline,
        snapshot_duration_minutes=duration,
        snapshot_total_marks=assessment.total_marks if assessment else config.total_marks,
        snapshot_tab_switch_limit=assessment.max_tab_switches_warning if assessment else config.max_tab_switches_warning,
        is_simulation=is_simulation,
    )

    # Create Snapshots with option shuffling and strict question uniqueness
    snapshots = []
    seen_q_ids = set()
    snapshot_order = 1
    for q, order, sec_code in all_selected:
        if q.id in seen_q_ids:
            continue
        seen_q_ids.add(q.id)

        orig_options = [
            ("A", q.option_a),
            ("B", q.option_b),
            ("C", q.option_c),
            ("D", q.option_d),
        ]
        shuffled = orig_options.copy()
        random.shuffle(shuffled)

        keys = ["A", "B", "C", "D"]
        correct_key_in_shuffled = "A"
        for idx, (orig_key, text) in enumerate(shuffled):
            if orig_key == q.correct_option:
                correct_key_in_shuffled = keys[idx]

        # Capture immutable snapshot for coding questions
        prog = getattr(q, "programming_details", None)
        prog_data = {}
        if prog:
            tc_prefetch = getattr(prog, "_prefetched_objects_cache", None)
            if tc_prefetch and "test_cases" in tc_prefetch:
                active_tcs = sorted(
                    (tc for tc in prog.test_cases.all() if tc.is_active),
                    key=lambda tc: (tc.order, tc.created_at),
                )
            else:
                active_tcs = list(prog.test_cases.filter(is_active=True).order_by("order", "created_at"))
            prog_data = {
                "marks": q.marks or 10,
                "problem_statement": prog.problem_statement or q.prompt,
                "constraints": prog.constraints or "",
                "input_format": prog.input_format or "",
                "output_format": prog.output_format or "",
                "time_limit_seconds": prog.time_limit_seconds or 2.0,
                "memory_limit_mb": prog.memory_limit_mb or 256,
                "comparison_mode": getattr(prog, "comparison_mode", "TRIMMED") or "TRIMMED",
                "allowed_languages": prog.allowed_languages or ["python", "java"],
                "boilerplate_code": prog.boilerplate_code or {},
                "test_cases": [
                    {
                        "id": str(tc.id),
                        "input_text": tc.input_text or "",
                        "expected_output": tc.expected_output or "",
                        "is_public": tc.is_public,
                        "visibility_scope": getattr(tc, "visibility_scope", "SAMPLE" if tc.is_public else "HIDDEN"),
                        "comparison_mode": getattr(tc, "comparison_mode", "INHERIT") or "INHERIT",
                        "marks_weightage": tc.marks_weightage,
                        "explanation": tc.explanation or "",
                        "order": tc.order,
                    }
                    for tc in active_tcs
                ],
            }

        snapshots.append(
            AttemptQuestionSnapshot(
                attempt=attempt,
                question=q,
                question_order=snapshot_order,
                section_type=sec_code,
                prompt=q.prompt,
                option_a_text=shuffled[0][1],
                option_b_text=shuffled[1][1],
                option_c_text=shuffled[2][1],
                option_d_text=shuffled[3][1],
                correct_option_key=correct_key_in_shuffled,
                programming_data=prog_data,
            )
        )
        snapshot_order += 1

    AttemptQuestionSnapshot.objects.bulk_create(snapshots)
    mark("snapshot_creation")

    IntegrityEvent.objects.create(
        attempt=attempt,
        event_type=IntegrityEvent.EventType.ATTEMPT_STARTED,
        metadata={
            "started_at": now.isoformat(),
            "assessment_id": str(assessment.id) if assessment else None,
            "assessment_code": assessment.code if assessment else "LEGACY",
        },
    )
    mark("integrity_event")

    # Cache snapshots on attempt instance so view/serializer accesses do not re-query
    attempt._prefetched_objects_cache = getattr(attempt, "_prefetched_objects_cache", {})
    attempt._prefetched_objects_cache["question_snapshots"] = snapshots

    logger.info(
        "ASSESSMENT_SERVICE_TIMING total_ms=%.1f candidate_id=%s",
        (time.perf_counter() - perf_started) * 1000,
        candidate.id,
    )    

    return attempt


def save_candidate_answer(attempt_or_id, question_order: int, selected_option: str, request=None):
    """
    Idempotent single answer save. Validates deadline, attempt state, and candidate ownership.
    Locks attempt row with select_for_update().
    Accepts either an AssessmentAttempt instance or attempt UUID/ID string.
    """
    attempt_id = attempt_or_id.id if isinstance(attempt_or_id, AssessmentAttempt) else attempt_or_id
    service_start = time.perf_counter()
    lock_start = time.perf_counter()

    with transaction.atomic():
        locked_attempt = (
            AssessmentAttempt.objects.select_for_update(of=("self",))
            .only(
                "id",
                "candidate_id",
                "assessment_id",
                "state",
                "deadline",
                "is_paused",
                "paused_at",
                "total_paused_seconds",
                "max_disconnection_grace_seconds",
            )
            .filter(id=attempt_id)
            .first()
        )
        lock_ms = (time.perf_counter() - lock_start) * 1000.0

        if not locked_attempt:
            raise NotFound("Attempt not found.")

        if request is not None and not verify_attempt_ownership(request, locked_attempt):
            raise PermissionDenied("Access forbidden: you do not own this attempt.")

        if locked_attempt.state != AssessmentAttempt.State.IN_PROGRESS:
            raise ValidationError({"detail": f"Attempt is not active (state: {locked_attempt.state})."})

        if locked_attempt.is_expired():
            is_expired = True
            update_ms = 0.0
        else:
            is_expired = False
            selected_clean = selected_option.strip().upper() if selected_option else ""
            if selected_clean and selected_clean not in ("A", "B", "C", "D"):
                raise ValidationError({"detail": "Invalid option selected."})

            now = timezone.now()
            update_start = time.perf_counter()
            rows_updated = AttemptQuestionSnapshot.objects.filter(
                attempt=locked_attempt, question_order=question_order
            ).update(
                selected_option=selected_clean,
                answered_at=now,
                updated_at=now,
            )
            update_ms = (time.perf_counter() - update_start) * 1000.0
            if rows_updated == 0:
                if locked_attempt.assessment_id and Assessment.objects.filter(id=locked_attempt.assessment_id, delivery_mode=Assessment.DeliveryMode.PDF_CODING).exists():
                    raise ValidationError({"detail": "Digital answer submission is not supported for PDF Coding Assessments. Answers must be written on paper."})
                raise ValidationError({"detail": "Invalid question order."})

    if is_expired:
        finalize_assessment_attempt(locked_attempt, final_state=AssessmentAttempt.State.TIMED_OUT)
        raise ValidationError({"detail": "Assessment time has expired."})

    service_ms = (time.perf_counter() - service_start) * 1000.0
    logger.info(
        "ANSWER_SAVE_TIMING lock_ms=%.1f update_ms=%.1f service_ms=%.1f",
        lock_ms,
        update_ms,
        service_ms,
    )

    return AttemptQuestionSnapshot(
        attempt=locked_attempt,
        question_order=question_order,
        selected_option=selected_clean,
        answered_at=now,
    )


@transaction.atomic
def finalize_assessment_attempt(attempt_or_id, final_state=AssessmentAttempt.State.SUBMITTED, request=None):
    """
    Evaluates MCQs server-side, tallies scores, locks answers, transitions state.
    Uses select_for_update(of=('self',)) to prevent concurrent finalization or duplicate scoring.
    Accepts either an AssessmentAttempt instance or attempt UUID/ID string.
    """
    service_start = time.perf_counter()
    attempt_id = attempt_or_id.id if isinstance(attempt_or_id, AssessmentAttempt) else attempt_or_id

    lock_start = time.perf_counter()
    locked_attempt = (
        AssessmentAttempt.objects.select_for_update(of=("self",))
        .select_related("candidate", "assessment", "config")
        .filter(id=attempt_id)
        .first()
    )
    lock_ms = (time.perf_counter() - lock_start) * 1000.0

    if not locked_attempt:
        if request is not None or not isinstance(attempt_or_id, AssessmentAttempt):
            raise NotFound("Attempt not found.")
        return attempt_or_id

    if request is not None and not verify_attempt_ownership(request, locked_attempt):
        raise PermissionDenied("Access forbidden: you do not own this attempt.")

    # If attempt expired and caller did not explicitly request another state, transition to TIMED_OUT
    if locked_attempt.is_expired() and final_state == AssessmentAttempt.State.SUBMITTED:
        final_state = AssessmentAttempt.State.TIMED_OUT

    # If already finalized, return immediately without re-scoring or altering state
    if locked_attempt.state in [
        AssessmentAttempt.State.SUBMITTED,
        AssessmentAttempt.State.TIMED_OUT,
        AssessmentAttempt.State.FLAGGED_FOR_REVIEW,
        AssessmentAttempt.State.AUTO_SUBMITTED,
        AssessmentAttempt.State.COMPLETED_PENDING_MANUAL_EVALUATION,
    ]:
        service_ms = (time.perf_counter() - service_start) * 1000.0
        logger.info(
            "ASSESSMENT_FINALIZE_TIMING lock_ms=%.1f scoring_ms=0.0 write_ms=0.0 service_ms=%.1f final_state=%s",
            lock_ms,
            service_ms,
            locked_attempt.state,
        )
        return locked_attempt

    now = timezone.now()

    # PDF_CODING attempt finalization: transition to manual evaluation pending or timeout
    if locked_attempt.assessment and locked_attempt.assessment.delivery_mode == Assessment.DeliveryMode.PDF_CODING:
        effective_final_state = (
            AssessmentAttempt.State.TIMED_OUT
            if (locked_attempt.is_expired() or final_state == AssessmentAttempt.State.TIMED_OUT)
            else AssessmentAttempt.State.COMPLETED_PENDING_MANUAL_EVALUATION
        )
        locked_attempt.state = effective_final_state
        locked_attempt.aptitude_score = 0
        locked_attempt.coding_score = 0
        locked_attempt.total_score = 0
        locked_attempt.percentage = 0.0
        locked_attempt.section_scores = {}
        locked_attempt.submitted_at = now
        locked_attempt.save(
            update_fields=[
                "state",
                "aptitude_score",
                "coding_score",
                "total_score",
                "percentage",
                "section_scores",
                "submitted_at",
                "updated_at",
            ]
        )
        IntegrityEvent.objects.create(
            attempt=locked_attempt,
            event_type=(
                IntegrityEvent.EventType.TIMED_OUT
                if effective_final_state == AssessmentAttempt.State.TIMED_OUT
                else IntegrityEvent.EventType.SUBMITTED
            ),
            metadata={"delivery_mode": "PDF_CODING", "final_state": effective_final_state, "manual_evaluation_pending": True},
        )
        service_ms = (time.perf_counter() - service_start) * 1000.0
        logger.info(
            "ASSESSMENT_FINALIZE_TIMING lock_ms=%.1f scoring_ms=0.0 write_ms=0.0 service_ms=%.1f final_state=%s",
            lock_ms,
            service_ms,
            effective_final_state,
        )
        return locked_attempt

    scoring_start = time.perf_counter()

    # Dynamic section marks lookup (single query without redundant .exists() call)
    marks_map = {}
    try:
        if locked_attempt.assessment_id:
            for alloc in locked_attempt.assessment.section_allocations.select_related("section").all():
                marks_map[alloc.section.code.upper()] = alloc.marks_per_question
                marks_map[alloc.section.name.upper()] = alloc.marks_per_question
    except Exception:
        marks_map = {}

    snapshots = list(locked_attempt.question_snapshots.all())

    aptitude_score = 0
    mcq_total_score = 0
    legacy_coding_mcq_score = 0
    interactive_coding_float = 0.0

    section_scores = {}

    has_coding_context = bool(
        locked_attempt.assessment_id
        and locked_attempt.assessment.delivery_mode != Assessment.DeliveryMode.MCQ
    )
    coding_snapshot_indices = []
    evaluated_coding_statuses = (
        "AUTO_BROWSER_EVALUATED",
        "MANUALLY_ACCEPTED",
        "MANUALLY_REJECTED",
        "MANUALLY_SCORED",
    )
    manual_pending_statuses = ("PENDING_REVIEW", "UNDER_REVIEW")
    pending_review_exists = False

    for idx, s in enumerate(snapshots):
        sec_key = (s.section_type or "GENERAL").strip().upper()
        if sec_key not in section_scores:
            q_marks = marks_map.get(sec_key, 1)
            section_scores[sec_key] = {
                "section_code": sec_key,
                "score": 0,
                "max_marks": 0,
                "correct": 0,
                "total_questions": 0,
                "percentage": 0.0,
                "marks_per_question": q_marks,
            }
        q_marks = section_scores[sec_key]["marks_per_question"]
        section_scores[sec_key]["total_questions"] += 1
        section_scores[sec_key]["max_marks"] += q_marks

        is_interactive_coding = bool(s.programming_data)
        if is_interactive_coding or sec_key == "CODING":
            has_coding_context = True

        if is_interactive_coding:
            coding_snapshot_indices.append((idx, sec_key, q_marks))
            continue

        if s.selected_option and s.selected_option == s.correct_option_key:
            s.is_correct = True
            section_scores[sec_key]["correct"] += 1
            section_scores[sec_key]["score"] += q_marks
            mcq_total_score += q_marks
            if sec_key in ("APTITUDE",):
                aptitude_score += q_marks
            elif sec_key in ("CODING",):
                legacy_coding_mcq_score += q_marks
        else:
            s.is_correct = False

    # Attribute any coding submissions ONLY when attempt contains coding context (zero extra SQL on MCQ-only attempts)
    authoritative_subs_by_pq = {}
    if has_coding_context:
        authoritative_subs_by_pq = get_authoritative_code_submissions(locked_attempt)
        authoritative_subs_by_qid = {
            sub.programming_question.question_id: sub
            for sub in authoritative_subs_by_pq.values()
            if sub.programming_question and sub.programming_question.question_id
        }
        evaluated_pq_ids = set()

        for idx, sec_key, q_marks in coding_snapshot_indices:
            s = snapshots[idx]
            sub = authoritative_subs_by_qid.get(s.question_id)
            if sub:
                evaluated_pq_ids.add(sub.programming_question_id)
                if sub.review_status in evaluated_coding_statuses:
                    sub_score = float(sub.score_awarded or 0.0)
                    sub_max = float(sub.max_marks or q_marks or 1.0)
                    passed_full = (
                        sub.review_status == "MANUALLY_ACCEPTED"
                        or sub.verdict == "ACCEPTED"
                        or (sub_max > 0 and sub_score >= sub_max)
                    )
                    s.is_correct = bool(passed_full)
                    if passed_full:
                        section_scores[sec_key]["correct"] += 1
                    interactive_coding_float += sub_score
                    updated_sec_score = round(float(section_scores[sec_key]["score"]) + sub_score, 2)
                    section_scores[sec_key]["score"] = int(updated_sec_score) if updated_sec_score.is_integer() else updated_sec_score
                else:
                    s.is_correct = None
                    if sub.review_status in manual_pending_statuses:
                        pending_review_exists = True
                        section_scores[sec_key]["manual_evaluation_pending"] = True
                    elif sub.review_status == "EVALUATION_FAILED":
                        section_scores[sec_key]["evaluation_failed"] = True
            else:
                s.is_correct = None

        for pq_id, sub in authoritative_subs_by_pq.items():
            if pq_id in evaluated_pq_ids:
                continue
            if sub.review_status in evaluated_coding_statuses:
                sub_score = float(sub.score_awarded or 0.0)
                interactive_coding_float += sub_score
                if "CODING" in section_scores:
                    updated_sec_score = round(float(section_scores["CODING"]["score"]) + sub_score, 2)
                    section_scores["CODING"]["score"] = int(updated_sec_score) if updated_sec_score.is_integer() else updated_sec_score
            elif sub.review_status in manual_pending_statuses:
                pending_review_exists = True
                if "CODING" in section_scores:
                    section_scores["CODING"]["manual_evaluation_pending"] = True

        # If CodeSubmissions replaced a legacy CODING MCQ bucket, deduct legacy count cleanly
        if authoritative_subs_by_pq and coding_snapshot_indices and "CODING" in section_scores and legacy_coding_mcq_score:
            mcq_total_score -= legacy_coding_mcq_score

    if authoritative_subs_by_pq:
        coding_score = int(round(interactive_coding_float))
        total_score = mcq_total_score + coding_score
    else:
        coding_score = legacy_coding_mcq_score
        total_score = mcq_total_score

    if pending_review_exists and final_state == AssessmentAttempt.State.SUBMITTED:
        final_state = AssessmentAttempt.State.COMPLETED_PENDING_MANUAL_EVALUATION

    for sec_data in section_scores.values():
        if sec_data["max_marks"] > 0:
            sec_data["percentage"] = round((float(sec_data["score"]) / float(sec_data["max_marks"])) * 100.0, 2)

    scoring_ms = (time.perf_counter() - scoring_start) * 1000.0

    write_start = time.perf_counter()
    AttemptQuestionSnapshot.objects.bulk_update(snapshots, ["is_correct"])

    max_marks = (
        locked_attempt.assessment.total_marks
        if locked_attempt.assessment
        else (locked_attempt.config.total_marks if locked_attempt.config else 50)
    )
    percentage = round((total_score / float(max_marks)) * 100.0, 2) if max_marks else 0.0

    locked_attempt.state = final_state
    locked_attempt.aptitude_score = aptitude_score
    locked_attempt.coding_score = coding_score
    locked_attempt.total_score = total_score
    locked_attempt.percentage = percentage
    locked_attempt.section_scores = section_scores
    locked_attempt.submitted_at = now
    locked_attempt.save(
        update_fields=[
            "state",
            "aptitude_score",
            "coding_score",
            "total_score",
            "percentage",
            "section_scores",
            "submitted_at",
            "updated_at",
        ]
    )

    IntegrityEvent.objects.create(
        attempt=locked_attempt,
        event_type=(
            IntegrityEvent.EventType.SUBMITTED
            if final_state == AssessmentAttempt.State.SUBMITTED
            else IntegrityEvent.EventType.TIMED_OUT
        ),
        metadata={"total_score": total_score, "final_state": final_state},
    )
    write_ms = (time.perf_counter() - write_start) * 1000.0

    # Cache snapshots and code submissions on attempt instance so serializer accesses do not re-query
    locked_attempt._prefetched_objects_cache = getattr(locked_attempt, "_prefetched_objects_cache", {})
    locked_attempt._prefetched_objects_cache["question_snapshots"] = snapshots
    if "code_submissions" not in locked_attempt._prefetched_objects_cache:
        locked_attempt._prefetched_objects_cache["code_submissions"] = (
            list(locked_attempt.code_submissions.order_by("-created_at")) if has_coding_context else []
        )

    service_ms = (time.perf_counter() - service_start) * 1000.0
    logger.info(
        "ASSESSMENT_FINALIZE_TIMING lock_ms=%.1f scoring_ms=%.1f write_ms=%.1f service_ms=%.1f final_state=%s",
        lock_ms,
        scoring_ms,
        write_ms,
        service_ms,
        final_state,
    )

    return locked_attempt


def get_effective_proctoring_policy(attempt):
    """
    Resolves effective proctoring violation & auto-submission thresholds for an attempt,
    reading assessment-level settings cleanly with platform AssessmentConfig fallback.
    """
    assessment = getattr(attempt, "assessment", None)
    config = getattr(attempt, "config", None) or AssessmentConfig.objects.filter(is_active=True).first()

    def _pick(field, default):
        if assessment is not None and hasattr(assessment, field):
            val = getattr(assessment, field)
            if val is not None:
                return val
        if config is not None and hasattr(config, field):
            val = getattr(config, field)
            if val is not None:
                return val
        return default

    return {
        "max_tab_switches_warning": int(_pick("max_tab_switches_warning", 2)),
        "auto_submit_on_tab_limit": bool(_pick("auto_submit_on_tab_limit", True)),
        "proctoring_auto_submit_enabled": bool(_pick("proctoring_auto_submit_enabled", True)),
        "max_camera_violations": int(_pick("max_camera_violations", 3)),
        "max_face_absence_seconds": int(_pick("max_face_absence_seconds", 15)),
        "multiple_face_threshold": int(_pick("multiple_face_threshold", 2)),
        "max_devtools_incidents": int(_pick("max_devtools_incidents", 1)),
        "screen_share_policy": str(_pick("screen_share_policy", "WARN")),
    }


def evaluate_and_enforce_proctoring_policy(session, event, attempt):
    """
    Evaluates a newly ingested ProctoringEvent against effective assessment/platform rules.
    Enforces idempotent auto-submission (AUTO_SUBMITTED or FLAGGED_FOR_REVIEW) only once per attempt,
    preserving all saved MCQ answers and coding drafts/submissions.
    """
    from .models import ProctoringEvent

    policy = get_effective_proctoring_policy(attempt)
    if attempt.state in AssessmentAttempt.TERMINAL_STATES:
        return {
            "auto_submitted": attempt.state == AssessmentAttempt.State.AUTO_SUBMITTED,
            "already_finalized": True,
            "attempt_state": attempt.state,
            "auto_submitted_reason": attempt.auto_submitted_reason or attempt.flag_reason,
            "policy": policy,
        }

    ev_type = event.event_type
    trigger_reason = ""
    target_state = AssessmentAttempt.State.AUTO_SUBMITTED

    if ev_type == ProctoringEvent.EventType.TAB_SWITCHED:
        attempt.tab_switch_count += 1
        allowed = policy["max_tab_switches_warning"]
        if policy["auto_submit_on_tab_limit"] and attempt.tab_switch_count > allowed:
            trigger_reason = (
                f"TAB_SWITCH_LIMIT_EXCEEDED: Exceeded permitted tab switches "
                f"({attempt.tab_switch_count} switches recorded, limit is {allowed})"
            )
            target_state = AssessmentAttempt.State.FLAGGED_FOR_REVIEW
        else:
            attempt.save(update_fields=["tab_switch_count", "updated_at"])

    elif ev_type == ProctoringEvent.EventType.FULLSCREEN_EXITED:
        attempt.fullscreen_exit_count += 1
        attempt.save(update_fields=["fullscreen_exit_count", "updated_at"])

    elif ev_type == ProctoringEvent.EventType.DEVTOOLS_DETECTED:
        strike_count = session.events.filter(event_type=ProctoringEvent.EventType.DEVTOOLS_DETECTED).count()
        allowed_strikes = max(1, policy["max_devtools_incidents"])
        if policy["proctoring_auto_submit_enabled"] and strike_count > allowed_strikes:
            trigger_reason = (
                f"DEVTOOLS_POLICY_EXCEEDED: Developer Tools confirmed {strike_count} times "
                f"(max permitted warnings: {allowed_strikes})"
            )
            target_state = AssessmentAttempt.State.AUTO_SUBMITTED

    elif ev_type in (
        ProctoringEvent.EventType.CAMERA_DISCONNECTED,
        ProctoringEvent.EventType.FACE_NOT_DETECTED,
        ProctoringEvent.EventType.MULTIPLE_FACES_DETECTED,
    ):
        camera_violation_count = session.events.filter(
            event_type__in=[
                ProctoringEvent.EventType.CAMERA_DISCONNECTED,
                ProctoringEvent.EventType.FACE_NOT_DETECTED,
                ProctoringEvent.EventType.MULTIPLE_FACES_DETECTED,
            ]
        ).count()
        multi_face_count = session.events.filter(
            event_type=ProctoringEvent.EventType.MULTIPLE_FACES_DETECTED
        ).count()

        if policy["proctoring_auto_submit_enabled"]:
            if ev_type == ProctoringEvent.EventType.MULTIPLE_FACES_DETECTED and multi_face_count >= max(1, policy["multiple_face_threshold"]):
                trigger_reason = (
                    f"MULTIPLE_FACES_THRESHOLD_EXCEEDED: {multi_face_count} multi-face detections "
                    f"(threshold: {policy['multiple_face_threshold']})"
                )
            elif camera_violation_count >= max(1, policy["max_camera_violations"]):
                trigger_reason = (
                    f"CAMERA_VIOLATION_THRESHOLD_EXCEEDED: {camera_violation_count} camera/face violations "
                    f"(threshold: {policy['max_camera_violations']})"
                )

    elif ev_type == ProctoringEvent.EventType.SCREEN_SHARE_STOPPED:
        if policy["proctoring_auto_submit_enabled"] and policy["screen_share_policy"] == "AUTO_SUBMIT":
            trigger_reason = "SCREEN_SHARE_STOPPED_POLICY: Candidate terminated required screen sharing during exam"

    if not trigger_reason:
        return {
            "auto_submitted": False,
            "already_finalized": False,
            "attempt_state": attempt.state,
            "auto_submitted_reason": "",
            "policy": policy,
        }

    # Execute idempotent violation auto-submission (safe against repeated events)
    attempt.is_flagged = True
    attempt.flag_reason = trigger_reason
    if target_state == AssessmentAttempt.State.AUTO_SUBMITTED:
        attempt.auto_submitted_reason = trigger_reason[:255]
        attempt.auto_submitted_trigger_event = ev_type[:64]
    attempt.save(
        update_fields=[
            "tab_switch_count",
            "is_flagged",
            "flag_reason",
            "auto_submitted_reason",
            "auto_submitted_trigger_event",
            "updated_at",
        ]
    )
    event.auto_action_taken = target_state
    event.save(update_fields=["auto_action_taken"])

    ProctoringEvent.objects.create(
        proctoring_session=session,
        event_type=ProctoringEvent.EventType.PROCTORING_AUTO_SUBMITTED,
        severity=ProctoringEvent.Severity.CRITICAL,
        auto_action_taken=target_state,
        metadata={
            "trigger_event_id": event.id,
            "trigger_event_type": ev_type,
            "reason": trigger_reason,
            "target_state": target_state,
        },
    )

    finalized = finalize_assessment_attempt(attempt, final_state=target_state)
    return {
        "auto_submitted": True,
        "already_finalized": False,
        "attempt_state": finalized.state,
        "auto_submitted_reason": trigger_reason,
        "policy": policy,
    }


def get_authoritative_code_submissions(attempt):
    """
    Resolve the single authoritative CodeSubmission per programming_question_id
    without letting stale historical PENDING_REVIEW submissions shadow newer
    automatic evaluations or newer candidate re-submissions shadow older passes.
    """
    from .models import CodeSubmission

    prefetched = getattr(attempt, "_prefetched_objects_cache", {})
    if "code_submissions" in prefetched:
        subs = sorted(
            attempt.code_submissions.all(),
            key=lambda s: (
                s.created_at.timestamp() if s.created_at else 0.0,
                int(getattr(s, "submission_sequence", 0) or 0),
                str(s.id),
            ),
            reverse=True,
        )
    else:
        subs = list(
            attempt.code_submissions.select_related("programming_question")
            .order_by("-created_at", "-submission_sequence", "-id")
        )

    manual_final_statuses = {
        CodeSubmission.ReviewStatus.MANUALLY_ACCEPTED,
        CodeSubmission.ReviewStatus.MANUALLY_REJECTED,
        CodeSubmission.ReviewStatus.MANUALLY_SCORED,
    }
    latest_by_pq = {}
    manual_by_pq = {}
    for sub in subs:
        pq_id = sub.programming_question_id
        if pq_id not in latest_by_pq:
            latest_by_pq[pq_id] = sub
        if sub.review_status in manual_final_statuses and pq_id not in manual_by_pq:
            manual_by_pq[pq_id] = sub

    resolved = {}
    for pq_id, latest_sub in latest_by_pq.items():
        manual_sub = manual_by_pq.get(pq_id)
        if manual_sub and (
            manual_sub.id == latest_sub.id
            or (
                manual_sub.reviewed_at is not None
                and latest_sub.created_at is not None
                and manual_sub.reviewed_at >= latest_sub.created_at
            )
        ):
            resolved[pq_id] = manual_sub
        else:
            resolved[pq_id] = latest_sub
    return resolved


def get_attempt_coding_evaluation_summary(attempt):
    """
    Compute canonical coding evaluation status and per-category counts for Live Sessions,
    Attempt Review, and Results without conflating submission and finalization or treating
    AUTO_BROWSER_EVALUATED submissions as requiring manual verification.
    """
    from .models import CodeSubmission

    delivery_mode = attempt.assessment.delivery_mode if attempt.assessment else "MCQ"
    if delivery_mode == "PDF_CODING":
        pending = attempt.state == AssessmentAttempt.State.COMPLETED_PENDING_MANUAL_EVALUATION
        return {
            "coding_eval_status": "MANUAL_REVIEW_REQUIRED" if pending else "FINALIZED",
            "is_manual_evaluation_pending": pending,
            "coding_submissions_count": 0,
            "auto_evaluated_count": 0,
            "manual_finalized_count": 0 if pending else 1,
            "in_progress_count": 0,
            "failed_eval_count": 0,
            "manual_pending_count": 1 if pending else 0,
        }

    auth_by_pq = get_authoritative_code_submissions(attempt)
    auto_count = 0
    manual_final_count = 0
    in_progress_count = 0
    failed_count = 0
    manual_pending_count = 0

    for sub in auth_by_pq.values():
        st = sub.review_status
        if st == CodeSubmission.ReviewStatus.EVALUATION_FAILED:
            failed_count += 1
        elif st == CodeSubmission.ReviewStatus.EVALUATION_IN_PROGRESS:
            in_progress_count += 1
        elif st == CodeSubmission.ReviewStatus.AUTO_BROWSER_EVALUATED:
            auto_count += 1
        elif st in (
            CodeSubmission.ReviewStatus.MANUALLY_ACCEPTED,
            CodeSubmission.ReviewStatus.MANUALLY_REJECTED,
            CodeSubmission.ReviewStatus.MANUALLY_SCORED,
        ):
            manual_final_count += 1
        else:
            manual_pending_count += 1

    total_subs = len(auth_by_pq)
    is_manual_pending = bool(
        manual_pending_count > 0 or attempt.state == AssessmentAttempt.State.COMPLETED_PENDING_MANUAL_EVALUATION
    )

    if failed_count > 0:
        eval_status = "EVALUATION_FAILED"
    elif in_progress_count > 0:
        eval_status = "IN_PROGRESS"
    elif is_manual_pending:
        eval_status = "MANUAL_REVIEW_REQUIRED"
    elif total_subs == 0:
        eval_status = "NONE"
    elif manual_final_count > 0 and auto_count == 0:
        eval_status = "FINALIZED"
    elif manual_final_count > 0 and attempt.state in AssessmentAttempt.TERMINAL_STATES:
        eval_status = "FINALIZED"
    else:
        eval_status = "AUTO_EVALUATED"

    return {
        "coding_eval_status": eval_status,
        "is_manual_evaluation_pending": is_manual_pending,
        "coding_submissions_count": total_subs,
        "auto_evaluated_count": auto_count,
        "manual_finalized_count": manual_final_count,
        "in_progress_count": in_progress_count,
        "failed_eval_count": failed_count,
        "manual_pending_count": manual_pending_count,
    }


@transaction.atomic
def recalculate_attempt_coding_scores(attempt_or_id, locked_attempt=None, preloaded_snapshots=None, preloaded_marks_map=None):
    """
    Recalculates authoritative coding_score, total_score, percentage, section_scores,
    coding snapshot correctness, and transitions attempt state cleanly without
    altering MCQ scoring.
    """
    from .models import CodeSubmission, AttemptQuestionSnapshot

    attempt_id = attempt_or_id.id if isinstance(attempt_or_id, AssessmentAttempt) else attempt_or_id
    if locked_attempt is None:
        locked_attempt = (
            AssessmentAttempt.objects.select_for_update(of=("self",))
            .select_related("assessment", "config")
            .filter(id=attempt_id)
            .first()
        )
    if not locked_attempt:
        return None

    if preloaded_snapshots is not None:
        snapshots = list(preloaded_snapshots)
    else:
        snapshots = list(locked_attempt.question_snapshots.select_related("question__programming_details").all())

    if preloaded_marks_map is not None:
        marks_map = preloaded_marks_map
    else:
        marks_map = {}
        if locked_attempt.assessment_id:
            prefetch_cache = getattr(locked_attempt.assessment, "_prefetched_objects_cache", None)
            if prefetch_cache and "section_allocations" in prefetch_cache:
                allocs = locked_attempt.assessment.section_allocations.all()
            else:
                allocs = locked_attempt.assessment.section_allocations.select_related("section").all()
            for alloc in allocs:
                marks_map[alloc.section.code.upper()] = alloc.marks_per_question
                marks_map[alloc.section.name.upper()] = alloc.marks_per_question

    authoritative_subs_by_pq = get_authoritative_code_submissions(locked_attempt)
    authoritative_subs_by_qid = {
        sub.programming_question.question_id: sub
        for sub in authoritative_subs_by_pq.values()
        if sub.programming_question and sub.programming_question.question_id
    }

    evaluated_statuses = (
        CodeSubmission.ReviewStatus.AUTO_BROWSER_EVALUATED,
        CodeSubmission.ReviewStatus.MANUALLY_ACCEPTED,
        CodeSubmission.ReviewStatus.MANUALLY_REJECTED,
        CodeSubmission.ReviewStatus.MANUALLY_SCORED,
    )
    manual_pending_statuses = (
        CodeSubmission.ReviewStatus.PENDING_REVIEW,
        CodeSubmission.ReviewStatus.UNDER_REVIEW,
    )

    mcq_total = 0
    aptitude_score = 0
    coding_score_float = 0.0
    section_scores = {}
    evaluated_pq_ids = set()
    pending_exists = False
    dirty_snapshots = []

    for s in snapshots:
        sec_key = (s.section_type or "GENERAL").strip().upper()
        if sec_key not in section_scores:
            q_marks = marks_map.get(sec_key, 1)
            section_scores[sec_key] = {
                "section_code": sec_key,
                "score": 0,
                "max_marks": 0,
                "correct": 0,
                "total_questions": 0,
                "percentage": 0.0,
                "marks_per_question": q_marks,
            }
        q_marks = section_scores[sec_key]["marks_per_question"]
        section_scores[sec_key]["total_questions"] += 1
        section_scores[sec_key]["max_marks"] += q_marks

        is_interactive_coding = bool(s.programming_data) or (
            s.question_id is not None and getattr(s.question, "programming_details", None) is not None
        )
        if is_interactive_coding:
            sub = authoritative_subs_by_qid.get(s.question_id)
            next_is_correct = None
            if sub:
                evaluated_pq_ids.add(sub.programming_question_id)
                if sub.review_status in evaluated_statuses:
                    sub_score = float(sub.score_awarded or 0.0)
                    sub_max = float(sub.max_marks or q_marks or 1.0)
                    passed_full = (
                        sub.review_status == CodeSubmission.ReviewStatus.MANUALLY_ACCEPTED
                        or sub.verdict == CodeSubmission.Verdict.ACCEPTED
                        or (sub_max > 0 and sub_score >= sub_max)
                    )
                    next_is_correct = bool(passed_full)
                    if passed_full:
                        section_scores[sec_key]["correct"] += 1
                    coding_score_float += sub_score
                    updated_sec_score = round(float(section_scores[sec_key]["score"]) + sub_score, 2)
                    section_scores[sec_key]["score"] = int(updated_sec_score) if updated_sec_score.is_integer() else updated_sec_score
                elif sub.review_status in manual_pending_statuses:
                    pending_exists = True
                    section_scores[sec_key]["manual_evaluation_pending"] = True
                elif sub.review_status == CodeSubmission.ReviewStatus.EVALUATION_FAILED:
                    section_scores[sec_key]["evaluation_failed"] = True

            if s.is_correct != next_is_correct:
                s.is_correct = next_is_correct
                dirty_snapshots.append(s)
        elif s.is_correct:
            section_scores[sec_key]["correct"] += 1
            section_scores[sec_key]["score"] += q_marks
            mcq_total += q_marks
            if sec_key in ("APTITUDE",):
                aptitude_score += q_marks

    for pq_id, sub in authoritative_subs_by_pq.items():
        if pq_id in evaluated_pq_ids:
            continue
        if sub.review_status in evaluated_statuses:
            sub_score = float(sub.score_awarded or 0.0)
            coding_score_float += sub_score
            if "CODING" in section_scores:
                updated_sec_score = round(float(section_scores["CODING"]["score"]) + sub_score, 2)
                section_scores["CODING"]["score"] = int(updated_sec_score) if updated_sec_score.is_integer() else updated_sec_score
        elif sub.review_status in manual_pending_statuses:
            pending_exists = True
            if "CODING" in section_scores:
                section_scores["CODING"]["manual_evaluation_pending"] = True

    if dirty_snapshots:
        AttemptQuestionSnapshot.objects.bulk_update(dirty_snapshots, ["is_correct"])

    coding_score = int(round(coding_score_float))
    total_score = mcq_total + coding_score

    for sec_data in section_scores.values():
        if sec_data["max_marks"] > 0:
            sec_data["percentage"] = round((float(sec_data["score"]) / float(sec_data["max_marks"])) * 100.0, 2)

    max_marks = (
        locked_attempt.assessment.total_marks
        if locked_attempt.assessment
        else (locked_attempt.config.total_marks if locked_attempt.config else 50)
    )
    percentage = round((total_score / float(max_marks)) * 100.0, 2) if max_marks else 0.0

    locked_attempt.aptitude_score = aptitude_score
    locked_attempt.coding_score = coding_score
    locked_attempt.total_score = total_score
    locked_attempt.percentage = percentage
    if section_scores:
        locked_attempt.section_scores = section_scores

    if (
        locked_attempt.state == AssessmentAttempt.State.COMPLETED_PENDING_MANUAL_EVALUATION
        and not pending_exists
    ):
        locked_attempt.state = AssessmentAttempt.State.SUBMITTED
    elif (
        locked_attempt.state == AssessmentAttempt.State.SUBMITTED
        and pending_exists
    ):
        locked_attempt.state = AssessmentAttempt.State.COMPLETED_PENDING_MANUAL_EVALUATION

    locked_attempt.save(
        update_fields=[
            "state",
            "aptitude_score",
            "coding_score",
            "total_score",
            "percentage",
            "section_scores",
            "updated_at",
        ]
    )
    return locked_attempt


def resolve_or_create_college(name: str, code: str = None, location: str = "", is_student_entry: bool = False):
    """
    Resolves an institution name against existing colleges or creates a provisional record.
    1. Checks exact normalized name match.
    2. Checks alias matches (contained in aliases list).
    3. Checks case-insensitive name match.
    4. If code is provided, checks code match.
    5. If no match found, creates a new College. If is_student_entry=True, marked as is_verified=False.
    """
    from .models import College, normalize_college_name
    raw_name = (name or "").strip()
    if not raw_name:
        raise ValueError("College name cannot be empty.")

    norm = normalize_college_name(raw_name)

    # 1. Exact normalized name match
    college = College.objects.filter(normalized_name=norm, is_active=True).first()
    if college:
        return college

    # 2. Case-insensitive name match
    college = College.objects.filter(name__iexact=raw_name, is_active=True).first()
    if college:
        return college

    # 3. Match within aliases
    for candidate_col in College.objects.filter(is_active=True):
        if candidate_col.aliases and isinstance(candidate_col.aliases, list):
            for alias in candidate_col.aliases:
                if normalize_college_name(str(alias)) == norm or str(alias).strip().lower() == raw_name.lower():
                    return candidate_col

    # 4. If code provided, match by code
    if code:
        college = College.objects.filter(code__iexact=code.strip().upper(), is_active=True).first()
        if college:
            return college

    # Student entries cannot automatically create unverified college records
    if is_student_entry:
        return None

    # 5. Create new college (Admin / import entry only)
    gen_code = (code or "").strip().upper()
    if not gen_code:
        clean_code = re.sub(r"[^A-Z0-9]", "", raw_name.upper())[:10]
        if clean_code and not College.objects.filter(code=clean_code).exists():
            gen_code = clean_code
        else:
            import uuid
            gen_code = f"COL-{uuid.uuid4().hex[:6].upper()}"

    college, created = College.objects.get_or_create(
        code=gen_code,
        defaults={
            "name": raw_name,
            "normalized_name": norm,
            "location": location,
            "is_verified": not is_student_entry,
            "is_active": True,
        }
    )
    return college
