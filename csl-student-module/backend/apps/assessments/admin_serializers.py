from rest_framework import serializers
from django.utils import timezone
from .models import (
    Candidate,
    College,
    Department,
    CollegeSection,
    Assessment,
    AssessmentAttempt,
    AttemptQuestionSnapshot,
    AssessmentConfig,
    IntegrityEvent,
    QuestionBank,
    AssessmentAuditLog,
    AssessmentSection,
    AssessmentSectionAllocation,
    QuestionPool,
    QuestionPoolItem,
    AssessmentPoolSource,
    AdminAccessGrant,
    RecoveryEvent,
    Drive,
    DriveAssessment,
    DriveRegistration,
    DriveInvitation,
    ProctoringSession,
    ProctoringCalibration,
    ProctoringEvent,
    ProctoringEvidence,
    ProgrammingQuestion,
    ProgrammingTestCase,
    CodeSubmission,
    normalize_hex_color,
    normalize_hierarchy_name,
    default_export_score_thresholds,
)
from .question_type_utils import (
    POOL_QUESTION_TYPES,
    get_question_canonical_type,
    get_pool_type_breakdown,
    compute_pool_health,
)


class AdminAssessmentSectionSerializer(serializers.ModelSerializer):
    questions_count = serializers.SerializerMethodField()
    assessments_count = serializers.SerializerMethodField()

    class Meta:
        model = AssessmentSection
        fields = [
            "id",
            "name",
            "code",
            "description",
            "is_active",
            "order",
            "questions_count",
            "assessments_count",
            "created_at",
            "updated_at",
        ]

    def get_questions_count(self, obj):
        return QuestionBank.objects.filter(section_type=obj.code).count()

    def get_assessments_count(self, obj):
        return obj.assessment_allocations.count()

    def validate_name(self, value):
        val = value.strip()
        if len(val) < 2:
            raise serializers.ValidationError("Section name must be at least 2 characters.")
        existing = AssessmentSection.objects.filter(name__iexact=val)
        if self.instance:
            existing = existing.exclude(id=self.instance.id)
        if existing.exists():
            raise serializers.ValidationError(f"A section named '{val}' already exists.")
        return val

    def validate_code(self, value):
        val = value.strip().upper()
        if len(val) < 2:
            raise serializers.ValidationError("Section code must be at least 2 characters.")
        existing = AssessmentSection.objects.filter(code__iexact=val)
        if self.instance:
            existing = existing.exclude(id=self.instance.id)
        if existing.exists():
            raise serializers.ValidationError(f"Section code '{val}' is already taken.")
        return val


class AdminAssessmentSectionAllocationSerializer(serializers.ModelSerializer):
    section_id = serializers.IntegerField(source="section.id", read_only=True)
    section_name = serializers.CharField(source="section.name", read_only=True)
    section_code = serializers.CharField(source="section.code", read_only=True)
    available_questions_count = serializers.SerializerMethodField()

    class Meta:
        model = AssessmentSectionAllocation
        fields = [
            "id",
            "section_id",
            "section_name",
            "section_code",
            "question_count",
            "marks_per_question",
            "order",
            "available_questions_count",
        ]

    def get_available_questions_count(self, obj):
        if hasattr(obj, "_cached_available_questions_count"):
            return obj._cached_available_questions_count
        from .section_inheritance_service import get_section_question_count_for_assessment
        return get_section_question_count_for_assessment(obj.assessment, obj.section)



class AdminCollegeListSerializer(serializers.ModelSerializer):
    candidates_count = serializers.SerializerMethodField()
    assigned_assessments_count = serializers.SerializerMethodField()
    active_attempts_count = serializers.SerializerMethodField()
    active_departments_count = serializers.SerializerMethodField()
    is_ready = serializers.SerializerMethodField()

    class Meta:
        model = College
        fields = [
            "id",
            "name",
            "code",
            "address",
            "location",
            "district",
            "city",
            "institution_type",
            "affiliation",
            "website",
            "contact_email",
            "contact_phone",
            "admin_contact_name",
            "is_verified",
            "normalized_name",
            "aliases",
            "is_active",
            "created_at",
            "updated_at",
            "candidates_count",
            "assigned_assessments_count",
            "active_attempts_count",
            "active_departments_count",
            "is_ready",
        ]

    def get_active_departments_count(self, obj):
        if hasattr(obj, "annotated_active_departments_count"):
            return obj.annotated_active_departments_count
        return obj.departments.filter(is_active=True).count()

    def get_is_ready(self, obj):
        return self.get_active_departments_count(obj) > 0

    def get_candidates_count(self, obj):
        if hasattr(obj, "annotated_candidates_count"):
            return obj.annotated_candidates_count
        return obj.candidates.count()

    def get_assigned_assessments_count(self, obj):
        if hasattr(obj, "annotated_assessments_count"):
            return obj.annotated_assessments_count
        return obj.assigned_assessments.count()

    def get_active_attempts_count(self, obj):
        if hasattr(obj, "annotated_active_attempts_count"):
            return obj.annotated_active_attempts_count
        return AssessmentAttempt.objects.filter(
            candidate__college_ref=obj,
            state__in=[AssessmentAttempt.State.CREATED, AssessmentAttempt.State.IN_PROGRESS],
        ).count()


class AdminCollegeCreateUpdateSerializer(serializers.ModelSerializer):
    class Meta:
        model = College
        fields = [
            "id",
            "name",
            "code",
            "address",
            "location",
            "district",
            "city",
            "institution_type",
            "affiliation",
            "website",
            "contact_email",
            "contact_phone",
            "admin_contact_name",
            "is_verified",
            "aliases",
            "is_active",
        ]

    def validate_name(self, value):
        val = value.strip()
        if len(val) < 2:
            raise serializers.ValidationError("Institution name must be at least 2 characters.")
        return val

    def validate_code(self, value):
        val = value.strip().upper()
        if len(val) < 2:
            raise serializers.ValidationError("Institution code must be at least 2 characters.")
        existing = College.objects.filter(code__iexact=val)
        if self.instance:
            existing = existing.exclude(id=self.instance.id)
        if existing.exists():
            raise serializers.ValidationError(f"Institution code '{val}' is already taken.")
        return val


class AdminAssessmentAuditLogSerializer(serializers.ModelSerializer):
    reversed_by_username = serializers.CharField(source="reversed_by.username", read_only=True, default="")

    class Meta:
        model = AssessmentAuditLog
        fields = [
            "id",
            "action",
            "entity_type",
            "entity_id",
            "performed_by_name",
            "timestamp",
            "details",
            "is_reversible",
            "reversal_status",
            "previous_state",
            "new_state",
            "reversed_at",
            "reversed_by_username",
        ]


class AdminAssessmentListSerializer(serializers.ModelSerializer):
    eligible_colleges = serializers.SerializerMethodField()
    eligible_colleges_count = serializers.SerializerMethodField()
    attempts_count = serializers.SerializerMethodField()
    in_progress_count = serializers.SerializerMethodField()
    submitted_count = serializers.SerializerMethodField()
    is_open = serializers.SerializerMethodField()
    pool_questions_count = serializers.SerializerMethodField()
    pool_aptitude_count = serializers.SerializerMethodField()
    pool_coding_count = serializers.SerializerMethodField()
    pool_sufficient = serializers.SerializerMethodField()
    sections = serializers.SerializerMethodField()

    pdf_filename = serializers.SerializerMethodField()
    pdf_file_size = serializers.SerializerMethodField()
    pdf_uploaded_at = serializers.SerializerMethodField()
    eligible_candidates_count = serializers.SerializerMethodField()
    drives = serializers.SerializerMethodField()
    drives_count = serializers.SerializerMethodField()
    is_standalone = serializers.SerializerMethodField()
    started_attempts_count = serializers.SerializerMethodField()

    class Meta:
        model = Assessment
        fields = [
            "id",
            "code",
            "title",
            "description",
            "status",
            "assessment_type",
            "visibility",
            "access_code",
            "is_open",
            "is_results_released",
            "results_released_at",
            "duration_minutes",
            "total_marks",
            "question_marks",
            "aptitude_count",
            "coding_count",
            "max_attempts",
            "max_tab_switches_warning",
            "auto_submit_on_tab_limit",
            "proctoring_auto_submit_enabled",
            "max_camera_violations",
            "max_face_absence_seconds",
            "multiple_face_threshold",
            "max_devtools_incidents",
            "screen_share_policy",
            "scheduled_start_time",
            "scheduled_end_time",
            "opened_at",
            "closed_at",
            "close_policy",
            "created_at",
            "updated_at",
            "eligible_colleges",
            "eligible_colleges_count",
            "eligible_candidates_count",
            "attempts_count",
            "in_progress_count",
            "submitted_count",
            "pool_questions_count",
            "pool_aptitude_count",
            "pool_coding_count",
            "pool_sufficient",
            "sections",
            "delivery_mode",
            "pdf_filename",
            "pdf_file_size",
            "pdf_uploaded_at",
            "drives",
            "drives_count",
            "is_standalone",
            "is_seb_required",
            "seb_browser_exam_key",
            "seb_config_key",
            "passing_marks",
            "passing_percentage",
            "instructions",
            "started_attempts_count",
        ]

    def get_pdf_filename(self, obj):
        try:
            return obj.pdf_document.original_filename if hasattr(obj, "pdf_document") and obj.pdf_document else None
        except Exception:
            return None

    def get_pdf_file_size(self, obj):
        try:
            return obj.pdf_document.file_size if hasattr(obj, "pdf_document") and obj.pdf_document else None
        except Exception:
            return None

    def get_pdf_uploaded_at(self, obj):
        try:
            return obj.pdf_document.uploaded_at if hasattr(obj, "pdf_document") and obj.pdf_document else None
        except Exception:
            return None

    def get_sections(self, obj):
        try:
            prefetched = getattr(obj, "_prefetched_objects_cache", {})
            if "section_allocations" in prefetched:
                allocs = sorted(obj.section_allocations.all(), key=lambda a: (a.order, a.id))
            else:
                allocs = list(obj.section_allocations.select_related("section").order_by("order", "id"))
            if allocs:
                from .section_inheritance_service import get_section_question_count_for_assessment
                for alloc in allocs:
                    sec = alloc.section
                    if not sec:
                        alloc._cached_available_questions_count = 0
                        continue
                    alloc._cached_available_questions_count = get_section_question_count_for_assessment(obj, sec)
            return AdminAssessmentSectionAllocationSerializer(allocs, many=True).data
        except Exception:
            return []

    def get_is_open(self, obj):
        return obj.is_currently_open()

    def _get_cached_explicit_questions(self, obj):
        """
        Resolves active direct + pool-sourced QuestionBank rows once per Assessment instance,
        reusing prefetched relations when present to eliminate repeated N+1 queries.
        """
        cached = getattr(obj, "_cached_explicit_pool_questions", None)
        if cached is not None:
            return cached

        prefetched = getattr(obj, "_prefetched_objects_cache", {})
        if "questions" in prefetched and "pool_sources" in prefetched:
            seen_ids = set()
            items = []
            for q in obj.questions.all():
                if getattr(q, "is_active", False) and q.id not in seen_ids:
                    seen_ids.add(q.id)
                    items.append(q)
            for src in obj.pool_sources.all():
                pool = getattr(src, "pool", None)
                if not pool or not getattr(pool, "is_active", False):
                    continue
                for p_item in pool.items.all():
                    q = getattr(p_item, "question", None)
                    if q and getattr(q, "is_active", False) and q.id not in seen_ids:
                        seen_ids.add(q.id)
                        items.append(q)
            setattr(obj, "_cached_explicit_pool_questions", items)
            return items

        direct_ids = set(obj.questions.filter(is_active=True).values_list("id", flat=True))
        pool_ids = set(
            QuestionBank.objects.filter(
                pool_items__pool__assessment_sources__assessment=obj,
                pool_items__pool__is_active=True,
                is_active=True,
            ).values_list("id", flat=True)
        )
        combined_ids = direct_ids | pool_ids
        if not combined_ids:
            items = []
        else:
            items = list(QuestionBank.objects.filter(id__in=combined_ids, is_active=True).select_related("section"))
        setattr(obj, "_cached_explicit_pool_questions", items)
        return items

    def get_pool_questions_count(self, obj):
        return len(self._get_cached_explicit_questions(obj))

    def get_pool_aptitude_count(self, obj):
        return sum(1 for q in self._get_cached_explicit_questions(obj) if q.section_type == QuestionBank.SectionType.APTITUDE)

    def get_pool_coding_count(self, obj):
        return sum(1 for q in self._get_cached_explicit_questions(obj) if q.section_type == QuestionBank.SectionType.CODING)

    def get_pool_sufficient(self, obj):
        available_questions = self._get_cached_explicit_questions(obj)
        if not available_questions:
            return False
        try:
            prefetched = getattr(obj, "_prefetched_objects_cache", {})
            if "section_allocations" in prefetched:
                allocs = list(obj.section_allocations.all())
            else:
                allocs = list(obj.section_allocations.select_related("section").all())
            if allocs:
                from .section_inheritance_service import get_section_question_count_for_assessment
                for alloc in allocs:
                    sec = alloc.section
                    if not sec:
                        return False
                    cnt = get_section_question_count_for_assessment(obj, sec)
                    if cnt < alloc.question_count:
                        return False
                return True
        except Exception:
            pass
        apt_req = obj.aptitude_count or 0
        cod_req = obj.coding_count or 0
        if apt_req == 0 and cod_req == 0:
            return False
        apt = sum(1 for q in available_questions if q.section_type == QuestionBank.SectionType.APTITUDE)
        cod = sum(1 for q in available_questions if q.section_type == QuestionBank.SectionType.CODING)
        return (apt >= apt_req) and (cod >= cod_req)

    def get_eligible_colleges(self, obj):
        return [{"id": c.id, "name": c.name, "code": c.code} for c in obj.eligible_colleges.all()]

    def get_eligible_colleges_count(self, obj):
        if hasattr(obj, "annotated_eligible_colleges_count"):
            return obj.annotated_eligible_colleges_count
        prefetched = getattr(obj, "_prefetched_objects_cache", {})
        if "eligible_colleges" in prefetched:
            return len(obj.eligible_colleges.all())
        return obj.eligible_colleges.count()

    def get_eligible_candidates_count(self, obj):
        if hasattr(obj, "annotated_eligible_candidates_count"):
            return obj.annotated_eligible_candidates_count
        prefetched = getattr(obj, "_prefetched_objects_cache", {})
        if "eligible_candidates" in prefetched:
            return len(obj.eligible_candidates.all())
        return obj.eligible_candidates.count()

    def get_attempts_count(self, obj):
        if hasattr(obj, "annotated_attempts_count"):
            return obj.annotated_attempts_count
        return obj.attempts.count()

    def get_in_progress_count(self, obj):
        if hasattr(obj, "annotated_in_progress_count"):
            return obj.annotated_in_progress_count
        return obj.attempts.filter(
            state__in=[AssessmentAttempt.State.CREATED, AssessmentAttempt.State.IN_PROGRESS]
        ).count()

    def get_submitted_count(self, obj):
        if hasattr(obj, "annotated_submitted_count"):
            return obj.annotated_submitted_count
        return obj.attempts.filter(
            state__in=[
                AssessmentAttempt.State.SUBMITTED,
                AssessmentAttempt.State.COMPLETED_PENDING_MANUAL_EVALUATION,
            ]
        ).count()

    def get_drives(self, obj):
        try:
            prefetched = getattr(obj, "_prefetched_objects_cache", {})
            if "assessment_drives" in prefetched:
                return [
                    {"id": str(da.drive.id), "name": da.drive.name, "code": da.drive.code, "drive_code": da.drive.drive_code}
                    for da in obj.assessment_drives.all()
                    if da.drive
                ]
            return [{"id": str(d.id), "name": d.name, "code": d.code, "drive_code": d.drive_code} for d in obj.drives.all()]
        except Exception:
            return []

    def get_drives_count(self, obj):
        try:
            prefetched = getattr(obj, "_prefetched_objects_cache", {})
            if "drives" in prefetched:
                return len(obj.drives.all())
            if "assessment_drives" in prefetched:
                return len({da.drive_id for da in obj.assessment_drives.all()})
            return obj.drives.count()
        except Exception:
            return 0

    def get_is_standalone(self, obj):
        try:
            prefetched = getattr(obj, "_prefetched_objects_cache", {})
            if "assessment_drives" in prefetched:
                if any(da.status == "ACTIVE" for da in obj.assessment_drives.all()):
                    return False
                return getattr(obj, "is_standalone", True)
            from .models import DriveAssessment
            if DriveAssessment.objects.filter(assessment_id=obj.id, status="ACTIVE").exists():
                return False
            return getattr(obj, "is_standalone", True)
        except Exception:
            return True

    def get_started_attempts_count(self, obj):
        if hasattr(obj, "annotated_started_attempts_count"):
            return obj.annotated_started_attempts_count
        return obj.attempts.filter(started_at__isnull=False, is_simulation=False).count()


