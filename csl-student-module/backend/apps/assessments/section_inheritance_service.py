"""
Assessment Section Inheritance, Per-Assessment Mapping & Reconciliation Service.

When QuestionPools are linked to an Assessment via AssessmentPoolSource:
- Preserves each QuestionBank row's canonical section globally inside its QuestionPool
  (never flattening distinct groups like PYTHON / DSA / JAVA into generic CODING).
- Discovers distinct section groups inside each pool and creates/maintains
  AssessmentPoolSectionMapping records mapping (pool_source, source_section) -> target_section.
- Allows multiple source groups or overlapping pools to map independently per assessment
  into any target AssessmentSectionAllocation without duplicate questions.
- Detects pool changes after linking and surfaces explicit reconciliation warnings instead
  of silently deleting configured allocations or mutating historical attempts.
"""

from collections import OrderedDict
from typing import Any, Dict, Iterable, List, Optional, Set
from django.db import transaction
from django.db.models import Q

from .models import (
    Assessment,
    AssessmentPoolSectionMapping,
    AssessmentPoolSource,
    AssessmentSection,
    AssessmentSectionAllocation,
    QuestionBank,
    QuestionPoolItem,
)
from .question_type_utils import get_question_canonical_type
from .section_resolution_service import SectionDirectoryLookup


def _resolve_question_section(
    question: QuestionBank,
    lookup: SectionDirectoryLookup,
    explicit_source_section: Optional[AssessmentSection] = None,
) -> Optional[AssessmentSection]:
    if explicit_source_section is not None:
        return explicit_source_section
    if getattr(question, "section", None) is not None:
        return question.section
    if getattr(question, "section_type", None):
        matched = lookup.match(question.section_type)
        if matched:
            return matched
    return None


def _question_matches_section(question: QuestionBank, section: AssessmentSection, lookup_getter=None) -> bool:
    if question.section_id == section.id:
        return True
    q_sec = getattr(question, "section", None)
    sec_code = (section.code or "").strip().lower()
    sec_name = (section.name or "").strip().lower()
    if q_sec is not None:
        if (q_sec.code or "").strip().lower() == sec_code or (q_sec.name or "").strip().lower() == sec_name:
            return True
    q_stype = (getattr(question, "section_type", "") or "").strip().lower()
    if q_stype and (q_stype == sec_code or q_stype == sec_name):
        return True
    if lookup_getter is not None:
        resolved = _resolve_question_section(question, lookup_getter())
        return bool(resolved and resolved.id == section.id)
    return False


def _get_assessment_source_context(assessment: Assessment, include_programming: bool = False) -> Dict[str, Any]:
    """
    Loads and caches pool_sources, pool_section_mappings, direct questions, and pool items
    ONCE on `assessment` so multi-section assessment starts & sufficiency checks run in O(1) queries.
    """
    cache_attr = "_cached_source_ctx_prog" if include_programming else "_cached_source_ctx"
    ctx = getattr(assessment, cache_attr, None)
    if ctx is not None:
        return ctx

    prefetched = getattr(assessment, "_prefetched_objects_cache", {})
    if "pool_sources" in prefetched:
        pool_sources = [
            ps for ps in assessment.pool_sources.all()
            if getattr(ps, "pool", None) is not None and getattr(ps.pool, "is_active", False)
        ]
    else:
        ps_qs = assessment.pool_sources.filter(pool__is_active=True).select_related("pool", "section")
        if include_programming:
            ps_qs = ps_qs.prefetch_related(
                "pool__items__question__section",
                "pool__items__question__programming_details__test_cases",
            )
        else:
            ps_qs = ps_qs.prefetch_related("pool__items__question__section")
        pool_sources = list(ps_qs)

    if pool_sources:
        if "pool_section_mappings" in prefetched:
            all_mappings = list(assessment.pool_section_mappings.all())
        else:
            all_mappings = list(
                AssessmentPoolSectionMapping.objects.filter(assessment=assessment).select_related(
                    "pool_source__pool", "source_section", "target_section"
                )
            )
    else:
        all_mappings = []

    if "questions" in prefetched and not include_programming:
        direct_questions = [q for q in assessment.questions.all() if getattr(q, "is_active", False)]
    else:
        q_qs = assessment.questions.filter(is_active=True).select_related("section")
        if include_programming:
            q_qs = q_qs.select_related("programming_details").prefetch_related("programming_details__test_cases")
        direct_questions = list(q_qs)

    mappings_by_source: Dict[int, List[AssessmentPoolSectionMapping]] = {}
    for m in all_mappings:
        mappings_by_source.setdefault(m.pool_source_id, []).append(m)

    pool_questions_by_source: Dict[int, List[QuestionBank]] = {}
    for ps in pool_sources:
        pool_prefetched = getattr(ps.pool, "_prefetched_objects_cache", {})
        if "items" in pool_prefetched:
            pool_questions_by_source[ps.id] = [
                it.question for it in ps.pool.items.all()
                if getattr(it, "question", None) is not None and getattr(it.question, "is_active", False)
            ]
        else:
            item_qs = QuestionPoolItem.objects.filter(pool=ps.pool, question__is_active=True).select_related("question__section")
            if include_programming:
                item_qs = item_qs.select_related("question__programming_details").prefetch_related("question__programming_details__test_cases")
            pool_questions_by_source[ps.id] = [it.question for it in item_qs]

    ctx = {
        "pool_sources": pool_sources,
        "all_mappings": all_mappings,
        "mappings_by_source": mappings_by_source,
        "direct_questions": direct_questions,
        "pool_questions_by_source": pool_questions_by_source,
        "has_explicit_pool": bool(direct_questions or pool_sources),
    }
    setattr(assessment, cache_attr, ctx)
    return ctx


