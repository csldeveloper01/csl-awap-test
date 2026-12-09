from django.core.cache import cache
from django.db.models.signals import post_delete, post_save

ADMIN_STATS_CACHE_KEY = "csl:admin:stats:v2"
PUBLIC_COLLEGES_CACHE_KEY = "csl:public_colleges_default:v1"
PUBLIC_APPEARANCE_CACHE_KEY = "csl:public_appearance_config:v1"
DEFAULT_CONFIG_CACHE_KEY = "csl:default_assessment_config:v1"


def public_college_departments_cache_key(college_id: int) -> str:
    return f"csl:public_college_depts:{int(college_id)}:v1"


def public_dept_sections_cache_key(department_id: int) -> str:
    return f"csl:public_dept_sections:{int(department_id)}:v1"


def invalidate_admin_stats_cache(**kwargs):
    try:
        cache.delete(ADMIN_STATS_CACHE_KEY)
    except Exception:
        pass


def invalidate_public_colleges_cache(**kwargs):
    try:
        cache.delete(PUBLIC_COLLEGES_CACHE_KEY)
    except Exception:
        pass


def invalidate_department_cache(instance=None, **kwargs):
    try:
        cid = getattr(instance, "college_id", None)
        if cid:
            cache.delete(public_college_departments_cache_key(cid))
        cache.delete(PUBLIC_COLLEGES_CACHE_KEY)
    except Exception:
        pass


def invalidate_section_cache(instance=None, **kwargs):
    try:
        did = getattr(instance, "department_id", None)
        if did:
            cache.delete(public_dept_sections_cache_key(did))
    except Exception:
        pass


def invalidate_config_caches(**kwargs):
    try:
        cache.delete_many([PUBLIC_APPEARANCE_CACHE_KEY, DEFAULT_CONFIG_CACHE_KEY])
    except Exception:
        pass


def register_cache_invalidation_signals():
    from .models import (
        Assessment,
        AssessmentAttempt,
        AssessmentAuditLog,
        AssessmentConfig,
        Candidate,
        College,
        CollegeSection,
        Department,
        Drive,
        IntegrityEvent,
        QuestionBank,
        QuestionPool,
    )

    watched_models = (
        Assessment,
        AssessmentAttempt,
        AssessmentAuditLog,
        Candidate,
        College,
        Drive,
        IntegrityEvent,
        QuestionBank,
        QuestionPool,
    )
    for model_cls in watched_models:
        post_save.connect(invalidate_admin_stats_cache, sender=model_cls, dispatch_uid=f"csl_stats_save_{model_cls.__name__}")
        post_delete.connect(invalidate_admin_stats_cache, sender=model_cls, dispatch_uid=f"csl_stats_del_{model_cls.__name__}")

    post_save.connect(invalidate_public_colleges_cache, sender=College, dispatch_uid="csl_colleges_cache_save")
    post_delete.connect(invalidate_public_colleges_cache, sender=College, dispatch_uid="csl_colleges_cache_del")

    post_save.connect(invalidate_department_cache, sender=Department, dispatch_uid="csl_dept_cache_save")
    post_delete.connect(invalidate_department_cache, sender=Department, dispatch_uid="csl_dept_cache_del")

    post_save.connect(invalidate_section_cache, sender=CollegeSection, dispatch_uid="csl_sec_cache_save")
    post_delete.connect(invalidate_section_cache, sender=CollegeSection, dispatch_uid="csl_sec_cache_del")

    post_save.connect(invalidate_config_caches, sender=AssessmentConfig, dispatch_uid="csl_cfg_cache_save")
    post_delete.connect(invalidate_config_caches, sender=AssessmentConfig, dispatch_uid="csl_cfg_cache_del")