class AdminAssessmentCreateUpdateSerializer(serializers.ModelSerializer):
    eligible_college_ids = serializers.ListField(
        child=serializers.IntegerField(),
        required=False,
        write_only=True,
    )
    eligible_candidate_ids = serializers.ListField(
        child=serializers.CharField(),
        required=False,
        write_only=True,
    )
    drive_ids = serializers.ListField(
        child=serializers.CharField(),
        required=False,
        write_only=True,
    )
    sections = serializers.ListField(
        child=serializers.DictField(),
        required=False,
        write_only=True,
    )
    delivery_mode = serializers.ChoiceField(
        choices=Assessment.DeliveryMode.choices,
        default=Assessment.DeliveryMode.MCQ,
        required=False,
    )
    pdf_file = serializers.FileField(
        required=False,
        write_only=True,
        allow_null=True,
    )

    class Meta:
        model = Assessment
        fields = [
            "id",
            "code",
            "title",
            "description",
            "assessment_type",
            "visibility",
            "access_code",
            "delivery_mode",
            "pdf_file",
            "duration_minutes",
            "total_marks",
            "question_marks",
            "aptitude_count",
            "coding_count",
            "max_attempts",
            "max_tab_switches_warning",
            "auto_submit_on_tab_limit",
            "proctoring_auto_submit_enabled",
            "max_camera_violations",
            "max_face_absence_seconds",
            "multiple_face_threshold",
            "max_devtools_incidents",
            "screen_share_policy",
            "scheduled_start_time",
            "scheduled_end_time",
            "close_policy",
            "eligible_college_ids",
            "eligible_candidate_ids",
            "drive_ids",
            "sections",
            "is_standalone",
            "is_seb_required",
            "seb_browser_exam_key",
            "seb_config_key",
            "passing_marks",
            "passing_percentage",
            "instructions",
        ]

    def validate_code(self, value):
        val = value.strip().upper()
        if len(val) < 2:
            raise serializers.ValidationError("Assessment code must be at least 2 characters.")
        existing = Assessment.objects.filter(code__iexact=val)
        if self.instance:
            existing = existing.exclude(id=self.instance.id)
        if existing.exists():
            raise serializers.ValidationError(f"Assessment code '{val}' is already taken.")
        return val

    def validate_title(self, value):
        val = value.strip()
        if len(val) < 3:
            raise serializers.ValidationError("Title must be at least 3 characters.")
        return val

    def validate(self, data):
        duration = data.get("duration_minutes", getattr(self.instance, "duration_minutes", 60))
        total = data.get("total_marks", getattr(self.instance, "total_marks", 50))
        max_attempts = data.get("max_attempts", getattr(self.instance, "max_attempts", 1))
        delivery_mode = data.get("delivery_mode", getattr(self.instance, "delivery_mode", Assessment.DeliveryMode.MCQ))

        errors = {}
        if duration < 1:
            errors["duration_minutes"] = "Duration must be at least 1 minute."
        if max_attempts < 1:
            errors["max_attempts"] = "Max attempts must be at least 1."

        question_marks = data.get("question_marks")
        if question_marks is not None:
            if not isinstance(question_marks, dict):
                errors["question_marks"] = "question_marks must be a JSON object mapping question IDs to marks."
            else:
                for q_id, mark_val in question_marks.items():
                    if isinstance(mark_val, bool) or not isinstance(mark_val, (int, float)) or mark_val <= 0:
                        errors["question_marks"] = f"Marks for question '{q_id}' must be a number greater than zero."
                        break

        # PDF Assessment Mode validation
        if delivery_mode == Assessment.DeliveryMode.PDF_CODING:
            if total is None or total <= 0:
                errors["total_marks"] = "Total marks must be greater than zero for PDF assessments."
            from django.conf import settings
            from .pdf_utils import validate_pdf_file

            if not getattr(settings, "ENABLE_PDF_ASSESSMENT_MODE", True):
                errors["delivery_mode"] = "PDF Assessment Mode is currently disabled."

            # File upload check (can be in data or request.FILES)
            pdf_file = data.get("pdf_file")
            req = self.context.get("request")
            if not pdf_file and req and hasattr(req, "FILES"):
                pdf_file = req.FILES.get("pdf_file") or req.FILES.get("file")

            if not self.instance and not pdf_file:
                errors["pdf_file"] = "A valid PDF question paper must be uploaded when creating a PDF Assessment Mode round."
            elif pdf_file:
                is_valid, err_msg, meta = validate_pdf_file(pdf_file)
                if not is_valid:
                    errors["pdf_file"] = err_msg
                else:
                    self._validated_pdf_metadata = meta
            elif self.instance:
                # If updating an assessment, check if it already has a PDF attached
                has_pdf = hasattr(self.instance, "pdf_document") and self.instance.pdf_document is not None
                target_status = data.get("status", self.instance.status)
                if target_status in [Assessment.Status.READY, Assessment.Status.OPEN] and not has_pdf:
                    errors["pdf_file"] = "This assessment does not have an attached PDF question paper. Please upload a PDF before preparing or opening."

            if total < 1:
                errors["total_marks"] = "Total marks must be at least 1."

            if errors:
                raise serializers.ValidationError(errors)
            return data

        sections_data = self.initial_data.get("sections")
        target_status = data.get("status", getattr(self.instance, "status", Assessment.Status.DRAFT))

        if sections_data is not None:
            if not isinstance(sections_data, list) or len(sections_data) == 0:
                errors["sections"] = "At least one section must be configured for the assessment."
            else:
                if self.instance:
                    active_attempts = self.instance.attempts.filter(
                        state__in=[AssessmentAttempt.State.CREATED, AssessmentAttempt.State.IN_PROGRESS]
                    ).count()
                    if active_attempts > 0:
                        errors["sections"] = f"Cannot reconfigure sections while {active_attempts} candidate attempt(s) are active or created."

                calculated_total = 0
                seen_sec_ids = set()
                from .models import AssessmentSection, QuestionBank
                from django.db.models import Q

                for idx, sec in enumerate(sections_data):
                    try:
                        sec_id = int(sec.get("section_id") or 0)
                        q_count = int(sec.get("question_count", 0))
                        marks_q = int(sec.get("marks_per_question", 1))
                    except (ValueError, TypeError):
                        errors["sections"] = f"Section at index {idx} contains invalid numeric values."
                        break

                    if not sec_id:
                        errors["sections"] = f"Section at index {idx} must specify a valid section_id."
                        break
                    if sec_id in seen_sec_ids:
                        errors["sections"] = f"Duplicate section (ID {sec_id}) cannot be added more than once."
                        break
                    seen_sec_ids.add(sec_id)

                    section_obj = AssessmentSection.objects.filter(id=sec_id).first()
                    if not section_obj:
                        errors["sections"] = f"Section ID {sec_id} does not exist."
                        break

                    if q_count < 1:
                        errors["sections"] = f"Question count for section '{section_obj.name}' must be at least 1."
                        break
                    if marks_q < 1:
                        errors["sections"] = f"Marks per question for section '{section_obj.name}' must be at least 1."
                        break

                    # Check question availability if assessment is or is becoming READY/OPEN
                    if target_status in [Assessment.Status.READY, Assessment.Status.OPEN]:
                        from .section_inheritance_service import get_section_question_count_for_assessment
                        avail = get_section_question_count_for_assessment(self.instance, section_obj) if self.instance else 0
                        if avail < q_count:
                            errors["sections"] = (
                                f"Insufficient questions for section '{section_obj.name}'. "
                                f"Required: {q_count}, Available active: {avail}."
                            )
                            break

                    calculated_total += q_count * marks_q

                if "sections" not in errors:
                    if "total_marks" not in data or data.get("total_marks") is None:
                        data["total_marks"] = calculated_total
                    elif total != calculated_total:
                        errors["total_marks"] = f"Total marks ({total}) must equal sum of section marks ({calculated_total})."
        else:
            # sections not passed in payload (e.g. PATCHing title, duration, status)
            if self.instance and self.instance.section_allocations.exists():
                allocs = self.instance.section_allocations.select_related("section").all()
                alloc_total = sum(a.question_count * a.marks_per_question for a in allocs)
                if "total_marks" in data and total != alloc_total:
                    errors["total_marks"] = f"Total marks ({total}) must equal sum of existing section allocations ({alloc_total})."
                elif "total_marks" not in data:
                    data["total_marks"] = alloc_total

                if target_status in [Assessment.Status.READY, Assessment.Status.OPEN]:
                    from .section_inheritance_service import get_section_question_count_for_assessment
                    for alloc in allocs:
                        sec = alloc.section
                        avail = get_section_question_count_for_assessment(self.instance, sec)
                        if avail < alloc.question_count:
                            errors["sections"] = (
                                f"Insufficient questions for section '{sec.name}'. "
                                f"Required: {alloc.question_count}, Available active: {avail}."
                            )
                            break
            else:
                aptitude = data.get("aptitude_count", getattr(self.instance, "aptitude_count", 25))
                coding = data.get("coding_count", getattr(self.instance, "coding_count", 25))
                if aptitude < 1 and coding < 1:
                    errors["aptitude_count"] = "Must have at least one question configured."
                if total != (aptitude + coding):
                    errors["total_marks"] = f"Total marks ({total}) must equal aptitude ({aptitude}) + coding ({coding})."

        if errors:
            raise serializers.ValidationError(errors)
        return data

    def create(self, validated_data):
        import uuid
        from django.core.files.base import ContentFile
        from .models import AssessmentPdfDocument, AssessmentAuditLog
        from .services import log_assessment_audit

        college_ids = validated_data.pop("eligible_college_ids", None)
        candidate_ids = validated_data.pop("eligible_candidate_ids", None)
        drive_ids = validated_data.pop("drive_ids", None)
        sections_data = self.initial_data.get("sections", None)
        validated_data.pop("sections", None)
        pdf_file = validated_data.pop("pdf_file", None)

        assessment = super().create(validated_data)
        if college_ids is not None:
            colleges = College.objects.filter(id__in=college_ids)
            assessment.eligible_colleges.set(colleges)
        if candidate_ids is not None:
            cands = Candidate.objects.filter(id__in=candidate_ids)
            assessment.eligible_candidates.set(cands)
        if drive_ids is not None:
            valid_drives = Drive.objects.filter(id__in=drive_ids)
            for d in valid_drives:
                DriveAssessment.objects.get_or_create(drive=d, assessment=assessment)
            DriveAssessment.objects.filter(assessment=assessment).exclude(drive__in=valid_drives).delete()
            if "is_standalone" not in validated_data:
                assessment.is_standalone = not valid_drives.exists()
                assessment.save(update_fields=["is_standalone"])
        if sections_data is not None and assessment.delivery_mode != Assessment.DeliveryMode.PDF_CODING:
            self._sync_sections(assessment, sections_data)

        if hasattr(self, "_validated_pdf_metadata"):
            meta = self._validated_pdf_metadata
            req = self.context.get("request")
            user = req.user if (req and hasattr(req, "user") and getattr(req.user, "is_authenticated", False)) else None
            from .storage_service import AssessmentPdfStorageService

            storage_meta = AssessmentPdfStorageService.save_pdf(
                assessment_id=assessment.id,
                raw_bytes=meta["raw_bytes"],
                original_filename=meta["original_filename"],
            )
            new_s3_key = storage_meta.get("s3_key")
            new_s3_bucket = storage_meta.get("s3_bucket")

            try:
                pdf_doc = AssessmentPdfDocument.objects.create(
                    assessment=assessment,
                    original_filename=meta["original_filename"],
                    file_size=meta["file_size"],
                    sha256=meta["sha256"],
                    content_type=meta["content_type"],
                    binary_data=None if new_s3_key else meta["raw_bytes"],
                    s3_key=new_s3_key,
                    s3_bucket=new_s3_bucket,
                    uploaded_by=user,
                )
                if not new_s3_key:
                    safe_fname = f"assessment_{assessment.id}_{uuid.uuid4().hex[:8]}.pdf"
                    pdf_doc.file.save(safe_fname, ContentFile(meta["raw_bytes"]), save=True)

                log_assessment_audit(
                    action=AssessmentAuditLog.Action.PDF_UPLOADED,
                    entity_type="ASSESSMENT",
                    entity_id=str(assessment.id),
                    user=user,
                    details={
                        "filename": meta["original_filename"],
                        "file_size": meta["file_size"],
                        "sha256": meta["sha256"],
                        "storage_type": storage_meta.get("storage_type"),
                    },
                )
            except Exception:
                if new_s3_key:
                    AssessmentPdfStorageService.delete_pdf_object(new_s3_key, new_s3_bucket)
                raise

        return assessment

    def update(self, instance, validated_data):
        import uuid
        from django.core.files.base import ContentFile
        from .models import AssessmentPdfDocument, AssessmentAuditLog
        from .services import log_assessment_audit

        college_ids = validated_data.pop("eligible_college_ids", None)
        candidate_ids = validated_data.pop("eligible_candidate_ids", None)
        drive_ids = validated_data.pop("drive_ids", None)
        sections_data = self.initial_data.get("sections", None)
        validated_data.pop("sections", None)
        pdf_file = validated_data.pop("pdf_file", None)

        assessment = super().update(instance, validated_data)
        if college_ids is not None:
            colleges = College.objects.filter(id__in=college_ids)
            assessment.eligible_colleges.set(colleges)
        if candidate_ids is not None:
            cands = Candidate.objects.filter(id__in=candidate_ids)
            assessment.eligible_candidates.set(cands)
        if drive_ids is not None:
            valid_drives = Drive.objects.filter(id__in=drive_ids)
            for d in valid_drives:
                DriveAssessment.objects.get_or_create(drive=d, assessment=assessment)
            DriveAssessment.objects.filter(assessment=assessment).exclude(drive__in=valid_drives).delete()
            if "is_standalone" not in validated_data:
                assessment.is_standalone = not valid_drives.exists()
                assessment.save(update_fields=["is_standalone"])
        if sections_data is not None and assessment.delivery_mode != Assessment.DeliveryMode.PDF_CODING:
            self._sync_sections(assessment, sections_data)

        if hasattr(self, "_validated_pdf_metadata"):
            meta = self._validated_pdf_metadata
            req = self.context.get("request")
            user = req.user if (req and hasattr(req, "user") and getattr(req.user, "is_authenticated", False)) else None
            from django.db import transaction
            from .storage_service import AssessmentPdfStorageService

            storage_meta = AssessmentPdfStorageService.save_pdf(
                assessment_id=assessment.id,
                raw_bytes=meta["raw_bytes"],
                original_filename=meta["original_filename"],
            )
            new_s3_key = storage_meta.get("s3_key")
            new_s3_bucket = storage_meta.get("s3_bucket")

            pdf_doc = getattr(assessment, "pdf_document", None)
            old_s3_key = pdf_doc.s3_key if pdf_doc else None
            old_s3_bucket = pdf_doc.s3_bucket if pdf_doc else None
            created = False

            try:
                if not pdf_doc:
                    pdf_doc = AssessmentPdfDocument.objects.create(
                        assessment=assessment,
                        original_filename=meta["original_filename"],
                        file_size=meta["file_size"],
                        sha256=meta["sha256"],
                        content_type=meta["content_type"],
                        binary_data=None if new_s3_key else meta["raw_bytes"],
                        s3_key=new_s3_key,
                        s3_bucket=new_s3_bucket,
                        uploaded_by=user,
                    )
                    created = True
                else:
                    pdf_doc.original_filename = meta["original_filename"]
                    pdf_doc.file_size = meta["file_size"]
                    pdf_doc.sha256 = meta["sha256"]
                    pdf_doc.content_type = meta["content_type"]
                    pdf_doc.s3_key = new_s3_key
                    pdf_doc.s3_bucket = new_s3_bucket
                    pdf_doc.binary_data = None if new_s3_key else meta["raw_bytes"]
                    pdf_doc.uploaded_by = user
                    pdf_doc.save()

                if not new_s3_key:
                    safe_fname = f"assessment_{assessment.id}_{uuid.uuid4().hex[:8]}.pdf"
                    pdf_doc.file.save(safe_fname, ContentFile(meta["raw_bytes"]), save=True)

                if old_s3_key and old_s3_key != new_s3_key:
                    transaction.on_commit(lambda: AssessmentPdfStorageService.delete_pdf_object(old_s3_key, old_s3_bucket))

                log_assessment_audit(
                    action=AssessmentAuditLog.Action.PDF_REPLACED if not created else AssessmentAuditLog.Action.PDF_UPLOADED,
                    entity_type="ASSESSMENT",
                    entity_id=str(assessment.id),
                    user=user,
                    details={
                        "filename": meta["original_filename"],
                        "file_size": meta["file_size"],
                        "sha256": meta["sha256"],
                        "storage_type": storage_meta.get("storage_type"),
                    },
                )
            except Exception:
                if new_s3_key:
                    AssessmentPdfStorageService.delete_pdf_object(new_s3_key, new_s3_bucket)
                raise

        return assessment

    def _sync_sections(self, assessment, sections_data):
        from .models import AssessmentSection, AssessmentSectionAllocation
        existing_allocations = {a.section_id: a for a in assessment.section_allocations.all()}
        seen_section_ids = set()

        apt_count = 0
        cod_count = 0

        for idx, sec in enumerate(sections_data):
            sec_id = sec.get("section_id")
            if not sec_id:
                continue
            section = AssessmentSection.objects.filter(id=sec_id).first()
            if not section:
                continue
            q_count = int(sec.get("question_count", 25))
            marks_q = int(sec.get("marks_per_question", 1))
            order_val = int(sec.get("order", idx + 1))

            seen_section_ids.add(section.id)

            if section.id in existing_allocations:
                alloc = existing_allocations[section.id]
                alloc.question_count = q_count
                alloc.marks_per_question = marks_q
                alloc.order = order_val
                alloc.save()
            else:
                AssessmentSectionAllocation.objects.create(
                    assessment=assessment,
                    section=section,
                    question_count=q_count,
                    marks_per_question=marks_q,
                    order=order_val,
                )

            if section.code == "APTITUDE":
                apt_count = q_count
            elif section.code == "CODING":
                cod_count = q_count

        # Remove associations only (without deleting the reusable section!)
        assessment.section_allocations.exclude(section_id__in=seen_section_ids).delete()

        # Update legacy aptitude_count and coding_count fields, and sync total_marks
        assessment.aptitude_count = apt_count
        assessment.coding_count = cod_count
        calc_total = sum(a.question_count * a.marks_per_question for a in assessment.section_allocations.all())
        if calc_total > 0:
            assessment.total_marks = calc_total
            assessment.save(update_fields=["aptitude_count", "coding_count", "total_marks"])
        else:
            assessment.save(update_fields=["aptitude_count", "coding_count"])