def _get_lazy_section_lookup(assessment: Assessment) -> SectionDirectoryLookup:
    cached = getattr(assessment, "_cached_lazy_section_lookup", None)
    if cached is None:
        cached = SectionDirectoryLookup(include_inactive=False)
        setattr(assessment, "_cached_lazy_section_lookup", cached)
    return cached


def _question_filter_for_section(section: AssessmentSection) -> Q:
    return (
        Q(section=section)
        | Q(section__code__iexact=section.code)
        | Q(section_type__iexact=section.code)
        | Q(section__name__iexact=section.name)
        | Q(section_type__iexact=section.name)
    )


def inspect_pool_sections(pool) -> List[Dict[str, Any]]:
    """
    Inspects all active questions inside a QuestionPool and returns a summary
    of distinct resolved canonical AssessmentSections + available/MCQ/Coding counts.
    """
    lookup = SectionDirectoryLookup(include_inactive=False)
    prefetched = getattr(pool, "_prefetched_objects_cache", {})
    if "items" in prefetched:
        items = [
            it for it in pool.items.all()
            if getattr(it, "question", None) is not None and getattr(it.question, "is_active", False)
        ]
    else:
        items = list(
            QuestionPoolItem.objects.filter(pool=pool, question__is_active=True)
            .select_related("question", "question__section", "question__programming_details")
            .order_by("order", "added_at")
        )

    section_stats: "OrderedDict[int, Dict[str, Any]]" = OrderedDict()
    for item in items:
        q = item.question
        sec = _resolve_question_section(q, lookup)
        if not sec:
            continue
        q_type = get_question_canonical_type(q)
        if sec.id not in section_stats:
            section_stats[sec.id] = {
                "section": sec,
                "section_id": sec.id,
                "section_name": sec.name,
                "section_code": sec.code,
                "available_questions_count": 0,
                "question_count": 0,
                "mcq_count": 0,
                "coding_count": 0,
                "sample_marks": getattr(q, "marks", None) or 1,
            }
        entry = section_stats[sec.id]
        entry["available_questions_count"] += 1
        entry["question_count"] += 1
        if q_type == "CODING":
            entry["coding_count"] += 1
        else:
            entry["mcq_count"] += 1

    return list(section_stats.values())


