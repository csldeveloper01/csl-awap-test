# Safe data backfill linking legacy Candidates to normalized Department records
# while preserving original free-text department strings and keeping section_ref nullable.

from django.db import migrations


def _normalize_hierarchy_name(name: str) -> str:
    if not name:
        return ""
    return " ".join(str(name).strip().lower().split())


def backfill_candidate_departments(apps, schema_editor):
    Candidate = apps.get_model("assessments", "Candidate")
    Department = apps.get_model("assessments", "Department")

    dept_cache = {
        (dept.college_id, dept.normalized_name): dept.id
        for dept in Department.objects.all()
    }

    placeholders = {"general", "n/a", "na", "none", "-", "unknown"}
    to_update = []

    qs = (
        Candidate.objects.filter(
            college_ref_id__isnull=False,
            department_ref_id__isnull=True,
        )
        .exclude(department="")
        .only("id", "college_ref_id", "department", "department_ref_id")
    )

    for cand in qs.iterator(chunk_size=500):
        clean_name = " ".join((cand.department or "").strip().split())
        norm_name = _normalize_hierarchy_name(clean_name)
        if not norm_name or norm_name in placeholders:
            continue

        key = (cand.college_ref_id, norm_name)
        dept_id = dept_cache.get(key)
        if dept_id is None:
            dept_obj, _ = Department.objects.get_or_create(
                college_id=cand.college_ref_id,
                normalized_name=norm_name,
                defaults={
                    "name": clean_name[:150],
                    "is_active": True,
                },
            )
            dept_id = dept_obj.id
            dept_cache[key] = dept_id

        cand.department_ref_id = dept_id
        to_update.append(cand)
        if len(to_update) >= 500:
            Candidate.objects.bulk_update(to_update, ["department_ref_id"])
            to_update.clear()

    if to_update:
        Candidate.objects.bulk_update(to_update, ["department_ref_id"])


def noop_reverse(apps, schema_editor):
    # Preserve historical data safely on reverse without destructive edits.
    pass


class Migration(migrations.Migration):

    dependencies = [
        ("assessments", "0032_collegesection_alter_assessmentauditlog_action_and_more"),
    ]

    operations = [
        migrations.RunPython(backfill_candidate_departments, noop_reverse),
    ]