class AdminAssessmentDetailSerializer(AdminAssessmentListSerializer):
    audit_logs = serializers.SerializerMethodField()

    class Meta(AdminAssessmentListSerializer.Meta):
        fields = AdminAssessmentListSerializer.Meta.fields + ["audit_logs"]

    def get_audit_logs(self, obj):
        logs = AssessmentAuditLog.objects.filter(
            entity_type="ASSESSMENT", entity_id=str(obj.id)
        ).order_by("-timestamp")[:20]
        return AdminAssessmentAuditLogSerializer(logs, many=True).data


class AdminCollegeSectionSerializer(serializers.ModelSerializer):
    candidates_count = serializers.SerializerMethodField()

    class Meta:
        model = CollegeSection
        fields = [
            "id",
            "department_id",
            "name",
            "is_active",
            "candidates_count",
            "created_at",
            "updated_at",
        ]

    def get_candidates_count(self, obj):
        if hasattr(obj, "annotated_candidates_count"):
            return obj.annotated_candidates_count or 0
        return obj.candidates.filter(is_simulation=False).count()


class AdminCollegeSectionCreateUpdateSerializer(serializers.ModelSerializer):
    class Meta:
        model = CollegeSection
        fields = ["name", "is_active"]

    def validate_name(self, value):
        cleaned = " ".join((value or "").strip().split())
        if not cleaned:
            raise serializers.ValidationError("Section name cannot be blank.")
        return cleaned

    def validate(self, attrs):
        department = self.context.get("department") or (self.instance.department if self.instance else None)
        name = attrs.get("name", self.instance.name if self.instance else "")
        if department and name:
            norm = normalize_hierarchy_name(name)
            dup_qs = CollegeSection.objects.filter(department=department, normalized_name=norm)
            if self.instance:
                dup_qs = dup_qs.exclude(pk=self.instance.pk)
            if dup_qs.exists():
                raise serializers.ValidationError(
                    {"name": f"Section '{name}' already exists in department '{department.name}'."}
                )
        return attrs


class AdminDepartmentSerializer(serializers.ModelSerializer):
    sections = serializers.SerializerMethodField()
    sections_count = serializers.SerializerMethodField()
    candidates_count = serializers.SerializerMethodField()

    class Meta:
        model = Department
        fields = [
            "id",
            "college_id",
            "name",
            "code",
            "is_active",
            "sections_count",
            "candidates_count",
            "sections",
            "created_at",
            "updated_at",
        ]

    def get_sections(self, obj):
        secs = obj.sections.all().order_by("name")
        return AdminCollegeSectionSerializer(secs, many=True).data

    def get_sections_count(self, obj):
        if hasattr(obj, "annotated_sections_count"):
            return obj.annotated_sections_count or 0
        return obj.sections.count()

    def get_candidates_count(self, obj):
        if hasattr(obj, "annotated_candidates_count"):
            return obj.annotated_candidates_count or 0
        return obj.candidates.filter(is_simulation=False).count()