def get_mapped_question_ids_for_section(
    assessment: Assessment,
    target_section: AssessmentSection,
    lookup: Optional[SectionDirectoryLookup] = None,
) -> Set[int]:
    """
    Returns deduplicated active QuestionBank IDs mapped to `target_section` for `assessment`.
    """
    if not assessment or not assessment.pk or not target_section:
        return set()

    ctx = _get_assessment_source_context(assessment, include_programming=False)
    if not ctx["has_explicit_pool"]:
        return set(
            QuestionBank.objects.filter(
                _question_filter_for_section(target_section),
                is_active=True,
                is_global=True,
            ).values_list("id", flat=True)
        )

    lookup_getter = (lambda: lookup) if lookup is not None else (lambda: _get_lazy_section_lookup(assessment))
    matched_ids: Set[int] = set()

    for q in ctx["direct_questions"]:
        if _question_matches_section(q, target_section, lookup_getter):
            matched_ids.add(q.id)

    for ps in ctx["pool_sources"]:
        ps_mappings = ctx["mappings_by_source"].get(ps.id, [])
        pool_questions = ctx["pool_questions_by_source"].get(ps.id, [])
        if ps_mappings:
            enabled_source_sections = [
                m.source_section
                for m in ps_mappings
                if m.is_enabled and m.target_section_id == target_section.id and m.source_section is not None
            ]
            if not enabled_source_sections:
                continue
            for q in pool_questions:
                if any(_question_matches_section(q, src_sec, lookup_getter) for src_sec in enabled_source_sections):
                    matched_ids.add(q.id)
        else:
            if ps.section_id and ps.section_id != target_section.id:
                continue
            for q in pool_questions:
                if _question_matches_section(q, target_section, lookup_getter):
                    matched_ids.add(q.id)

    return matched_ids


def get_mapped_questions_qs_for_section(assessment: Assessment, target_section: AssessmentSection):
    """Returns deduplicated active QuestionBank QuerySet mapped to `target_section` for `assessment`."""
    ids = get_mapped_question_ids_for_section(assessment, target_section)
    if not ids:
        return QuestionBank.objects.none()
    return QuestionBank.objects.filter(id__in=ids, is_active=True).distinct()


def get_section_question_count_for_assessment(
    assessment: Assessment,
    section: AssessmentSection,
) -> int:
    """
    Returns exact available deduplicated active question count for a target AssessmentSection
    within an Assessment, honoring AssessmentPoolSectionMappings and direct questions.
    """
    return len(get_mapped_question_ids_for_section(assessment, section))


@transaction.atomic
def inherit_sections_from_pool_source(
    assessment: Assessment,
    pool_source: AssessmentPoolSource,
    custom_mappings: Optional[List[Dict[str, Any]]] = None,
) -> Dict[str, Any]:
    """
    Discovers canonical source sections inside `pool_source.pool`, creates/preserves
    AssessmentPoolSectionMapping records, and ensures target AssessmentSectionAllocations exist
    without deleting configured allocations.
    """
    lookup = SectionDirectoryLookup(include_inactive=False)
    existing_allocs = {
        alloc.section_id: alloc
        for alloc in assessment.section_allocations.select_related("section").order_by("order", "id")
    }
    max_order = max((alloc.order for alloc in existing_allocs.values()), default=0)

    pool_sections = inspect_pool_sections(pool_source.pool)
    discovered: "OrderedDict[int, Dict[str, Any]]" = OrderedDict()

    if pool_source.section_id:
        sec_obj = pool_source.section
        pool_cnt = next(
            (int(s["available_questions_count"]) for s in pool_sections if s["section_id"] == sec_obj.id),
            0,
        )
        discovered[sec_obj.id] = {
            "section": sec_obj,
            "pool_question_count": pool_cnt,
            "default_marks": 1,
        }
    else:
        for s_info in pool_sections:
            sec_obj = s_info["section"]
            discovered[sec_obj.id] = {
                "section": sec_obj,
                "pool_question_count": s_info["available_questions_count"],
                "default_marks": s_info.get("sample_marks") or 1,
            }

    custom_by_source: Dict[int, Dict[str, Any]] = {}
    if isinstance(custom_mappings, list):
        for cm in custom_mappings:
            if not isinstance(cm, dict):
                continue
            try:
                src_id = int(cm.get("source_section_id") or 0)
            except (TypeError, ValueError):
                src_id = 0
            if src_id:
                custom_by_source[src_id] = cm

    existing_mappings = {
        m.source_section_id: m
        for m in AssessmentPoolSectionMapping.objects.filter(pool_source=pool_source).select_related(
            "source_section", "target_section"
        )
    }

    target_sections_touched: "OrderedDict[int, Dict[str, Any]]" = OrderedDict()

    for src_sec_id, info in discovered.items():
        src_sec = info["section"]
        cm = custom_by_source.get(src_sec_id)
        existing_map = existing_mappings.get(src_sec_id)

        if cm and cm.get("target_section_id"):
            target_sec = AssessmentSection.objects.filter(id=int(cm["target_section_id"])).first() or src_sec
        elif existing_map:
            target_sec = existing_map.target_section
        elif pool_source.section_id:
            target_sec = pool_source.section
        else:
            target_sec = src_sec

        is_enabled = bool(cm.get("is_enabled", True)) if cm is not None else (existing_map.is_enabled if existing_map else True)
        raw_quota = cm.get("question_quota") if cm is not None else (existing_map.question_quota if existing_map else None)
        q_quota = int(raw_quota) if raw_quota not in (None, "", 0, "0") else None

        if existing_map:
            changed_fields = []
            if cm and cm.get("target_section_id") and existing_map.target_section_id != target_sec.id:
                existing_map.target_section = target_sec
                changed_fields.append("target_section")
            if cm is not None and existing_map.is_enabled != is_enabled:
                existing_map.is_enabled = is_enabled
                changed_fields.append("is_enabled")
            if cm is not None and existing_map.question_quota != q_quota:
                existing_map.question_quota = q_quota
                changed_fields.append("question_quota")
            if changed_fields:
                changed_fields.append("updated_at")
                existing_map.save(update_fields=changed_fields)
        else:
            AssessmentPoolSectionMapping.objects.create(
                assessment=assessment,
                pool_source=pool_source,
                source_section=src_sec,
                target_section=target_sec,
                is_enabled=is_enabled,
                question_quota=q_quota,
            )

        if is_enabled and target_sec.id not in target_sections_touched:
            target_sections_touched[target_sec.id] = {
                "section": target_sec,
                "pool_question_count": info["pool_question_count"],
                "default_marks": info["default_marks"],
            }
        elif is_enabled:
            target_sections_touched[target_sec.id]["pool_question_count"] += info["pool_question_count"]

    inherited_summary = []
    created_any = False

    # Clear cached prefetch on assessment so counts include newly created mappings
    if hasattr(assessment, "_prefetched_objects_cache"):
        assessment._prefetched_objects_cache.pop("pool_section_mappings", None)
        assessment._prefetched_objects_cache.pop("pool_sources", None)
    if hasattr(assessment, "_cached_available_q_ids"):
        delattr(assessment, "_cached_available_q_ids")

    for target_id, info in target_sections_touched.items():
        sec_obj = info["section"]
        pool_cnt = info["pool_question_count"]
        avail_cnt = get_section_question_count_for_assessment(assessment, sec_obj) or pool_cnt

        existing = existing_allocs.get(target_id)
        if existing:
            inherited_summary.append({
                "section_id": sec_obj.id,
                "section_name": sec_obj.name,
                "section_code": sec_obj.code,
                "pool_questions_count": pool_cnt,
                "available_questions_count": avail_cnt,
                "allocated_question_count": existing.question_count,
                "marks_per_question": existing.marks_per_question,
                "inherited_action": "RECONCILED_EXISTING",
            })
        else:
            max_order += 1
            requested_quota = int(pool_source.question_count or 0)
            if len(target_sections_touched) == 1 and requested_quota > 0:
                initial_quota = min(avail_cnt, requested_quota) if avail_cnt > 0 else requested_quota
            else:
                initial_quota = min(avail_cnt, requested_quota) if (requested_quota > 0 and avail_cnt > 0) else max(1, avail_cnt)

            default_marks = max(1, int(info.get("default_marks") or 1))
            if pool_source.pool.question_type == "MCQ":
                default_marks = 1

            alloc = AssessmentSectionAllocation.objects.create(
                assessment=assessment,
                section=sec_obj,
                question_count=initial_quota,
                marks_per_question=default_marks,
                order=max_order,
            )
            existing_allocs[target_id] = alloc
            created_any = True
            inherited_summary.append({
                "section_id": sec_obj.id,
                "section_name": sec_obj.name,
                "section_code": sec_obj.code,
                "pool_questions_count": pool_cnt,
                "available_questions_count": avail_cnt,
                "allocated_question_count": alloc.question_count,
                "marks_per_question": alloc.marks_per_question,
                "inherited_action": "CREATED",
            })

    if created_any:
        recalculated_marks = sum(
            max(0, int(a.question_count or 0)) * max(1, int(a.marks_per_question or 1))
            for a in existing_allocs.values()
        )
        if recalculated_marks > 0:
            assessment.total_marks = recalculated_marks
            assessment.save(update_fields=["total_marks", "updated_at"])

    return {
        "inherited_sections": inherited_summary,
        "total_allocations": len(existing_allocs),
        "created_count": sum(1 for item in inherited_summary if item["inherited_action"] == "CREATED"),
        "reconciled_count": sum(1 for item in inherited_summary if item["inherited_action"] == "RECONCILED_EXISTING"),
    }