class AdminDepartmentCreateUpdateSerializer(serializers.ModelSerializer):
    code = serializers.CharField(required=False, allow_blank=True, default="")

    class Meta:
        model = Department
        fields = ["name", "code", "is_active"]

    def validate_name(self, value):
        cleaned = " ".join((value or "").strip().split())
        if len(cleaned) < 2:
            raise serializers.ValidationError("Department name must be at least 2 characters.")
        return cleaned

    def validate(self, attrs):
        college = self.context.get("college") or (self.instance.college if self.instance else None)
        name = attrs.get("name", self.instance.name if self.instance else "")
        if college and name:
            norm = normalize_hierarchy_name(name)
            dup_qs = Department.objects.filter(college=college, normalized_name=norm)
            if self.instance:
                dup_qs = dup_qs.exclude(pk=self.instance.pk)
            if dup_qs.exists():
                raise serializers.ValidationError(
                    {"name": f"Department '{name}' already exists under {college.name}."}
                )
        return attrs


class AdminCollegeDetailSerializer(AdminCollegeListSerializer):
    candidates = serializers.SerializerMethodField()
    assigned_assessments = serializers.SerializerMethodField()
    departments = serializers.SerializerMethodField()

    class Meta(AdminCollegeListSerializer.Meta):
        fields = AdminCollegeListSerializer.Meta.fields + ["departments", "candidates", "assigned_assessments"]

    def get_departments(self, obj):
        depts = obj.departments.prefetch_related("sections").order_by("name")
        return AdminDepartmentSerializer(depts, many=True).data

    def get_candidates(self, obj):
        cands = obj.candidates.select_related("college_ref", "department_ref", "section_ref").all().order_by("-created_at")[:50]
        return AdminCandidateSerializer(cands, many=True).data

    def get_assigned_assessments(self, obj):
        assessments = obj.assigned_assessments.all().order_by("-created_at")
        return [
            {
                "id": str(a.id),
                "code": a.code,
                "title": a.title,
                "status": a.status,
                "is_open": a.is_currently_open(),
                "duration_minutes": a.duration_minutes,
                "total_marks": a.total_marks,
            }
            for a in assessments
        ]


class AdminCandidateSerializer(serializers.ModelSerializer):
    attempts_count = serializers.SerializerMethodField()
    latest_state = serializers.SerializerMethodField()
    latest_score = serializers.SerializerMethodField()
    latest_max_marks = serializers.SerializerMethodField()
    college_code = serializers.SerializerMethodField()
    department_name = serializers.SerializerMethodField()
    section_name = serializers.SerializerMethodField()

    class Meta:
        model = Candidate
        fields = [
            "id",
            "full_name",
            "register_number",
            "college",
            "college_ref_id",
            "college_code",
            "email",
            "department",
            "department_ref_id",
            "department_name",
            "section_ref_id",
            "section_name",
            "year_of_study",
            "phone_number",
            "is_active",
            "created_at",
            "attempts_count",
            "latest_state",
            "latest_score",
            "latest_max_marks",
        ]

    def get_college_code(self, obj):
        return obj.college_ref.code if obj.college_ref else ""

    def get_department_name(self, obj):
        return obj.department_ref.name if getattr(obj, "department_ref", None) else (obj.department or "")

    def get_section_name(self, obj):
        return obj.section_ref.name if getattr(obj, "section_ref", None) else ""

    def get_attempts_count(self, obj):
        if hasattr(obj, "_prefetched_attempts"):
            return len(obj._prefetched_attempts)
        return obj.attempts.count()

    def get_latest_state(self, obj):
        if hasattr(obj, "_prefetched_attempts"):
            return obj._prefetched_attempts[0].state if obj._prefetched_attempts else None
        latest = obj.attempts.first()
        return latest.state if latest else None

    def get_latest_score(self, obj):
        if hasattr(obj, "_prefetched_attempts"):
            return obj._prefetched_attempts[0].total_score if obj._prefetched_attempts else None
        latest = obj.attempts.order_by("-created_at").first()
        return latest.total_score if latest else None

    def get_latest_max_marks(self, obj):
        if hasattr(obj, "_prefetched_attempts"):
            latest = obj._prefetched_attempts[0] if obj._prefetched_attempts else None
        else:
            latest = obj.attempts.select_related("assessment", "config").order_by("-created_at").first()
        if not latest:
            return None
        if latest.assessment_id and getattr(latest.assessment, "total_marks", None) is not None:
            return latest.assessment.total_marks
        if getattr(latest, "snapshot_total_marks", None) is not None:
            return latest.snapshot_total_marks
        if latest.config_id and getattr(latest.config, "total_marks", None) is not None:
            return latest.config.total_marks
        return None


class AdminCandidateAttemptItemSerializer(serializers.ModelSerializer):
    assessment_title = serializers.SerializerMethodField()
    assessment_code = serializers.SerializerMethodField()

    class Meta:
        model = AssessmentAttempt
        fields = [
            "id",
            "assessment_id",
            "assessment_title",
            "assessment_code",
            "state",
            "started_at",
            "submitted_at",
            "aptitude_score",
            "coding_score",
            "total_score",
            "percentage",
            "tab_switch_count",
            "fullscreen_exit_count",
            "is_flagged",
            "flag_reason",
            "recovery_count",
            "admin_recovery_granted",
            "last_recovery_at",
            "is_reassigned",
            "created_at",
        ]

    def get_assessment_title(self, obj):
        if obj.assessment:
            return obj.assessment.title
        return obj.config.title if obj.config else "CSL Assessment"

    def get_assessment_code(self, obj):
        if obj.assessment:
            return obj.assessment.code
        return "CSL-INITIAL-01"


class AdminCandidateDetailSerializer(serializers.ModelSerializer):
    attempts = AdminCandidateAttemptItemSerializer(many=True, read_only=True)
    college_code = serializers.SerializerMethodField()
    department_name = serializers.SerializerMethodField()
    section_name = serializers.SerializerMethodField()

    class Meta:
        model = Candidate
        fields = [
            "id",
            "full_name",
            "register_number",
            "college",
            "college_ref_id",
            "college_code",
            "email",
            "department",
            "department_ref_id",
            "department_name",
            "section_ref_id",
            "section_name",
            "year_of_study",
            "phone_number",
            "is_active",
            "is_email_verified",
            "created_at",
            "updated_at",
            "attempts",
        ]

    def get_college_code(self, obj):
        return obj.college_ref.code if obj.college_ref else ""

    def get_department_name(self, obj):
        return obj.department_ref.name if getattr(obj, "department_ref", None) else (obj.department or "")

    def get_section_name(self, obj):
        return obj.section_ref.name if getattr(obj, "section_ref", None) else ""


class AdminQuestionSerializer(serializers.ModelSerializer):
    assigned_assessments = serializers.SerializerMethodField()
    assessment_id = serializers.SerializerMethodField()
    assessment_title = serializers.SerializerMethodField()
    section_name = serializers.CharField(source="section.name", read_only=True)
    pool_memberships = serializers.SerializerMethodField()
    is_unassigned = serializers.SerializerMethodField()
    question_type = serializers.CharField(required=False, allow_blank=True)
    has_programming_details = serializers.SerializerMethodField()
    programming_details = serializers.SerializerMethodField()
    option_a = serializers.CharField(required=False, allow_blank=True, default="")
    option_b = serializers.CharField(required=False, allow_blank=True, default="")
    option_c = serializers.CharField(required=False, allow_blank=True, default="")
    option_d = serializers.CharField(required=False, allow_blank=True, default="")
    correct_option = serializers.CharField(required=False, allow_blank=True, default="A")

    class Meta:
        model = QuestionBank
        fields = [
            "id",
            "prompt",
            "section_id",
            "section_type",
            "section_name",
            "category",
            "difficulty",
            "marks",
            "assessment_type",
            "question_type",
            "has_programming_details",
            "programming_details",
            "option_a",
            "option_b",
            "option_c",
            "option_d",
            "correct_option",
            "explanation",
            "is_active",
            "is_archived",
            "is_global",
            "can_be_deleted",
            "created_at",
            "updated_at",
            "assigned_assessments",
            "assessment_id",
            "assessment_title",
            "pool_memberships",
            "is_unassigned",
        ]

    section_id = serializers.IntegerField(source="section.id", read_only=True)
    can_be_deleted = serializers.BooleanField(read_only=True)

    def _get_assessments(self, obj):
        if not hasattr(obj, "_cached_assigned_assessments"):
            obj._cached_assigned_assessments = list(obj.assigned_assessments.all())
        return obj._cached_assigned_assessments

    def get_assigned_assessments(self, obj):
        return [{"id": str(a.id), "code": a.code, "title": a.title} for a in self._get_assessments(obj)]

    def get_assessment_id(self, obj):
        assessments = self._get_assessments(obj)
        return str(assessments[0].id) if assessments else None

    def get_assessment_title(self, obj):
        assessments = self._get_assessments(obj)
        return assessments[0].title if assessments else ""

    def get_pool_memberships(self, obj):
        if not hasattr(obj, "_cached_pool_memberships"):
            items = [item for item in obj.pool_items.all() if item.pool and item.pool.is_active]
            obj._cached_pool_memberships = [
                {"id": str(item.pool.id), "name": item.pool.name, "code": item.pool.code}
                for item in items
            ]
        return obj._cached_pool_memberships

    def get_is_unassigned(self, obj):
        return len(self.get_pool_memberships(obj)) == 0

    def get_has_programming_details(self, obj):
        try:
            return hasattr(obj, "programming_details") and obj.programming_details is not None
        except Exception:
            return False

    def get_programming_details(self, obj):
        if not self.get_has_programming_details(obj):
            return None
        prog = obj.programming_details
        test_cases = [
            {
                "id": str(tc.id),
                "is_public": tc.is_public,
                "visibility_scope": getattr(tc, "visibility_scope", "SAMPLE" if tc.is_public else "HIDDEN"),
                "comparison_mode": getattr(tc, "comparison_mode", "INHERIT") or "INHERIT",
                "input_text": tc.input_text,
                "expected_output": tc.expected_output,
                "marks_weightage": tc.marks_weightage,
                "explanation": tc.explanation,
                "order": tc.order,
            }
            for tc in prog.test_cases.all().order_by("order", "created_at")
            if getattr(tc, "is_active", True)
        ]
        return {
            "id": str(prog.id),
            "question_id": obj.id,
            "problem_statement": prog.problem_statement or obj.prompt,
            "constraints": prog.constraints,
            "input_format": prog.input_format,
            "output_format": prog.output_format,
            "comparison_mode": getattr(prog, "comparison_mode", "TRIMMED") or "TRIMMED",
            "allowed_languages": prog.allowed_languages or ["python"],
            "boilerplate_code": prog.boilerplate_code or {},
            "time_limit_seconds": prog.time_limit_seconds,
            "memory_limit_mb": prog.memory_limit_mb,
            "test_cases": test_cases,
        }

    def _resolve_canonical_question_type(self, obj):
        return get_question_canonical_type(obj)

    def to_representation(self, instance):
        data = super().to_representation(instance)
        data["question_type"] = self._resolve_canonical_question_type(instance)
        return data

    def validate_prompt(self, value):
        if not value or not value.strip():
            raise serializers.ValidationError("Question prompt cannot be empty.")
        return value.strip()

    category = serializers.CharField(required=False, allow_blank=True, default="")

    def validate_category(self, value):
        return value.strip() if value else ""

    def validate_correct_option(self, value):
        val = (value or "A").strip().upper()
        if val not in ["A", "B", "C", "D"]:
            raise serializers.ValidationError("Correct option must be A, B, C, or D.")
        return val

    def validate(self, attrs):
        explicit_qtype = attrs.get("question_type")
        existing_type = self._resolve_canonical_question_type(self.instance) if self.instance else None
        if self.instance and explicit_qtype:
            req_upper = str(explicit_qtype).strip().upper()
            if req_upper in POOL_QUESTION_TYPES and req_upper != existing_type:
                raise serializers.ValidationError({
                    "question_type": [
                        f"Cannot change an existing {existing_type} question to {req_upper}."
                    ]
                })

        raw_qtype = (
            explicit_qtype
            or attrs.get("assessment_type")
            or existing_type
            or ""
        )
        sec_type = attrs.get("section_type", getattr(self.instance, "section_type", ""))
        is_coding = str(raw_qtype).strip().upper() == "CODING" or str(sec_type).strip().upper() == "CODING"

        if self.instance and is_coding != (existing_type == "CODING"):
            raise serializers.ValidationError({
                "section_type": [
                    f"Cannot change an existing {existing_type} question into a {'CODING' if is_coding else 'MCQ'} question."
                ]
            })

        if is_coding:
            attrs["assessment_type"] = "CODING"
            for opt in ("option_a", "option_b", "option_c", "option_d"):
                if not attrs.get(opt) and (not self.instance or not getattr(self.instance, opt, None)):
                    attrs[opt] = "N/A (Coding Question)"
            if not attrs.get("correct_option"):
                attrs["correct_option"] = "A"
            if not attrs.get("section_type") and not self.instance:
                attrs["section_type"] = "CODING"
        else:
            if raw_qtype:
                qtype_upper = str(raw_qtype).strip().upper()
                if qtype_upper == "MCQ" and attrs.get("assessment_type", "").upper() == "CODING":
                    attrs["assessment_type"] = "INITIAL_DIAGNOSTIC"
            if not self.partial or any(k in attrs for k in ("option_a", "option_b", "option_c", "option_d")):
                for opt in ("option_a", "option_b", "option_c", "option_d"):
                    val = attrs.get(opt, getattr(self.instance, opt, "") if self.instance else "")
                    if not val or not str(val).strip():
                        raise serializers.ValidationError({opt: "All four MCQ options (A, B, C, D) are required."})
        attrs.pop("question_type", None)
        return attrs

    def create(self, validated_data):
        sec_type = validated_data.get("section_type", "")
        if sec_type and "section" not in validated_data:
            sec = AssessmentSection.objects.filter(code__iexact=sec_type).first()
            if not sec:
                sec = AssessmentSection.objects.filter(name__iexact=sec_type).first()
            if sec:
                validated_data["section"] = sec
                validated_data["section_type"] = sec.code
        return super().create(validated_data)

    def update(self, instance, validated_data):
        sec_type = validated_data.get("section_type", instance.section_type)
        if sec_type:
            sec = AssessmentSection.objects.filter(code__iexact=sec_type).first()
            if not sec:
                sec = AssessmentSection.objects.filter(name__iexact=sec_type).first()
            if sec:
                validated_data["section"] = sec
                validated_data["section_type"] = sec.code
        return super().update(instance, validated_data)


class AdminAssessmentConfigSerializer(serializers.ModelSerializer):
    class Meta:
        model = AssessmentConfig
        fields = [
            "id",
            "title",
            "description",
            "max_attempts",
            "max_tab_switches_warning",
            "auto_submit_on_tab_limit",
            "proctoring_auto_submit_enabled",
            "max_camera_violations",
            "max_face_absence_seconds",
            "multiple_face_threshold",
            "max_devtools_incidents",
            "screen_share_policy",
            "export_header_bg_color",
            "export_header_text_color",
            "export_alt_row_color",
            "enable_alt_row_styling",
            "enable_advanced_animations",
            "export_score_thresholds",
            "is_active",
            "created_at",
            "updated_at",
        ]

    def validate(self, data):
        max_attempts = data.get("max_attempts", getattr(self.instance, "max_attempts", 1))
        max_tab_switches = data.get("max_tab_switches_warning", getattr(self.instance, "max_tab_switches_warning", 2))

        errors = {}
        if max_attempts < 1:
            errors["max_attempts"] = "Max attempts must be at least 1."
        if max_tab_switches < 1:
            errors["max_tab_switches_warning"] = "Permitted tab-switch warnings must be at least 1."

        for color_field in ("export_header_bg_color", "export_header_text_color", "export_alt_row_color"):
            if color_field in data:
                try:
                    data[color_field] = normalize_hex_color(data[color_field])
                except Exception as exc:
                    errors[color_field] = str(exc)

        if "export_score_thresholds" in data:
            raw_bands = data["export_score_thresholds"]
            if not isinstance(raw_bands, list) or len(raw_bands) == 0:
                data["export_score_thresholds"] = default_export_score_thresholds()
            else:
                cleaned_bands = []
                for idx, band in enumerate(raw_bands):
                    if not isinstance(band, dict):
                        errors["export_score_thresholds"] = f"Score band #{idx + 1} must be an object."
                        break
                    try:
                        b_min = float(band.get("min", 0))
                        b_max = float(band.get("max", 100))
                        b_color = normalize_hex_color(band.get("color", "#FFFFFF"))
                        b_label = str(band.get("label", "")).strip() or f"Band {idx + 1}"
                        if b_min < 0 or b_max > 100 or b_min > b_max:
                            errors["export_score_thresholds"] = f"Band '{b_label}' min/max must be within 0..100 with min <= max."
                            break
                        cleaned_bands.append({"min": b_min, "max": b_max, "color": b_color, "label": b_label})
                    except Exception as exc:
                        errors["export_score_thresholds"] = f"Invalid score band #{idx + 1}: {exc}"
                        break
                if not errors:
                    data["export_score_thresholds"] = cleaned_bands

        if errors:
            raise serializers.ValidationError(errors)
        return data


class AdminLiveAttemptSerializer(serializers.ModelSerializer):
    candidate_id = serializers.UUIDField(source="candidate.id", read_only=True)
    candidate_name = serializers.CharField(source="candidate.full_name", read_only=True)
    register_number = serializers.CharField(source="candidate.register_number", read_only=True)
    college = serializers.CharField(source="candidate.college", read_only=True)
    college_id = serializers.IntegerField(source="candidate.college_ref_id", read_only=True)
    assessment_title = serializers.SerializerMethodField()
    assessment_code = serializers.SerializerMethodField()
    remaining_seconds = serializers.SerializerMethodField()
    answered_count = serializers.SerializerMethodField()
    total_questions = serializers.SerializerMethodField()
    integrity_events_count = serializers.SerializerMethodField()

    class Meta:
        model = AssessmentAttempt
        fields = [
            "id",
            "candidate_id",
            "candidate_name",
            "register_number",
            "college",
            "college_id",
            "assessment_id",
            "assessment_title",
            "assessment_code",
            "state",
            "started_at",
            "deadline",
            "remaining_seconds",
            "answered_count",
            "total_questions",
            "tab_switch_count",
            "fullscreen_exit_count",
            "integrity_events_count",
            "is_flagged",
            "flag_reason",
            "total_score",
            "delivery_mode",
            "is_manual_evaluation_pending",
            "coding_eval_status",
            "coding_submissions_count",
            "auto_evaluated_count",
            "manual_pending_count",
            "failed_eval_count",
            "is_connected",
            "is_stale_heartbeat",
            "last_heartbeat",
        ]

    is_connected = serializers.BooleanField(read_only=True)
    is_stale_heartbeat = serializers.BooleanField(read_only=True)

    delivery_mode = serializers.SerializerMethodField()
    is_manual_evaluation_pending = serializers.SerializerMethodField()
    coding_eval_status = serializers.SerializerMethodField()
    coding_submissions_count = serializers.SerializerMethodField()
    auto_evaluated_count = serializers.SerializerMethodField()
    manual_pending_count = serializers.SerializerMethodField()
    failed_eval_count = serializers.SerializerMethodField()

    def _eval_summary(self, obj):
        cache_attr = "_cached_coding_eval_summary"
        summary = getattr(obj, cache_attr, None)
        if summary is None:
            from .services import get_attempt_coding_evaluation_summary
            summary = get_attempt_coding_evaluation_summary(obj)
            setattr(obj, cache_attr, summary)
        return summary

    def get_delivery_mode(self, obj):
        return obj.assessment.delivery_mode if obj.assessment else "MCQ"

    def get_is_manual_evaluation_pending(self, obj):
        return self._eval_summary(obj)["is_manual_evaluation_pending"]

    def get_coding_eval_status(self, obj):
        return self._eval_summary(obj)["coding_eval_status"]

    def get_coding_submissions_count(self, obj):
        return self._eval_summary(obj)["coding_submissions_count"]

    def get_auto_evaluated_count(self, obj):
        return self._eval_summary(obj)["auto_evaluated_count"]

    def get_manual_pending_count(self, obj):
        return self._eval_summary(obj)["manual_pending_count"]

    def get_failed_eval_count(self, obj):
        return self._eval_summary(obj)["failed_eval_count"]

    def get_assessment_title(self, obj):
        if obj.assessment:
            return obj.assessment.title
        return obj.config.title if obj.config else "CSL Assessment"

    def get_assessment_code(self, obj):
        if obj.assessment:
            return obj.assessment.code
        return "CSL-INITIAL-01"

    def get_remaining_seconds(self, obj):
        if not obj.deadline:
            return 0
        rem = (obj.deadline - timezone.now()).total_seconds()
        return max(0, int(rem))

    def get_answered_count(self, obj):
        if hasattr(obj, "annotated_answered_count"):
            return obj.annotated_answered_count
        prefetched = getattr(obj, "_prefetched_objects_cache", {})
        if "question_snapshots" in prefetched:
            return sum(
                1
                for s in obj.question_snapshots.all()
                if (s.selected_option or "") != "" or (bool(s.programming_data) and s.answered_at is not None)
            )
        from django.db.models import Q
        return obj.question_snapshots.filter(
            ~Q(selected_option="") | (Q(programming_data__isnull=False) & Q(answered_at__isnull=False))
        ).count()
    def get_code_submissions(self, obj):
        submissions = obj.code_submissions.select_related("programming_question__question").prefetch_related("test_results__test_case").all()
        return [
            {
                "id": str(sub.id),
                "question_id": sub.programming_question.question.id if sub.programming_question and sub.programming_question.question else None,
                "question_title": sub.programming_question.question.prompt if sub.programming_question and sub.programming_question.question else "",
                "language": sub.language,
                "source_code": sub.source_code,
                "verdict": sub.verdict,
                "score_awarded": sub.score_awarded,
                "total_test_cases": sub.total_test_cases,
                "passed_test_cases": sub.passed_test_cases,
                "execution_time_ms": sub.execution_time_ms,
                "memory_used_kb": sub.memory_used_kb,
                "compile_output": sub.compile_output,
                "created_at": sub.created_at.isoformat() if sub.created_at else None,
                "test_results": [
                    {
                        "id": str(tr.id),
                        "test_case_id": str(tr.test_case.id) if tr.test_case else None,
                        "is_public": tr.test_case.is_public if tr.test_case else False,
                        "status": tr.status,
                        "passed": tr.passed,
                        "input_text": tr.test_case.input_text if tr.test_case else "",
                        "expected_output": tr.test_case.expected_output if tr.test_case else "",
                        "actual_output": tr.actual_output,
                        "error_message": tr.error_message,
                        "execution_time_ms": tr.execution_time_ms,
                    }
                    for tr in sub.test_results.all()
                ]
            }
            for sub in submissions
        ]


    def get_total_questions(self, obj):
        if hasattr(obj, "annotated_total_questions"):
            if obj.annotated_total_questions:
                return obj.annotated_total_questions
        elif hasattr(obj, "_prefetched_objects_cache") and "question_snapshots" in obj._prefetched_objects_cache:
            count = len(obj.question_snapshots.all())
            if count:
                return count
        elif obj.pk:
            count = obj.question_snapshots.count()
            if count:
                return count
        if obj.assessment:
            allocs = obj.assessment.section_allocations.all()
            if allocs:
                return sum(a.question_count for a in allocs)
            return (obj.assessment.aptitude_count or 0) + (obj.assessment.coding_count or 0)
        return 50

    def get_integrity_events_count(self, obj):
        if hasattr(obj, "annotated_integrity_events_count"):
            return obj.annotated_integrity_events_count
        prefetched = getattr(obj, "_prefetched_objects_cache", {})
        if "integrity_events" in prefetched:
            return len(obj.integrity_events.all())
        return obj.integrity_events.count()