def reconcile_assessment_pool_mappings(
    assessment: Assessment,
    confirm_destructive: bool = False,
) -> Dict[str, Any]:
    """
    Compares linked QuestionPool contents against stored AssessmentPoolSectionMappings.
    - Discovers newly added source section groups inside linked pools (returns added_groups).
    - Detects source section groups that became empty after linking (returns removed_groups + warning).
    - NEVER silently deletes configured AssessmentSectionAllocations or mutates past attempts.
    - When confirm_destructive=True, safely disables empty mappings and registers new groups.
    """
    added_groups = []
    removed_groups = []
    warnings = []

    pool_sources = list(
        assessment.pool_sources.filter(pool__is_active=True)
        .select_related("pool", "section")
        .prefetch_related("section_mappings__source_section", "section_mappings__target_section")
    )

    for ps in pool_sources:
        current_sections = inspect_pool_sections(ps.pool)
        current_by_sec_id = {s["section_id"]: s for s in current_sections}
        stored_by_src_id = {m.source_section_id: m for m in ps.section_mappings.all()}

        for sec_id, s_info in current_by_sec_id.items():
            if sec_id not in stored_by_src_id:
                added_groups.append({
                    "pool_source_id": ps.id,
                    "pool_id": str(ps.pool_id),
                    "pool_name": ps.pool.name,
                    "source_section_id": sec_id,
                    "source_section_name": s_info["section_name"],
                    "source_section_code": s_info["section_code"],
                    "available_count": s_info["available_questions_count"],
                })
                if confirm_destructive:
                    target_sec = ps.section or s_info["section"]
                    AssessmentPoolSectionMapping.objects.get_or_create(
                        pool_source=ps,
                        source_section=s_info["section"],
                        defaults={
                            "assessment": assessment,
                            "target_section": target_sec,
                            "is_enabled": True,
                        },
                    )

        for src_sec_id, m in stored_by_src_id.items():
            if m.is_enabled and src_sec_id not in current_by_sec_id:
                removed_groups.append({
                    "mapping_id": m.id,
                    "pool_source_id": ps.id,
                    "pool_name": ps.pool.name,
                    "source_section_id": src_sec_id,
                    "source_section_name": m.source_section.name,
                    "source_section_code": m.source_section.code,
                    "target_section_id": m.target_section_id,
                    "target_section_name": m.target_section.name,
                })
                warnings.append(
                    f"Pool '{ps.pool.name}' no longer has active '{m.source_section.name}' questions "
                    f"(mapped to '{m.target_section.name}'). Confirm reconciliation or adjust section quotas."
                )
                if confirm_destructive:
                    m.is_enabled = False
                    m.save(update_fields=["is_enabled", "updated_at"])

    allocs = list(assessment.section_allocations.select_related("section").order_by("order", "id"))
    for alloc in allocs:
        avail = get_section_question_count_for_assessment(assessment, alloc.section)
        if avail < alloc.question_count:
            warnings.append(
                f"Section '{alloc.section.name}' requires {alloc.question_count} question(s), "
                f"but only {avail} mapped question(s) are currently available."
            )

    return {
        "added_groups": added_groups,
        "removed_groups": removed_groups,
        "warnings": warnings,
        "requires_confirmation": len(removed_groups) > 0,
    }