class AdminQuestionSnapshotReviewSerializer(serializers.ModelSerializer):
    question_id = serializers.IntegerField(read_only=True)
    question_type = serializers.SerializerMethodField()
    category = serializers.CharField(source="question.category", read_only=True)
    explanation = serializers.CharField(source="question.explanation", read_only=True)
    correct_option_key = serializers.SerializerMethodField()
    max_marks = serializers.SerializerMethodField()
    marks_awarded = serializers.SerializerMethodField()
    programming_data = serializers.SerializerMethodField()
    coding_evaluation = serializers.SerializerMethodField()

    class Meta:
        model = AttemptQuestionSnapshot
        fields = [
            "id",
            "question_id",
            "question_order",
            "question_type",
            "section_type",
            "category",
            "prompt",
            "option_a_text",
            "option_b_text",
            "option_c_text",
            "option_d_text",
            "correct_option_key",
            "selected_option",
            "is_correct",
            "explanation",
            "max_marks",
            "marks_awarded",
            "programming_data",
            "coding_evaluation",
            "answered_at",
        ]

    def _is_coding_snapshot(self, obj):
        if obj.programming_data:
            return True
        if obj.question_id and getattr(obj, "question", None) is not None:
            from .question_type_utils import get_question_canonical_type
            return get_question_canonical_type(obj.question) == "CODING"
        return (obj.section_type or "").strip().upper() == "CODING"

    def _get_section_marks_map(self, obj):
        attempt = obj.attempt
        cache_attr = "_cached_review_marks_map"
        marks_map = getattr(attempt, cache_attr, None)
        if marks_map is None:
            marks_map = {}
            if attempt.assessment_id:
                for alloc in attempt.assessment.section_allocations.select_related("section").all():
                    marks_map[alloc.section.code.upper()] = float(alloc.marks_per_question or 1)
                    marks_map[alloc.section.name.upper()] = float(alloc.marks_per_question or 1)
            setattr(attempt, cache_attr, marks_map)
        return marks_map

    def _get_coding_submission_for_snapshot(self, obj):
        if not obj.question_id:
            return None
        attempt = obj.attempt
        cache_attr = "_cached_review_coding_by_qid"
        by_qid = getattr(attempt, cache_attr, None)
        if by_qid is None:
            from .services import get_authoritative_code_submissions
            auth_subs = get_authoritative_code_submissions(attempt)
            by_qid = {
                sub.programming_question.question_id: sub
                for sub in auth_subs.values()
                if sub.programming_question and sub.programming_question.question_id
            }
            setattr(attempt, cache_attr, by_qid)
        return by_qid.get(obj.question_id)

    def get_question_type(self, obj):
        return "CODING" if self._is_coding_snapshot(obj) else "MCQ"

    def get_correct_option_key(self, obj):
        if self._is_coding_snapshot(obj):
            return None
        if obj.attempt.state in [
            AssessmentAttempt.State.SUBMITTED,
            AssessmentAttempt.State.TIMED_OUT,
            AssessmentAttempt.State.FLAGGED_FOR_REVIEW,
            AssessmentAttempt.State.COMPLETED_PENDING_MANUAL_EVALUATION,
        ]:
            return obj.correct_option_key
        return None

    def get_max_marks(self, obj):
        sec_key = (obj.section_type or "").strip().upper()
        marks_map = self._get_section_marks_map(obj)
        if sec_key in marks_map:
            return marks_map[sec_key]
        if obj.programming_data and obj.programming_data.get("marks"):
            return float(obj.programming_data["marks"])
        if obj.question_id and getattr(obj, "question", None) is not None and obj.question.marks:
            return float(obj.question.marks)
        return 1

    def get_marks_awarded(self, obj):
        if self._is_coding_snapshot(obj):
            sub = self._get_coding_submission_for_snapshot(obj)
            if not sub:
                return 0
            if sub.review_status in (
                CodeSubmission.ReviewStatus.AUTO_BROWSER_EVALUATED,
                CodeSubmission.ReviewStatus.MANUALLY_ACCEPTED,
                CodeSubmission.ReviewStatus.MANUALLY_REJECTED,
                CodeSubmission.ReviewStatus.MANUALLY_SCORED,
            ):
                return float(sub.score_awarded or 0.0)
            return 0
        return self.get_max_marks(obj) if obj.is_correct is True else 0

    def get_programming_data(self, obj):
        if not self._is_coding_snapshot(obj):
            return None
        raw = obj.programming_data or {}
        return {
            "allowed_languages": raw.get("allowed_languages") or ["python", "java"],
            "comparison_mode": raw.get("comparison_mode") or "TRIMMED",
            "time_limit_seconds": raw.get("time_limit_seconds") or 2.0,
            "total_sample_cases": len(raw.get("sample_test_cases") or []),
            "total_test_cases": raw.get("total_test_cases") or None,
        }

    def get_coding_evaluation(self, obj):
        if not self._is_coding_snapshot(obj):
            return None
        sub = self._get_coding_submission_for_snapshot(obj)
        if not sub:
            return {
                "has_submission": False,
                "evaluation_state": "NOT_SUBMITTED",
                "score_awarded": 0,
                "max_marks": self.get_max_marks(obj),
            }
        st = sub.review_status
        if st == CodeSubmission.ReviewStatus.EVALUATION_FAILED:
            eval_state = "EVALUATION_FAILED"
        elif st == CodeSubmission.ReviewStatus.EVALUATION_IN_PROGRESS:
            eval_state = "IN_PROGRESS"
        elif st == CodeSubmission.ReviewStatus.AUTO_BROWSER_EVALUATED:
            eval_state = "AUTO_EVALUATED"
        elif st in (
            CodeSubmission.ReviewStatus.MANUALLY_ACCEPTED,
            CodeSubmission.ReviewStatus.MANUALLY_REJECTED,
            CodeSubmission.ReviewStatus.MANUALLY_SCORED,
        ):
            eval_state = "FINALIZED"
        else:
            eval_state = "MANUAL_REVIEW_REQUIRED"

        return {
            "has_submission": True,
            "submission_id": str(sub.id),
            "submission_sequence": getattr(sub, "submission_sequence", 1),
            "language": sub.language,
            "source_code": sub.source_code,
            "verdict": sub.verdict,
            "review_status": sub.review_status,
            "evaluation_state": eval_state,
            "score_awarded": float(sub.score_awarded or 0.0),
            "max_marks": float(sub.max_marks or self.get_max_marks(obj)),
            "total_test_cases": sub.total_test_cases,
            "passed_test_cases": sub.passed_test_cases,
            "execution_time_ms": sub.execution_time_ms,
            "compile_output": sub.compile_output,
            "review_notes": sub.review_notes,
            "created_at": sub.created_at.isoformat() if sub.created_at else None,
        }


class AdminIntegrityEventSerializer(serializers.ModelSerializer):
    candidate_name = serializers.CharField(source="attempt.candidate.full_name", read_only=True)
    register_number = serializers.CharField(source="attempt.candidate.register_number", read_only=True)
    college = serializers.CharField(source="attempt.candidate.college", read_only=True)
    assessment_id = serializers.UUIDField(source="attempt.assessment_id", read_only=True)
    timestamp = serializers.DateTimeField(source="server_timestamp", read_only=True)
    created_at = serializers.DateTimeField(source="server_timestamp", read_only=True)
    reviewed_by_name = serializers.SerializerMethodField()

    class Meta:
        model = IntegrityEvent
        fields = [
            "id",
            "event_id",
            "attempt_id",
            "assessment_id",
            "candidate_name",
            "register_number",
            "college",
            "event_type",
            "metadata",
            "server_timestamp",
            "client_timestamp",
            "timestamp",
            "created_at",
            "is_reviewed",
            "review_notes",
            "reviewed_by_name",
            "reviewed_at",
        ]

    def get_reviewed_by_name(self, obj):
        if obj.reviewed_by:
            return obj.reviewed_by.first_name or obj.reviewed_by.username or obj.reviewed_by.email
        return ""


class AdminQuestionBulkUpdateSerializer(serializers.Serializer):
    ids = serializers.ListField(
        child=serializers.IntegerField(),
        allow_empty=False,
        help_text="List of question IDs to update",
    )
    section_type = serializers.CharField(
        max_length=50,
        required=False,
    )
    category = serializers.CharField(
        max_length=100,
        required=False,
        allow_blank=True,
        default="",
    )
    difficulty = serializers.ChoiceField(
        choices=QuestionBank.Difficulty.choices,
        required=False,
    )
    is_active = serializers.BooleanField(
        required=False,
    )

    def validate(self, data):
        update_fields = [k for k in ["section_type", "difficulty", "is_active", "category"] if k in data]
        if not update_fields:
            raise serializers.ValidationError(
                "At least one update field (section_type, difficulty, is_active, or category) must be specified."
            )
        return data


class AdminAttemptReviewSerializer(serializers.ModelSerializer):
    candidate = AdminCandidateSerializer(read_only=True)
    questions = AdminQuestionSnapshotReviewSerializer(source="question_snapshots", many=True, read_only=True)
    integrity_events = AdminIntegrityEventSerializer(many=True, read_only=True)
    assessment_title = serializers.SerializerMethodField()
    assessment_code = serializers.SerializerMethodField()
    total_questions = serializers.SerializerMethodField()
    answered_count = serializers.SerializerMethodField()
    code_submissions = serializers.SerializerMethodField()

    class Meta:
        model = AssessmentAttempt
        fields = [
            "id",
            "candidate",
            "assessment_id",
            "assessment_title",
            "assessment_code",
            "state",
            "started_at",
            "deadline",
            "submitted_at",
            "aptitude_score",
            "coding_score",
            "total_score",
            "percentage",
            "section_scores",
            "tab_switch_count",
            "fullscreen_exit_count",
            "is_flagged",
            "flag_reason",
            "total_questions",
            "answered_count",
            "questions",
            "integrity_events",
            "delivery_mode",
            "is_manual_evaluation_pending",
            "coding_eval_status",
            "pdf_filename",
            "code_submissions",
        ]

    delivery_mode = serializers.SerializerMethodField()
    is_manual_evaluation_pending = serializers.SerializerMethodField()
    coding_eval_status = serializers.SerializerMethodField()
    pdf_filename = serializers.SerializerMethodField()

    def _eval_summary(self, obj):
        cache_attr = "_cached_coding_eval_summary"
        summary = getattr(obj, cache_attr, None)
        if summary is None:
            from .services import get_attempt_coding_evaluation_summary
            summary = get_attempt_coding_evaluation_summary(obj)
            setattr(obj, cache_attr, summary)
        return summary

    def get_delivery_mode(self, obj):
        return obj.assessment.delivery_mode if obj.assessment else "MCQ"

    def get_is_manual_evaluation_pending(self, obj):
        return self._eval_summary(obj)["is_manual_evaluation_pending"]

    def get_coding_eval_status(self, obj):
        return self._eval_summary(obj)["coding_eval_status"]

    def get_pdf_filename(self, obj):
        if obj.assessment and hasattr(obj.assessment, "pdf_document") and obj.assessment.pdf_document:
            return obj.assessment.pdf_document.original_filename
        return None

    def get_assessment_title(self, obj):
        if obj.assessment:
            return obj.assessment.title
        return obj.config.title if obj.config else "CSL Assessment"

    def get_assessment_code(self, obj):
        if obj.assessment:
            return obj.assessment.code
        return "CSL-INITIAL-01"

    def get_total_questions(self, obj):
        if hasattr(obj, "_prefetched_objects_cache") and "question_snapshots" in obj._prefetched_objects_cache:
            count = len(obj.question_snapshots.all())
            if count:
                return count
        elif obj.pk:
            count = obj.question_snapshots.count()
            if count:
                return count
        if obj.assessment:
            allocs = obj.assessment.section_allocations.all()
            if allocs.exists():
                return sum(a.question_count for a in allocs)
            return (obj.assessment.aptitude_count or 0) + (obj.assessment.coding_count or 0)
        return 0

    def get_answered_count(self, obj):
        if hasattr(obj, "annotated_answered_count"):
            return obj.annotated_answered_count
        prefetched = getattr(obj, "_prefetched_objects_cache", {})
        if "question_snapshots" in prefetched:
            return sum(
                1
                for s in obj.question_snapshots.all()
                if (s.selected_option or "") != "" or (bool(s.programming_data) and s.answered_at is not None)
            )
        from django.db.models import Q
        return obj.question_snapshots.filter(
            ~Q(selected_option="") | (Q(programming_data__isnull=False) & Q(answered_at__isnull=False))
        ).count()
    def get_code_submissions(self, obj):
        submissions = obj.code_submissions.select_related(
            "programming_question__question", "reviewed_by"
        ).prefetch_related("test_results__test_case").all()
        return [
            {
                "id": str(sub.id),
                "question_id": sub.programming_question.question.id if sub.programming_question and sub.programming_question.question else None,
                "question_title": sub.programming_question.question.prompt if sub.programming_question and sub.programming_question.question else "",
                "language": sub.language,
                "source_code": sub.source_code,
                "submission_sequence": getattr(sub, "submission_sequence", 1),
                "engine_version": getattr(sub, "engine_version", ""),
                "verdict": sub.verdict,
                "review_status": sub.review_status,
                "score_awarded": sub.score_awarded,
                "max_marks": sub.max_marks,
                "evaluation_summary": getattr(sub, "evaluation_summary", None) or {},
                "reviewed_by": (
                    (sub.reviewed_by.get_full_name() or sub.reviewed_by.email or sub.reviewed_by.username)
                    if sub.reviewed_by
                    else None
                ),
                "reviewed_at": sub.reviewed_at.isoformat() if sub.reviewed_at else None,
                "review_notes": sub.review_notes,
                "browser_execution_metadata": sub.browser_execution_metadata or {},
                "total_test_cases": sub.total_test_cases,
                "passed_test_cases": sub.passed_test_cases,
                "execution_time_ms": sub.execution_time_ms,
                "memory_used_kb": sub.memory_used_kb,
                "compile_output": sub.compile_output,
                "created_at": sub.created_at.isoformat() if sub.created_at else None,
                "test_results": [
                    {
                        "id": str(tr.id),
                        "test_case_id": str(tr.test_case.id) if tr.test_case else None,
                        "is_public": tr.test_case.is_public if tr.test_case else False,
                        "status": tr.status,
                        "passed": tr.passed,
                        "input_text": tr.test_case.input_text if tr.test_case else "",
                        "expected_output": tr.test_case.expected_output if tr.test_case else "",
                        "actual_output": tr.actual_output,
                        "error_message": tr.error_message,
                        "execution_time_ms": tr.execution_time_ms,
                    }
                    for tr in sub.test_results.all()
                ]
            }
            for sub in submissions
        ]