def get_assessment_pool_mappings_workspace(assessment: Assessment) -> Dict[str, Any]:
    """Returns full UI payload for pool-source section mappings, breakdown, and allocations."""
    pool_sources = list(
        assessment.pool_sources.filter(pool__is_active=True)
        .select_related("pool", "section")
        .prefetch_related(
            "pool__items__question__section",
            "pool__items__question__programming_details",
            "section_mappings__source_section",
            "section_mappings__target_section",
        )
    )

    # Ensure unmapped pool sources have initial identity mappings created idempotently
    for ps in pool_sources:
        if not ps.section_mappings.exists():
            inherit_sections_from_pool_source(assessment, ps)

    # Re-load mappings after possible backfill
    mappings = list(
        AssessmentPoolSectionMapping.objects.filter(assessment=assessment)
        .select_related("pool_source__pool", "source_section", "target_section")
        .order_by("pool_source_id", "source_section__name")
    )

    pool_breakdowns: Dict[str, Dict[int, Dict[str, Any]]] = {}
    pool_sources_payload = []
    for ps in pool_sources:
        breakdown = inspect_pool_sections(ps.pool)
        pool_breakdowns[str(ps.id)] = {b["section_id"]: b for b in breakdown}
        pool_sources_payload.append({
            "id": ps.id,
            "pool_id": str(ps.pool_id),
            "pool_name": ps.pool.name,
            "pool_code": ps.pool.code,
            "pool_question_type": ps.pool.question_type,
            "section_id": ps.section_id,
            "section_name": ps.section.name if ps.section else "",
            "question_count": ps.question_count,
            "randomize": ps.randomize,
            "section_breakdown": [
                {
                    "section_id": b["section_id"],
                    "section_name": b["section_name"],
                    "section_code": b["section_code"],
                    "available_questions_count": b["available_questions_count"],
                    "mcq_count": b["mcq_count"],
                    "coding_count": b["coding_count"],
                }
                for b in breakdown
            ],
        })

    mappings_payload = []
    for m in mappings:
        b = pool_breakdowns.get(str(m.pool_source_id), {}).get(m.source_section_id)
        avail_in_group = b["available_questions_count"] if b else 0
        mappings_payload.append({
            "id": m.id,
            "pool_source_id": m.pool_source_id,
            "pool_id": str(m.pool_source.pool_id),
            "pool_name": m.pool_source.pool.name,
            "pool_code": m.pool_source.pool.code,
            "pool_question_type": m.pool_source.pool.question_type,
            "source_section_id": m.source_section_id,
            "source_section_name": m.source_section.name,
            "source_section_code": m.source_section.code,
            "target_section_id": m.target_section_id,
            "target_section_name": m.target_section.name,
            "target_section_code": m.target_section.code,
            "available_count": avail_in_group,
            "mcq_count": b["mcq_count"] if b else 0,
            "coding_count": b["coding_count"] if b else 0,
            "is_enabled": m.is_enabled,
            "question_quota": m.question_quota,
        })

    allocs = list(assessment.section_allocations.select_related("section").order_by("order", "id"))
    sections_payload = [
        {
            "id": alloc.id,
            "section_id": alloc.section_id,
            "section_name": alloc.section.name,
            "section_code": alloc.section.code,
            "question_count": alloc.question_count,
            "marks_per_question": alloc.marks_per_question,
            "order": alloc.order,
            "available_questions_count": get_section_question_count_for_assessment(assessment, alloc.section),
        }
        for alloc in allocs
    ]

    reconciliation = reconcile_assessment_pool_mappings(assessment, confirm_destructive=False)
    is_locked = assessment.attempts.filter(started_at__isnull=False, is_simulation=False).exists()

    return {
        "assessment_id": str(assessment.id),
        "assessment_status": assessment.status,
        "is_locked_by_attempts": is_locked,
        "pool_sources": pool_sources_payload,
        "mappings": mappings_payload,
        "sections": sections_payload,
        "reconciliation": reconciliation,
    }