class AdminResultSerializer(serializers.ModelSerializer):
    candidate_id = serializers.UUIDField(source="candidate.id", read_only=True)
    candidate_name = serializers.CharField(source="candidate.full_name", read_only=True)
    register_number = serializers.CharField(source="candidate.register_number", read_only=True)
    college = serializers.CharField(source="candidate.college", read_only=True)
    college_id = serializers.IntegerField(source="candidate.college_ref_id", read_only=True)
    department = serializers.CharField(source="candidate.department", read_only=True)
    year_of_study = serializers.CharField(source="candidate.year_of_study", read_only=True)
    assessment_title = serializers.SerializerMethodField()
    assessment_code = serializers.SerializerMethodField()

    class Meta:
        model = AssessmentAttempt
        fields = [
            "id",
            "candidate_id",
            "candidate_name",
            "register_number",
            "college",
            "college_id",
            "assessment_id",
            "assessment_title",
            "assessment_code",
            "department",
            "year_of_study",
            "state",
            "aptitude_score",
            "coding_score",
            "total_score",
            "percentage",
            "section_scores",
            "started_at",
            "submitted_at",
            "tab_switch_count",
            "fullscreen_exit_count",
            "is_flagged",
            "flag_reason",
            "assessment_total_marks",
            "assessment_aptitude_count",
            "assessment_coding_count",
            "delivery_mode",
            "is_manual_evaluation_pending",
            "coding_eval_status",
        ]

    delivery_mode = serializers.SerializerMethodField()
    is_manual_evaluation_pending = serializers.SerializerMethodField()
    coding_eval_status = serializers.SerializerMethodField()

    def _eval_summary(self, obj):
        cache_attr = "_cached_coding_eval_summary"
        summary = getattr(obj, cache_attr, None)
        if summary is None:
            from .services import get_attempt_coding_evaluation_summary
            summary = get_attempt_coding_evaluation_summary(obj)
            setattr(obj, cache_attr, summary)
        return summary

    def get_delivery_mode(self, obj):
        return obj.assessment.delivery_mode if obj.assessment else "MCQ"

    def get_is_manual_evaluation_pending(self, obj):
        return self._eval_summary(obj)["is_manual_evaluation_pending"]

    def get_coding_eval_status(self, obj):
        return self._eval_summary(obj)["coding_eval_status"]

    assessment_total_marks = serializers.SerializerMethodField()
    assessment_aptitude_count = serializers.SerializerMethodField()
    assessment_coding_count = serializers.SerializerMethodField()

    def get_assessment_title(self, obj):
        if obj.assessment:
            return obj.assessment.title
        return obj.config.title if obj.config else "CSL Assessment"

    def get_assessment_code(self, obj):
        if obj.assessment:
            return obj.assessment.code
        return "CSL-INITIAL-01"

    def get_assessment_total_marks(self, obj):
        if obj.assessment:
            return obj.assessment.total_marks
        return obj.config.total_marks if obj.config else 50

    def get_assessment_aptitude_count(self, obj):
        if obj.assessment:
            return obj.assessment.aptitude_count
        return obj.config.aptitude_count if obj.config else 25

    def get_assessment_coding_count(self, obj):
        if obj.assessment:
            return obj.assessment.coding_count
        return obj.config.coding_count if obj.config else 25


class AdminQuestionPoolSerializer(serializers.ModelSerializer):
    questions_count = serializers.SerializerMethodField()
    assessments_count = serializers.SerializerMethodField()
    mcq_count = serializers.SerializerMethodField()
    coding_count = serializers.SerializerMethodField()
    is_mixed = serializers.SerializerMethodField()
    pool_health = serializers.SerializerMethodField()
    section_breakdown = serializers.SerializerMethodField()

    class Meta:
        model = QuestionPool
        fields = [
            "id",
            "name",
            "code",
            "question_type",
            "description",
            "category",
            "is_active",
            "questions_count",
            "assessments_count",
            "mcq_count",
            "coding_count",
            "is_mixed",
            "pool_health",
            "section_breakdown",
            "created_at",
            "updated_at",
        ]

    def _get_breakdown(self, obj):
        cached = getattr(obj, "_cached_type_breakdown", None)
        if cached is None:
            cached = get_pool_type_breakdown(obj)
            setattr(obj, "_cached_type_breakdown", cached)
        return cached

    def get_questions_count(self, obj):
        return self._get_breakdown(obj)["total"]

    def get_assessments_count(self, obj):
        if hasattr(obj, "annotated_assessments_count"):
            return obj.annotated_assessments_count
        prefetched = getattr(obj, "_prefetched_objects_cache", {})
        if "assessment_sources" in prefetched:
            return len(obj.assessment_sources.all())
        return obj.assessment_sources.count()

    def get_mcq_count(self, obj):
        return self._get_breakdown(obj)["mcq_count"]

    def get_coding_count(self, obj):
        return self._get_breakdown(obj)["coding_count"]

    def get_is_mixed(self, obj):
        return self._get_breakdown(obj)["is_mixed"]

    def get_pool_health(self, obj):
        return compute_pool_health(obj, self._get_breakdown(obj))

    def get_section_breakdown(self, obj):
        from .section_inheritance_service import inspect_pool_sections
        return [
            {
                "section_id": item["section_id"],
                "section_name": item["section_name"],
                "section_code": item["section_code"],
                "question_count": item["question_count"],
                "mcq_count": item["mcq_count"],
                "coding_count": item["coding_count"],
            }
            for item in inspect_pool_sections(obj)
        ]


class AdminQuestionPoolItemSerializer(serializers.ModelSerializer):
    question_prompt = serializers.CharField(source="question.prompt", read_only=True)
    question_section = serializers.CharField(source="question.section_type", read_only=True)
    question_section_id = serializers.IntegerField(source="question.section_id", read_only=True)
    question_section_name = serializers.SerializerMethodField()
    question_difficulty = serializers.CharField(source="question.difficulty", read_only=True)
    question_marks = serializers.IntegerField(source="question.marks", read_only=True)
    question_category = serializers.CharField(source="question.category", read_only=True)
    question_is_archived = serializers.BooleanField(source="question.is_archived", read_only=True)
    question_is_active = serializers.BooleanField(source="question.is_active", read_only=True)
    question_is_global = serializers.BooleanField(source="question.is_global", read_only=True)
    question_assessment_type = serializers.CharField(source="question.assessment_type", read_only=True)
    has_programming_details = serializers.SerializerMethodField()
    question_type = serializers.SerializerMethodField()

    class Meta:
        model = QuestionPoolItem
        fields = [
            "id",
            "pool",
            "question",
            "order",
            "added_at",
            "question_prompt",
            "question_section",
            "question_section_id",
            "question_section_name",
            "question_difficulty",
            "question_marks",
            "question_category",
            "question_is_archived",
            "question_is_active",
            "question_is_global",
            "question_assessment_type",
            "has_programming_details",
            "question_type",
        ]

    def get_question_section_name(self, obj):
        if obj.question and obj.question.section:
            return obj.question.section.name
        return obj.question.section_type if obj.question else ""

    def get_has_programming_details(self, obj):
        try:
            return hasattr(obj.question, "programming_details") and obj.question.programming_details is not None
        except Exception:
            return False

    def get_question_type(self, obj):
        return get_question_canonical_type(obj.question)


class AdminQuestionPoolDetailSerializer(AdminQuestionPoolSerializer):
    items = AdminQuestionPoolItemSerializer(many=True, read_only=True)
    linked_assessments = serializers.SerializerMethodField()

    class Meta(AdminQuestionPoolSerializer.Meta):
        fields = AdminQuestionPoolSerializer.Meta.fields + ["items", "linked_assessments"]

    def get_linked_assessments(self, obj):
        sources = obj.assessment_sources.select_related("assessment", "section").all()
        return [
            {
                "assessment_id": str(s.assessment.id),
                "assessment_title": s.assessment.title,
                "assessment_code": s.assessment.code,
                "section_name": s.section.name if s.section else "All Sections",
                "question_count": s.question_count,
            }
            for s in sources
        ]


class AdminAssessmentPoolSourceSerializer(serializers.ModelSerializer):
    pool_name = serializers.CharField(source="pool.name", read_only=True)
    pool_code = serializers.CharField(source="pool.code", read_only=True)
    pool_question_type = serializers.CharField(source="pool.question_type", read_only=True, default=None)
    section_name = serializers.CharField(source="section.name", read_only=True, default="")
    section_code = serializers.CharField(source="section.code", read_only=True, default="")

    class Meta:
        model = AssessmentPoolSource
        fields = [
            "id",
            "assessment",
            "pool",
            "pool_name",
            "pool_code",
            "pool_question_type",
            "section",
            "section_name",
            "section_code",
            "question_count",
            "randomize",
            "created_at",
        ]


class AdminAccessGrantSerializer(serializers.ModelSerializer):
    candidate_name = serializers.CharField(source="candidate.full_name", read_only=True)
    candidate_register_number = serializers.CharField(source="candidate.register_number", read_only=True)
    assessment_title = serializers.CharField(source="assessment.title", read_only=True)
    assessment_code = serializers.CharField(source="assessment.code", read_only=True)
    authorized_by_name = serializers.SerializerMethodField()

    class Meta:
        model = AdminAccessGrant
        fields = [
            "id",
            "candidate",
            "candidate_name",
            "candidate_register_number",
            "assessment",
            "assessment_title",
            "assessment_code",
            "grant_type",
            "reason",
            "authorized_by",
            "authorized_by_name",
            "is_used",
            "used_at",
            "created_at",
        ]

    def get_authorized_by_name(self, obj):
        if obj.authorized_by:
            return obj.authorized_by.get_full_name() or obj.authorized_by.username
        return "System"


class AdminRecoveryEventSerializer(serializers.ModelSerializer):
    candidate_name = serializers.CharField(source="attempt.candidate.full_name", read_only=True)
    candidate_register_number = serializers.CharField(source="attempt.candidate.register_number", read_only=True)
    assessment_title = serializers.SerializerMethodField()

    class Meta:
        model = RecoveryEvent
        fields = [
            "id",
            "attempt",
            "candidate_name",
            "candidate_register_number",
            "assessment_title",
            "recovery_type",
            "grant",
            "session_key",
            "ip_address",
            "user_agent",
            "timer_remaining_seconds",
            "answers_restored_count",
            "created_at",
        ]

    def get_assessment_title(self, obj):
        if obj.attempt and obj.attempt.assessment:
            return obj.attempt.assessment.title
        return "CSL Assessment"


class AdminDriveAssessmentSerializer(serializers.ModelSerializer):
    assessment_id = serializers.UUIDField(source="assessment.id", read_only=True)
    assessment_code = serializers.CharField(source="assessment.code", read_only=True)
    assessment_title = serializers.CharField(source="assessment.title", read_only=True)
    assessment_type = serializers.CharField(source="assessment.assessment_type", read_only=True)
    delivery_mode = serializers.CharField(source="assessment.delivery_mode", read_only=True)
    duration_minutes = serializers.IntegerField(source="assessment.duration_minutes", read_only=True)
    assessment_duration = serializers.IntegerField(source="assessment.duration_minutes", read_only=True)
    total_marks = serializers.IntegerField(source="assessment.total_marks", read_only=True)
    assessment_total_marks = serializers.IntegerField(source="assessment.total_marks", read_only=True)
    assessment_status = serializers.CharField(source="assessment.status", read_only=True)
    assessment_is_open = serializers.BooleanField(source="assessment.is_open", read_only=True)

    class Meta:
        model = DriveAssessment
        fields = [
            "id",
            "drive",
            "assessment",
            "assessment_id",
            "assessment_code",
            "assessment_title",
            "assessment_type",
            "delivery_mode",
            "duration_minutes",
            "assessment_duration",
            "total_marks",
            "assessment_total_marks",
            "assessment_status",
            "assessment_is_open",
            "display_order",
            "status",
            "is_required",
            "registration_enabled",
            "created_at",
        ]


class AdminDriveRegistrationSerializer(serializers.ModelSerializer):
    candidate_id = serializers.UUIDField(source="candidate.id", read_only=True)
    candidate_name = serializers.CharField(source="candidate.full_name", read_only=True)
    candidate_register_number = serializers.CharField(source="candidate.register_number", read_only=True)
    candidate_email = serializers.CharField(source="candidate.email", read_only=True)
    candidate_college = serializers.CharField(source="candidate.college", read_only=True)
    candidate_department = serializers.CharField(source="candidate.department", read_only=True)
    drive_name = serializers.CharField(source="drive.name", read_only=True)

    class Meta:
        model = DriveRegistration
        fields = [
            "id",
            "drive",
            "drive_name",
            "candidate",
            "candidate_id",
            "candidate_name",
            "candidate_register_number",
            "candidate_email",
            "candidate_college",
            "candidate_department",
            "registration_status",
            "registration_source",
            "notes",
            "registered_at",
        ]


class AdminDriveInvitationSerializer(serializers.ModelSerializer):
    is_valid = serializers.SerializerMethodField()
    drive_name = serializers.CharField(source="drive.name", read_only=True)

    class Meta:
        model = DriveInvitation
        fields = [
            "id",
            "drive",
            "drive_name",
            "token_hash",
            "access_code",
            "label",
            "expires_at",
            "max_uses",
            "usage_count",
            "is_active",
            "is_valid",
            "created_at",
        ]

    def get_is_valid(self, obj):
        return obj.is_valid()


class AdminDriveListSerializer(serializers.ModelSerializer):
    assessments_count = serializers.SerializerMethodField()
    registrations_count = serializers.SerializerMethodField()
    eligible_colleges_count = serializers.SerializerMethodField()
    active_invitations_count = serializers.SerializerMethodField()

    class Meta:
        model = Drive
        fields = [
            "id",
            "name",
            "code",
            "drive_code",
            "description",
            "status",
            "visibility",
            "start_date",
            "end_date",
            "registration_start",
            "registration_end",
            "assessments_count",
            "registrations_count",
            "eligible_colleges_count",
            "active_invitations_count",
            "created_at",
            "updated_at",
        ]

    def get_assessments_count(self, obj):
        if hasattr(obj, "annotated_assessments_count"):
            return obj.annotated_assessments_count
        prefetched = getattr(obj, "_prefetched_objects_cache", {})
        if "drive_assessments" in prefetched:
            return len(obj.drive_assessments.all())
        return obj.drive_assessments.count()

    def get_registrations_count(self, obj):
        if hasattr(obj, "annotated_registrations_count"):
            return obj.annotated_registrations_count
        prefetched = getattr(obj, "_prefetched_objects_cache", {})
        if "registrations" in prefetched:
            return len(obj.registrations.all())
        return obj.registrations.count()

    def get_eligible_colleges_count(self, obj):
        if hasattr(obj, "annotated_eligible_colleges_count"):
            return obj.annotated_eligible_colleges_count
        prefetched = getattr(obj, "_prefetched_objects_cache", {})
        if "eligible_colleges" in prefetched:
            return len(obj.eligible_colleges.all())
        return obj.eligible_colleges.count()

    def get_active_invitations_count(self, obj):
        if hasattr(obj, "annotated_active_invitations_count"):
            return obj.annotated_active_invitations_count
        prefetched = getattr(obj, "_prefetched_objects_cache", {})
        if "invitations" in prefetched:
            return sum(1 for inv in obj.invitations.all() if inv.is_active)
        return obj.invitations.filter(is_active=True).count()


class AdminDriveDetailSerializer(serializers.ModelSerializer):
    drive_assessments = AdminDriveAssessmentSerializer(many=True, read_only=True)
    eligible_colleges = serializers.SerializerMethodField()
    registrations_count = serializers.SerializerMethodField()
    invitations_count = serializers.SerializerMethodField()

    class Meta:
        model = Drive
        fields = [
            "id",
            "name",
            "code",
            "drive_code",
            "description",
            "status",
            "visibility",
            "start_date",
            "end_date",
            "registration_start",
            "registration_end",
            "drive_assessments",
            "eligible_colleges",
            "registrations_count",
            "invitations_count",
            "created_at",
            "updated_at",
        ]

    def get_eligible_colleges(self, obj):
        return [
            {"id": c.id, "name": c.name, "code": c.code, "location": c.location}
            for c in obj.eligible_colleges.filter(is_active=True)
        ]

    def get_registrations_count(self, obj):
        return obj.registrations.count()

    def get_invitations_count(self, obj):
        return obj.invitations.count()


class AdminDriveCreateUpdateSerializer(serializers.ModelSerializer):
    eligible_college_ids = serializers.ListField(
        child=serializers.IntegerField(),
        required=False,
        write_only=True,
    )
    assessment_ids = serializers.ListField(
        child=serializers.UUIDField(),
        required=False,
        write_only=True,
    )

    class Meta:
        model = Drive
        fields = [
            "id",
            "name",
            "code",
            "drive_code",
            "description",
            "status",
            "visibility",
            "start_date",
            "end_date",
            "registration_start",
            "registration_end",
            "eligible_college_ids",
            "assessment_ids",
        ]

    def validate_drive_code(self, value):
        if value:
            val = str(value).strip()
            if not val.isdigit() or len(val) != 8:
                raise serializers.ValidationError("Drive code must be an 8-digit numeric string.")
            qs = Drive.objects.filter(drive_code=val)
            if self.instance:
                qs = qs.exclude(pk=self.instance.pk)
            if qs.exists():
                raise serializers.ValidationError(f"8-digit drive code '{val}' is already in use.")
            return val
        return value

    def validate_code(self, value):
        val = value.strip().upper()
        qs = Drive.objects.filter(code__iexact=val)
        if self.instance:
            qs = qs.exclude(pk=self.instance.pk)
        if qs.exists():
            raise serializers.ValidationError(f"Drive with code '{val}' already exists.")
        return val

    def create(self, validated_data):
        college_ids = validated_data.pop("eligible_college_ids", None)
        assessment_ids = validated_data.pop("assessment_ids", None)
        if validated_data.get("visibility") == Drive.Visibility.INVITE_ONLY and not validated_data.get("drive_code"):
            import secrets
            for _ in range(50):
                candidate_code = f"{secrets.randbelow(90000000) + 10000000:08d}"
                if not Drive.objects.filter(drive_code=candidate_code).exists():
                    validated_data["drive_code"] = candidate_code
                    break
        drive = Drive.objects.create(**validated_data)
        if college_ids is not None:
            drive.eligible_colleges.set(College.objects.filter(id__in=college_ids))
        if assessment_ids:
            for idx, a_id in enumerate(assessment_ids):
                DriveAssessment.objects.create(
                    drive=drive,
                    assessment_id=a_id,
                    display_order=idx + 1,
                )
        return drive

    def update(self, instance, validated_data):
        college_ids = validated_data.pop("eligible_college_ids", None)
        assessment_ids = validated_data.pop("assessment_ids", None)
        for attr, value in validated_data.items():
            setattr(instance, attr, value)
        instance.save()
        if college_ids is not None:
            instance.eligible_colleges.set(College.objects.filter(id__in=college_ids))
        if assessment_ids is not None:
            existing_a_ids = set(instance.drive_assessments.values_list("assessment_id", flat=True))
            new_a_ids = set(assessment_ids)
            instance.drive_assessments.filter(assessment_id__in=(existing_a_ids - new_a_ids)).delete()
            for idx, a_id in enumerate(assessment_ids):
                da, created = DriveAssessment.objects.get_or_create(
                    drive=instance,
                    assessment_id=a_id,
                    defaults={"display_order": idx + 1},
                )
                if not created and da.display_order != idx + 1:
                    da.display_order = idx + 1
                    da.save(update_fields=["display_order"])
        return instance


# =============================================================================
# CSL SENTINEL PROCTORING ADMIN SERIALIZERS
# =============================================================================

class AdminProctoringEventSerializer(serializers.ModelSerializer):
    class Meta:
        model = ProctoringEvent
        fields = [
            "id",
            "event_type",
            "severity",
            "timestamp",
            "event_id",
            "metadata",
            "created_at",
        ]


class AdminProctoringEvidenceSerializer(serializers.ModelSerializer):
    view_url = serializers.SerializerMethodField()

    class Meta:
        model = ProctoringEvidence
        fields = [
            "id",
            "evidence_type",
            "storage_path",
            "storage_type",
            "captured_at",
            "metadata",
            "view_url",
            "created_at",
        ]

    def get_view_url(self, obj):
        return f"/api/csl-admin/proctoring/evidence/{obj.id}/view/"


class AdminProctoringSessionListSerializer(serializers.ModelSerializer):
    candidate_name = serializers.CharField(source="student.full_name", read_only=True)
    candidate_email = serializers.CharField(source="student.email", read_only=True)
    register_number = serializers.CharField(source="student.register_number", read_only=True)
    college_name = serializers.CharField(source="student.college_ref.name", default="—", read_only=True)
    assessment_title = serializers.CharField(source="assessment.title", default="—", read_only=True)
    assessment_code = serializers.CharField(source="assessment.code", default="—", read_only=True)
    events_count = serializers.SerializerMethodField()
    evidences_count = serializers.SerializerMethodField()
    latest_event = serializers.SerializerMethodField()

    class Meta:
        model = ProctoringSession
        fields = [
            "id",
            "assessment_session_id",
            "student_id",
            "candidate_name",
            "candidate_email",
            "register_number",
            "college_name",
            "assessment_id",
            "assessment_title",
            "assessment_code",
            "status",
            "camera_status",
            "face_calibration_status",
            "screen_share_status",
            "browser_monitoring_status",
            "risk_score",
            "risk_level",
            "review_status",
            "started_at",
            "ended_at",
            "events_count",
            "evidences_count",
            "latest_event",
            "created_at",
            "updated_at",
        ]

    def get_events_count(self, obj):
        return obj.events.count()

    def get_evidences_count(self, obj):
        return obj.evidences.count()

    def get_latest_event(self, obj):
        ev = obj.events.order_by("-created_at").first()
        if not ev:
            return None
        return {
            "event_type": ev.event_type,
            "severity": ev.severity,
            "timestamp": ev.timestamp,
        }


class AdminProctoringSessionDetailSerializer(serializers.ModelSerializer):
    candidate = serializers.SerializerMethodField()
    assessment_details = serializers.SerializerMethodField()
    calibration = serializers.SerializerMethodField()
    events = serializers.SerializerMethodField()
    evidences = serializers.SerializerMethodField()
    reviewed_by_name = serializers.CharField(source="reviewed_by.username", default=None, read_only=True)

    class Meta:
        model = ProctoringSession
        fields = [
            "id",
            "assessment_session_id",
            "student_id",
            "candidate",
            "assessment_id",
            "assessment_details",
            "status",
            "camera_status",
            "face_calibration_status",
            "screen_share_status",
            "browser_monitoring_status",
            "started_at",
            "ended_at",
            "risk_score",
            "risk_level",
            "risk_breakdown",
            "review_status",
            "review_notes",
            "reviewed_by_name",
            "reviewed_at",
            "calibration",
            "events",
            "evidences",
            "created_at",
            "updated_at",
        ]

    def get_candidate(self, obj):
        c = obj.student
        return {
            "id": str(c.id),
            "full_name": c.full_name,
            "email": c.email,
            "register_number": c.register_number,
            "college_name": c.college_ref.name if c.college_ref else (c.college or "—"),
            "department": c.department,
        }

    def get_assessment_details(self, obj):
        a = obj.assessment
        if not a:
            return None
        return {
            "id": str(a.id),
            "title": a.title,
            "code": a.code,
            "delivery_mode": a.delivery_mode,
            "duration_minutes": a.duration_minutes,
        }

    def get_calibration(self, obj):
        cal = getattr(obj, "calibration", None)
        if not cal:
            return None
        return {
            "id": str(cal.id),
            "baseline_orientation": cal.baseline_orientation,
            "calibration_results": cal.calibration_results,
            "calibration_completed": cal.calibration_completed,
            "calibrated_at": cal.calibrated_at,
        }

    def get_events(self, obj):
        qs = obj.events.order_by("-created_at")[:100]
        return AdminProctoringEventSerializer(qs, many=True).data

    def get_evidences(self, obj):
        qs = obj.evidences.order_by("-captured_at")[:50]
        return AdminProctoringEvidenceSerializer(qs, many=True).data


class AdminProctoringReviewActionSerializer(serializers.Serializer):
    review_status = serializers.ChoiceField(choices=ProctoringSession.ReviewStatus.choices)
    review_notes = serializers.CharField(required=False, allow_blank=True, default="")