def select_mapped_questions_for_section(
    assessment: Assessment,
    alloc: AssessmentSectionAllocation,
    exclude_question_ids: Optional[Set[int]] = None,
) -> List[QuestionBank]:
    """
    Selects `alloc.question_count` deduplicated questions for `alloc.section` using
    cached assessment source context + enabled AssessmentPoolSectionMappings.
    Honors per-group `question_quota` if configured before balancing across the remainder.
    """
    from .services import _stratified_sample_questions

    needed = int(alloc.question_count or 0)
    if needed <= 0:
        return []

    excluded: Set[int] = set(exclude_question_ids or set())
    ctx = _get_assessment_source_context(assessment, include_programming=True)
    lookup_getter = lambda: _get_lazy_section_lookup(assessment)
    selected: List[QuestionBank] = []

    enabled_mappings = [
        m
        for m in ctx["all_mappings"]
        if m.is_enabled and m.target_section_id == alloc.section_id
    ]

    # First satisfy any explicit per-group question_quota constraints
    for m in enabled_mappings:
        group_quota = int(m.question_quota or 0)
        if group_quota <= 0:
            continue
        remaining_needed = needed - len(selected)
        if remaining_needed <= 0:
            break
        draw_count = min(group_quota, remaining_needed)
        pool_questions = ctx["pool_questions_by_source"].get(m.pool_source_id, [])
        candidates = [
            q
            for q in pool_questions
            if q.id not in excluded
            and _question_matches_section(q, m.source_section, lookup_getter)
        ]
        if len(candidates) < draw_count:
            from rest_framework.exceptions import ValidationError
            raise ValidationError({
                "bank_error": (
                    f"Insufficient questions in mapped group '{m.source_section.name}' of pool '{m.pool_source.pool.name}' "
                    f"for section '{alloc.section.name}': found {len(candidates)}, requires {draw_count}."
                )
            })
        chosen = _stratified_sample_questions(candidates, draw_count)
        for q in chosen:
            selected.append(q)
            excluded.add(q.id)

    remaining = needed - len(selected)
    if remaining > 0:
        if not ctx["has_explicit_pool"]:
            pool_qs = list(
                QuestionBank.objects.filter(
                    _question_filter_for_section(alloc.section),
                    is_active=True,
                    is_global=True,
                )
                .exclude(id__in=excluded)
                .select_related("programming_details", "section")
                .prefetch_related("programming_details__test_cases")
                .distinct()
            )
        else:
            candidates_by_id: Dict[int, QuestionBank] = {}
            for q in ctx["direct_questions"]:
                if q.id not in excluded and _question_matches_section(q, alloc.section, lookup_getter):
                    candidates_by_id[q.id] = q
            for ps in ctx["pool_sources"]:
                ps_mappings = ctx["mappings_by_source"].get(ps.id, [])
                pool_questions = ctx["pool_questions_by_source"].get(ps.id, [])
                if ps_mappings:
                    enabled_srcs = [
                        m.source_section
                        for m in ps_mappings
                        if m.is_enabled and m.target_section_id == alloc.section_id and m.source_section is not None
                    ]
                    if not enabled_srcs:
                        continue
                    for q in pool_questions:
                        if q.id not in excluded and any(
                            _question_matches_section(q, src_sec, lookup_getter) for src_sec in enabled_srcs
                        ):
                            candidates_by_id[q.id] = q
                else:
                    if ps.section_id and ps.section_id != alloc.section_id:
                        continue
                    for q in pool_questions:
                        if q.id not in excluded and _question_matches_section(q, alloc.section, lookup_getter):
                            candidates_by_id[q.id] = q
            pool_qs = list(candidates_by_id.values())

        if len(pool_qs) < remaining:
            from rest_framework.exceptions import ValidationError
            total_avail = len(pool_qs) + len(selected)
            raise ValidationError({
                "bank_error": (
                    f"Insufficient '{alloc.section.name}' ({alloc.section.code}) questions in question pool for "
                    f"'{assessment.title}': found {total_avail}, requires {needed} (shortage of {needed - total_avail})."
                )
            })
        chosen = _stratified_sample_questions(pool_qs, remaining)
        for q in chosen:
            selected.append(q)
            excluded.add(q.id)

    return selected[:needed]
