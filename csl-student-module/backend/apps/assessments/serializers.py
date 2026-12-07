import re
from collections import defaultdict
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
    ProctoringSession,
    ProctoringCalibration,
    ProctoringEvent,
    ProctoringEvidence,
)


class StudentCollegeOptionSerializer(serializers.ModelSerializer):
    class Meta:
        model = College
        fields = ["id", "name", "code", "location"]


class StudentDepartmentOptionSerializer(serializers.ModelSerializer):
    sections_count = serializers.SerializerMethodField()

    class Meta:
        model = Department
        fields = ["id", "college_id", "name", "code", "sections_count"]

    def get_sections_count(self, obj):
        if hasattr(obj, "annotated_sections_count"):
            return obj.annotated_sections_count or 0
        return obj.sections.filter(is_active=True).count()


class StudentCollegeSectionOptionSerializer(serializers.ModelSerializer):
    class Meta:
        model = CollegeSection
        fields = ["id", "department_id", "name"]


class CandidateRegistrationSerializer(serializers.ModelSerializer):
    email = serializers.EmailField(
        error_messages={
            "required": "Student Email is required.",
            "blank": "Student Email is required.",
            "invalid": "Please enter a valid email address.",
        }
    )
    college = serializers.CharField(required=False, allow_blank=True, default="")
    college_id = serializers.IntegerField(required=False, allow_null=True)
    department_id = serializers.IntegerField(required=False, allow_null=True)
    section_id = serializers.IntegerField(required=False, allow_null=True)
    phone_number = serializers.CharField(required=False, allow_blank=True, default="")
    register_number = serializers.CharField(required=False, allow_blank=True, default="")
    roll_number = serializers.CharField(required=False, allow_blank=True, write_only=True)
    department = serializers.CharField(required=False, allow_blank=True, default="General")
    year_of_study = serializers.CharField(required=False, allow_blank=True, default="Final Year")
    assessment_id = serializers.CharField(required=False, allow_null=True, allow_blank=True)
    drive_code = serializers.CharField(required=False, allow_null=True, allow_blank=True)
    invite_token = serializers.CharField(required=False, allow_null=True, allow_blank=True)
    access_code = serializers.CharField(required=False, allow_null=True, allow_blank=True)

    def to_internal_value(self, data):
        data = data.copy() if hasattr(data, "copy") else dict(data)
        if "roll_number" in data and not data.get("register_number"):
            data["register_number"] = data["roll_number"]
        if not data.get("department") and not data.get("department_id"):
            data["department"] = "General"
        year_provided_explicit_blank = "year_of_study" in data and not str(data.get("year_of_study") or "").strip()
        if "year_of_study" not in data:
            data["year_of_study"] = "Final Year"
        ret = super().to_internal_value(data)
        if year_provided_explicit_blank:
            raise serializers.ValidationError({"year_of_study": ["Please select your Year of Study."]})
        return ret

    class Meta:
        model = Candidate
        fields = [
            "id",
            "full_name",
            "register_number",
            "roll_number",
            "college",
            "college_id",
            "email",
            "department",
            "department_id",
            "section_id",
            "year_of_study",
            "phone_number",
            "assessment_id",
            "drive_code",
            "invite_token",
            "access_code",
        ]

    def validate_full_name(self, value):
        val = value.strip()
        if len(val) < 2:
            raise serializers.ValidationError("Full name must be at least 2 characters.")
        return val

    def validate_email(self, value):
        val = (value or "").strip().lower()
        if not val:
            raise serializers.ValidationError("Student Email is required.")
        return val

    def validate_register_number(self, value):
        val = (value or "").strip().upper()
        if not val:
            raise serializers.ValidationError("Register / Roll Number is required.")
        if len(val) > 25:
            raise serializers.ValidationError("Register / Roll Number cannot exceed 25 characters.")
        if len(val) < 2:
            raise serializers.ValidationError("Register number must be at least 2 characters.")
        return val

    def validate_phone_number(self, value):
        val = (value or "").strip()
        if not val:
            raise serializers.ValidationError("Please enter a valid 10-digit mobile number.")
        compact = re.sub(r"[\s\-]", "", val)
        if not re.fullmatch(r"\d{10}", compact):
            raise serializers.ValidationError("Please enter a valid 10-digit mobile number.")
        return compact

    def validate_year_of_study(self, value):
        val = (value or "").strip()
        if not val:
            raise serializers.ValidationError("Please select your Year of Study.")
        return val

    def validate_college(self, value):
        return value.strip() if value else ""


class QuestionSnapshotStudentSerializer(serializers.ModelSerializer):
    """
    Student-facing question serializer.
    STRICT SECURITY: correct_option_key is NEVER included.
    Includes programming_details, comparison_mode, public sample_test_cases, and
    evaluation_test_cases for local browser execution.
    Note: Test cases sent to candidate browsers execute locally and are inspectable client-side.
    """
    question_id = serializers.IntegerField(source="question.id", read_only=True)
    options = serializers.SerializerMethodField()
    category = serializers.CharField(source="question.category", read_only=True)
    difficulty = serializers.CharField(source="question.difficulty", read_only=True)
    marks = serializers.SerializerMethodField()
    programming_details = serializers.SerializerMethodField()

    class Meta:
        model = AttemptQuestionSnapshot
        fields = [
            "question_order",
            "question_id",
            "section_type",
            "category",
            "difficulty",
            "marks",
            "prompt",
            "options",
            "selected_option",
            "programming_details",
        ]

    def get_marks(self, obj):
        if getattr(obj, "programming_data", None) and obj.programming_data.get("marks"):
            return obj.programming_data.get("marks")
        return getattr(obj.question, "marks", 1) or 1

    def get_options(self, obj):
        return [
            {"key": "A", "text": obj.option_a_text},
            {"key": "B", "text": obj.option_b_text},
            {"key": "C", "text": obj.option_c_text},
            {"key": "D", "text": obj.option_d_text},
        ]

    def get_programming_details(self, obj):
        try:
            # 1. Prefer immutable snapshot
            if getattr(obj, "programming_data", None):
                prog = obj.programming_data
                all_cases = prog.get("test_cases", []) or []
                sample_cases = [
                    {
                        "id": str(tc.get("id")),
                        "input_text": tc.get("input_text", ""),
                        "expected_output": tc.get("expected_output", ""),
                        "explanation": tc.get("explanation", ""),
                        "marks_weightage": tc.get("marks_weightage", 1.0),
                        "visibility_scope": tc.get("visibility_scope") or ("SAMPLE" if tc.get("is_public") else "HIDDEN"),
                        "comparison_mode": tc.get("comparison_mode") or "INHERIT",
                    }
                    for tc in all_cases
                    if tc.get("is_public") or tc.get("visibility_scope") == "SAMPLE"
                ]
                return {
                    "problem_statement": prog.get("problem_statement") or obj.prompt,
                    "constraints": prog.get("constraints", ""),
                    "input_format": prog.get("input_format", ""),
                    "output_format": prog.get("output_format", ""),
                    "comparison_mode": prog.get("comparison_mode") or "TRIMMED",
                    "allowed_languages": prog.get("allowed_languages") or ["python", "java"],
                    "boilerplate_code": prog.get("boilerplate_code") or {
                        "python": "# Write your Python solution here\ndef solve():\n    pass\n\nif __name__ == '__main__':\n    solve()\n",
                        "java": "import java.util.*;\nimport java.io.*;\n\npublic class Solution {\n    public static void main(String[] args) {\n        Scanner sc = new Scanner(System.in);\n        // Write your solution here\n    }\n}\n"
                    },
                    "time_limit_seconds": prog.get("time_limit_seconds", 2.0),
                    "memory_limit_mb": prog.get("memory_limit_mb", 256),
                    "sample_test_cases": sample_cases,
                }

            # 2. Live model fallback
            q = obj.question
            if hasattr(q, "programming_details") and q.programming_details:
                prog = q.programming_details
                active_cases = list(prog.test_cases.filter(is_active=True).order_by("order", "created_at"))
                sample_cases = [
                    {
                        "id": str(tc.id),
                        "input_text": tc.input_text,
                        "expected_output": tc.expected_output,
                        "explanation": tc.explanation,
                        "marks_weightage": tc.marks_weightage,
                        "visibility_scope": getattr(tc, "visibility_scope", "SAMPLE"),
                        "comparison_mode": getattr(tc, "comparison_mode", "INHERIT") or "INHERIT",
                    }
                    for tc in active_cases
                    if tc.is_public or getattr(tc, "visibility_scope", "") == "SAMPLE"
                ]
                return {
                    "problem_statement": prog.problem_statement or q.prompt,
                    "constraints": prog.constraints,
                    "input_format": prog.input_format,
                    "output_format": prog.output_format,
                    "comparison_mode": getattr(prog, "comparison_mode", "TRIMMED") or "TRIMMED",
                    "allowed_languages": prog.allowed_languages or ["python", "java"],
                    "boilerplate_code": prog.boilerplate_code or {
                        "python": "# Write your Python solution here\ndef solve():\n    pass\n\nif __name__ == '__main__':\n    solve()\n",
                        "java": "import java.util.*;\nimport java.io.*;\n\npublic class Solution {\n    public static void main(String[] args) {\n        Scanner sc = new Scanner(System.in);\n        // Write your solution here\n    }\n}\n"
                    },
                    "time_limit_seconds": prog.time_limit_seconds,
                    "memory_limit_mb": prog.memory_limit_mb,
                    "sample_test_cases": sample_cases,
                }
        except Exception:
            pass
        return None


class AssessmentAttemptDetailSerializer(serializers.ModelSerializer):
    questions = serializers.SerializerMethodField()
    remaining_seconds = serializers.SerializerMethodField()
    candidate_name = serializers.CharField(source="candidate.full_name", read_only=True)
    candidate_register_number = serializers.CharField(source="candidate.register_number", read_only=True)
    college = serializers.CharField(source="candidate.college", read_only=True, allow_null=True)
    assessment_id = serializers.UUIDField(source="assessment.id", read_only=True, allow_null=True)
    assessment_title = serializers.SerializerMethodField()
    assessment_code = serializers.SerializerMethodField()
    total_questions = serializers.SerializerMethodField()
    max_tab_switches = serializers.SerializerMethodField()
    remaining_tab_switches = serializers.SerializerMethodField()
    server_time = serializers.SerializerMethodField()
    sections = serializers.SerializerMethodField()
    delivery_mode = serializers.SerializerMethodField()
    has_pdf = serializers.SerializerMethodField()
    pdf_filename = serializers.SerializerMethodField()
    is_seb_required = serializers.SerializerMethodField()
    instructions = serializers.SerializerMethodField()
    passing_percentage = serializers.SerializerMethodField()

    class Meta:
        model = AssessmentAttempt
        fields = [
            "id",
            "assessment_id",
            "assessment_title",
            "assessment_code",
            "state",
            "started_at",
            "deadline",
            "remaining_seconds",
            "server_time",
            "candidate_name",
            "candidate_register_number",
            "college",
            "total_questions",
            "tab_switch_count",
            "fullscreen_exit_count",
            "max_tab_switches",
            "remaining_tab_switches",
            "is_flagged",
            "flag_reason",
            "is_paused",
            "total_paused_seconds",
            "max_disconnection_grace_seconds",
            "sections",
            "questions",
            "delivery_mode",
            "has_pdf",
            "pdf_filename",
            "is_simulation",
            "camera_calibrated",
            "is_seb_required",
            "instructions",
            "passing_percentage",
        ]

    def get_delivery_mode(self, obj):
        if obj.assessment:
            return obj.assessment.delivery_mode
        return "MCQ"

    def get_has_pdf(self, obj):
        if obj.assessment and obj.assessment.delivery_mode == Assessment.DeliveryMode.PDF_CODING:
            try:
                return hasattr(obj.assessment, "pdf_document") and bool(obj.assessment.pdf_document)
            except Exception:
                return False
        return False

    def get_pdf_filename(self, obj):
        if obj.assessment and obj.assessment.delivery_mode == Assessment.DeliveryMode.PDF_CODING:
            try:
                if hasattr(obj.assessment, "pdf_document") and obj.assessment.pdf_document:
                    return obj.assessment.pdf_document.original_filename
            except Exception:
                return None
        return None

    def get_is_seb_required(self, obj):
        return bool(obj.assessment and obj.assessment.is_seb_required)

    def get_instructions(self, obj):
        return obj.assessment.instructions if obj.assessment else ""

    def get_passing_percentage(self, obj):
        return obj.assessment.passing_percentage if obj.assessment else None

    def get_sections(self, obj):
        if obj.assessment:
            try:
                # Use prefetched section allocations if available to avoid extra DB roundtrips
                if (
                    hasattr(obj.assessment, "_prefetched_objects_cache")
                    and "section_allocations" in obj.assessment._prefetched_objects_cache
                ):
                    allocs = list(obj.assessment.section_allocations.all())
                else:
                    allocs = list(obj.assessment.section_allocations.select_related("section").all())

                if allocs:
                    allocs.sort(key=lambda a: (a.order, a.id))
                    return [
                        {
                            "id": a.section.id,
                            "name": a.section.name,
                            "code": a.section.code,
                            "description": a.section.description,
                            "question_count": a.question_count,
                            "marks_per_question": a.marks_per_question,
                            "order": a.order,
                        }
                        for a in allocs
                    ]
            except Exception:
                pass
        # Deriving in-memory from snapshots if assessment has no allocations or legacy
        seen_sections = []
        added = set()
        snapshots_list = list(obj.question_snapshots.all())
        counts_by_sec = defaultdict(int)
        for s in snapshots_list:
            counts_by_sec[s.section_type] += 1

        for s in sorted(snapshots_list, key=lambda x: x.question_order):
            sec = s.section_type
            if sec not in added:
                added.add(sec)
                count = counts_by_sec[sec]
                name = "Aptitude" if sec == "APTITUDE" else ("Coding Fundamentals" if sec == "CODING" else sec.replace("_", " ").title())
                seen_sections.append({
                    "id": len(added),
                    "name": name,
                    "code": sec,
                    "question_count": count,
                    "marks_per_question": 1,
                    "order": len(added),
                })
        return seen_sections

    def get_assessment_title(self, obj):
        if obj.assessment:
            return obj.assessment.title
        return obj.config.title if obj.config else "CSL Assessment"

    def get_assessment_code(self, obj):
        if obj.assessment:
            return obj.assessment.code
        return "CSL-INITIAL-01"

    def get_total_questions(self, obj):
        if obj.assessment:
            return obj.assessment.total_marks
        if obj.config:
            return obj.config.total_marks
        if hasattr(obj, "_prefetched_objects_cache") and "question_snapshots" in obj._prefetched_objects_cache:
            return len(obj.question_snapshots.all()) or 50
        return obj.question_snapshots.count() or 50

    def get_remaining_seconds(self, obj):
        return obj.get_remaining_seconds()

    def get_server_time(self, obj):
        return timezone.now().isoformat()

    def get_max_tab_switches(self, obj):
        if obj.assessment:
            return obj.assessment.max_tab_switches_warning
        return obj.config.max_tab_switches_warning if obj.config else 2

    def get_remaining_tab_switches(self, obj):
        max_switches = self.get_max_tab_switches(obj)
        return max(0, max_switches - obj.tab_switch_count)

    def get_questions(self, obj):
        snapshots = sorted(
            obj.question_snapshots.all(),
            key=lambda snapshot: snapshot.question_order,
        )
        return QuestionSnapshotStudentSerializer(snapshots, many=True).data


class AnswerSaveSerializer(serializers.Serializer):
    question_order = serializers.IntegerField(min_value=1, max_value=200)
    selected_option = serializers.CharField(required=False, allow_blank=True)


class IntegrityEventSerializer(serializers.Serializer):
    event_type = serializers.ChoiceField(choices=IntegrityEvent.EventType.choices)
    event_id = serializers.CharField(required=False, allow_blank=True, default="")
    client_timestamp = serializers.DateTimeField(required=False, allow_null=True)
    metadata = serializers.DictField(required=False, default=dict)


class AssessmentResultSerializer(serializers.ModelSerializer):
    candidate_name = serializers.CharField(source="candidate.full_name", read_only=True)
    candidate_register_number = serializers.CharField(source="candidate.register_number", read_only=True)
    register_number = serializers.CharField(source="candidate.register_number", read_only=True)
    college = serializers.CharField(source="candidate.college", read_only=True, allow_null=True)
    department = serializers.CharField(source="candidate.department", read_only=True, allow_null=True)
    year_of_study = serializers.CharField(source="candidate.year_of_study", read_only=True, allow_null=True)
    assessment_id = serializers.UUIDField(source="assessment.id", read_only=True, allow_null=True)
    assessment_title = serializers.SerializerMethodField()
    assessment_code = serializers.SerializerMethodField()
    duration_minutes = serializers.SerializerMethodField()
    max_marks = serializers.SerializerMethodField()
    total_questions = serializers.SerializerMethodField()
    breakdown = serializers.SerializerMethodField()
    is_results_released = serializers.SerializerMethodField()
    delivery_mode = serializers.SerializerMethodField()
    is_manual_evaluation_pending = serializers.SerializerMethodField()

    class Meta:
        model = AssessmentAttempt
        fields = [
            "id",
            "assessment_id",
            "assessment_title",
            "assessment_code",
            "candidate_name",
            "candidate_register_number",
            "register_number",
            "college",
            "department",
            "year_of_study",
            "state",
            "aptitude_score",
            "coding_score",
            "total_score",
            "percentage",
            "section_scores",
            "duration_minutes",
            "max_marks",
            "total_questions",
            "tab_switch_count",
            "fullscreen_exit_count",
            "is_flagged",
            "flag_reason",
            "is_results_released",
            "started_at",
            "submitted_at",
            "breakdown",
            "delivery_mode",
            "is_manual_evaluation_pending",
        ]

    def get_delivery_mode(self, obj):
        if obj.assessment:
            return obj.assessment.delivery_mode
        return "MCQ"

    def get_is_manual_evaluation_pending(self, obj):
        if obj.state == AssessmentAttempt.State.COMPLETED_PENDING_MANUAL_EVALUATION:
            return True
        from .models import CodeSubmission
        pending_statuses = (
            CodeSubmission.ReviewStatus.PENDING_REVIEW,
            CodeSubmission.ReviewStatus.UNDER_REVIEW,
        )
        prefetch_cache = getattr(obj, "_prefetched_objects_cache", None)
        if prefetch_cache and "code_submissions" in prefetch_cache:
            return any(sub.review_status in pending_statuses for sub in prefetch_cache["code_submissions"])
        return obj.code_submissions.filter(review_status__in=pending_statuses).exists()

    def to_representation(self, instance):
        data = super().to_representation(instance)
        request = self.context.get("request")
        is_staff = False
        if request and hasattr(request, "user"):
            user = request.user
            is_auth = getattr(user, "is_authenticated", False)
            if callable(is_auth):
                is_auth = is_auth()
            if is_auth and (getattr(user, "is_staff", False) or getattr(user, "is_superuser", False)):
                is_staff = True

        data["is_results_released"] = True

        # Students always see completion state, never numerical scores
        if not is_staff:
            for sensitive_key in [
                "aptitude_score",
                "coding_score",
                "total_score",
                "percentage",
                "section_scores",
                "breakdown",
            ]:
                data.pop(sensitive_key, None)
            data["message"] = "Assessment Completed"
        return data

    def get_is_results_released(self, obj):
        return True

    def get_assessment_title(self, obj):
        if obj.assessment:
            return obj.assessment.title
        return obj.config.title if obj.config else "CSL Assessment"

    def get_assessment_code(self, obj):
        if obj.assessment:
            return obj.assessment.code
        return "CSL-INITIAL-01"

    def get_duration_minutes(self, obj):
        if obj.assessment:
            return obj.assessment.duration_minutes
        return obj.config.duration_minutes if obj.config else 60

    def get_max_marks(self, obj):
        if obj.assessment:
            return obj.assessment.total_marks
        return obj.config.total_marks if obj.config else 50

    def get_total_questions(self, obj):
        if obj.assessment and obj.assessment.delivery_mode == Assessment.DeliveryMode.PDF_CODING:
            return 0
        if hasattr(obj, "_prefetched_objects_cache") and "question_snapshots" in obj._prefetched_objects_cache:
            return len(obj.question_snapshots.all()) or self.get_max_marks(obj)
        return obj.question_snapshots.count() or self.get_max_marks(obj)

    def get_breakdown(self, obj):
        if obj.assessment and obj.assessment.delivery_mode == Assessment.DeliveryMode.PDF_CODING:
            return None
        request = self.context.get("request")
        is_staff = False
        if request and hasattr(request, "user"):
            user = request.user
            is_auth = getattr(user, "is_authenticated", False)
            if callable(is_auth):
                is_auth = is_auth()
            if is_auth and (getattr(user, "is_staff", False) or getattr(user, "is_superuser", False)):
                is_staff = True

        # Students never receive breakdown data (popped in to_representation); avoid querying snapshots
        if not is_staff:
            return None

        snapshots = list(obj.question_snapshots.all())
        total_q = len(snapshots) or self.get_max_marks(obj)

        apt_snapshots = [s for s in snapshots if s.section_type == QuestionBank.SectionType.APTITUDE]
        cod_snapshots = [s for s in snapshots if s.section_type == QuestionBank.SectionType.CODING]

        apt_correct = sum(1 for s in apt_snapshots if s.is_correct is True)
        apt_unattempted = sum(1 for s in apt_snapshots if not (s.selected_option and s.selected_option.strip()))
        apt_incorrect = max(0, len(apt_snapshots) - apt_correct - apt_unattempted)
        apt_default = obj.assessment.aptitude_count if obj.assessment else 25
        cod_default = obj.assessment.coding_count if obj.assessment else 25

        apt_total = len(apt_snapshots) or apt_default
        apt_pct = round((apt_correct / float(apt_total)) * 100.0, 1) if apt_total else 0.0

        cod_correct = sum(1 for s in cod_snapshots if s.is_correct is True)
        cod_unattempted = sum(1 for s in cod_snapshots if not (s.selected_option and s.selected_option.strip()))
        cod_incorrect = max(0, len(cod_snapshots) - cod_correct - cod_unattempted)
        cod_total = len(cod_snapshots) or cod_default
        cod_pct = round((cod_correct / float(cod_total)) * 100.0, 1) if cod_total else 0.0

        # Dynamic section breakdown
        dynamic_sections = {}
        for s in snapshots:
            sec_code = s.section_type
            if sec_code not in dynamic_sections:
                dynamic_sections[sec_code] = {
                    "code": sec_code,
                    "name": sec_code.replace("_", " ").title(),
                    "score": 0,
                    "total": 0,
                    "percentage": 0.0,
                    "correct": 0,
                    "incorrect": 0,
                    "unattempted": 0,
                }
            entry = dynamic_sections[sec_code]
            entry["total"] += 1
            if s.is_correct is True:
                entry["correct"] += 1
                entry["score"] += 1
            elif not (s.selected_option and s.selected_option.strip()):
                entry["unattempted"] += 1
            else:
                entry["incorrect"] += 1

        for sec_code, entry in dynamic_sections.items():
            if entry["total"] > 0:
                entry["percentage"] = round((entry["correct"] / float(entry["total"])) * 100.0, 1)

        time_taken_seconds = 0
        time_taken_display = "N/A"
        if obj.started_at and obj.submitted_at:
            time_taken_seconds = max(0, int((obj.submitted_at - obj.started_at).total_seconds()))
            mins = time_taken_seconds // 60
            secs = time_taken_seconds % 60
            if mins > 0 and secs > 0:
                time_taken_display = f"{mins} Minutes {secs} Seconds"
            elif mins > 0:
                time_taken_display = f"{mins} Minutes"
            else:
                time_taken_display = f"{secs} Seconds"

        return {
            "total_questions": total_q,
            "time_taken_seconds": time_taken_seconds,
            "time_taken_display": time_taken_display,
            "aptitude": {
                "score": obj.aptitude_score,
                "total": apt_total,
                "percentage": apt_pct,
                "correct": apt_correct,
                "incorrect": apt_incorrect,
                "unattempted": apt_unattempted,
            },
            "coding": {
                "score": obj.coding_score,
                "total": cod_total,
                "percentage": cod_pct,
                "correct": cod_correct,
                "incorrect": cod_incorrect,
                "unattempted": cod_unattempted,
            },
            "sections": list(dynamic_sections.values()),
        }


class StudentCandidateAssessmentSerializer(serializers.ModelSerializer):
    """
    List of assessments visible to a registered candidate based on their college.
    """
    is_open = serializers.SerializerMethodField()
    attempts_count = serializers.SerializerMethodField()
    user_can_attempt = serializers.SerializerMethodField()
    latest_attempt_id = serializers.SerializerMethodField()
    latest_attempt_state = serializers.SerializerMethodField()
    latest_attempt_score = serializers.SerializerMethodField()
    sections = serializers.SerializerMethodField()

    class Meta:
        model = Assessment
        fields = [
            "id",
            "code",
            "title",
            "description",
            "duration_minutes",
            "total_marks",
            "aptitude_count",
            "coding_count",
            "max_attempts",
            "status",
            "is_open",
            "scheduled_start_time",
            "scheduled_end_time",
            "attempts_count",
            "user_can_attempt",
            "is_results_released",
            "latest_attempt_id",
            "latest_attempt_state",
            "latest_attempt_score",
            "sections",
            "delivery_mode",
            "has_pdf",
            "pdf_filename",
            "is_seb_required",
            "instructions",
            "passing_percentage",
            "passing_marks",
        ]

    delivery_mode = serializers.SerializerMethodField()
    has_pdf = serializers.SerializerMethodField()
    pdf_filename = serializers.SerializerMethodField()

    def get_delivery_mode(self, obj):
        return obj.delivery_mode or "MCQ"

    def get_has_pdf(self, obj):
        if obj.delivery_mode == Assessment.DeliveryMode.PDF_CODING:
            try:
                return hasattr(obj, "pdf_document") and bool(obj.pdf_document)
            except Exception:
                return False
        return False

    def get_pdf_filename(self, obj):
        if obj.delivery_mode == Assessment.DeliveryMode.PDF_CODING:
            try:
                if hasattr(obj, "pdf_document") and obj.pdf_document:
                    return obj.pdf_document.original_filename
            except Exception:
                return None
        return None

    def get_is_open(self, obj):
        return obj.is_currently_open()

    def _get_candidate(self):
        return self.context.get("candidate")

    def _get_attempt_stats(self, obj):
        stats_map = self.context.get("attempt_stats_by_assessment")
        if stats_map is not None:
            return stats_map.get(obj.id) or {
                "attempts_count": 0,
                "completed_count": 0,
                "latest_attempt_id": None,
                "latest_attempt_state": None,
            }
        return None

    def get_attempts_count(self, obj):
        stats = self._get_attempt_stats(obj)
        if stats is not None:
            return stats["attempts_count"]
        cand = self._get_candidate()
        if not cand:
            return 0
        return obj.attempts.filter(candidate=cand).count()

    def get_user_can_attempt(self, obj):
        cand = self._get_candidate()
        if not cand or not cand.is_active:
            return False
        if not obj.is_currently_open():
            return False
        stats = self._get_attempt_stats(obj)
        if stats is not None:
            return stats["completed_count"] < obj.max_attempts
        attempts = obj.attempts.filter(candidate=cand)
        completed = attempts.filter(
            state__in=[
                AssessmentAttempt.State.SUBMITTED,
                AssessmentAttempt.State.TIMED_OUT,
                AssessmentAttempt.State.FLAGGED_FOR_REVIEW,
                AssessmentAttempt.State.AUTO_SUBMITTED,
                AssessmentAttempt.State.COMPLETED_PENDING_MANUAL_EVALUATION,
            ]
        ).count()
        return completed < obj.max_attempts

    def get_latest_attempt_id(self, obj):
        stats = self._get_attempt_stats(obj)
        if stats is not None:
            return stats["latest_attempt_id"]
        cand = self._get_candidate()
        if not cand:
            return None
        att = obj.attempts.filter(candidate=cand).order_by("-created_at").first()
        return str(att.id) if att else None

    def get_latest_attempt_state(self, obj):
        stats = self._get_attempt_stats(obj)
        if stats is not None:
            return stats["latest_attempt_state"]
        cand = self._get_candidate()
        if not cand:
            return None
        att = obj.attempts.filter(candidate=cand).order_by("-created_at").first()
        return att.state if att else None

    def get_latest_attempt_score(self, obj):
        # As per product requirements, student-facing view does not expose score
        return None

    def get_sections(self, obj):
        try:
            prefetch_cache = getattr(obj, "_prefetched_objects_cache", None)
            if prefetch_cache and "section_allocations" in prefetch_cache:
                allocs = sorted(obj.section_allocations.all(), key=lambda a: (a.order, a.id))
            else:
                allocs = list(obj.section_allocations.select_related("section").order_by("order", "id"))
            if allocs:
                return [
                    {
                        "id": a.section.id,
                        "name": a.section.name,
                        "code": a.section.code,
                        "description": a.section.description,
                        "question_count": a.question_count,
                        "marks_per_question": a.marks_per_question,
                        "order": a.order,
                    }
                    for a in allocs
                ]
        except Exception:
            pass
        legacy = []
        if obj.aptitude_count:
            legacy.append({
                "id": 1,
                "name": "Aptitude",
                "code": "APTITUDE",
                "description": "General aptitude and logical reasoning",
                "question_count": obj.aptitude_count,
                "marks_per_question": 1,
                "order": 1,
            })
        if obj.coding_count:
            legacy.append({
                "id": 2,
                "name": "Coding Fundamentals",
                "code": "CODING",
                "description": "Core programming and algorithmic thinking",
                "question_count": obj.coding_count,
                "marks_per_question": 1,
                "order": 2,
            })
        return legacy


# =============================================================================
# CSL SENTINEL PROCTORING CANDIDATE SERIALIZERS
# =============================================================================

class ProctoringCalibrationSerializer(serializers.ModelSerializer):
    class Meta:
        model = ProctoringCalibration
        fields = [
            "id",
            "baseline_orientation",
            "calibration_results",
            "calibration_completed",
            "calibrated_at",
        ]


class ProctoringEventInputSerializer(serializers.Serializer):
    event_type = serializers.ChoiceField(choices=ProctoringEvent.EventType.choices)
    severity = serializers.ChoiceField(choices=ProctoringEvent.Severity.choices, default=ProctoringEvent.Severity.INFO)
    timestamp = serializers.DateTimeField(required=False, default=timezone.now)
    event_id = serializers.CharField(required=False, allow_blank=True, default="")
    metadata = serializers.DictField(required=False, default=dict)


class ProctoringEventOutputSerializer(serializers.ModelSerializer):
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


class ProctoringEvidenceOutputSerializer(serializers.ModelSerializer):
    class Meta:
        model = ProctoringEvidence
        fields = [
            "id",
            "evidence_type",
            "captured_at",
            "metadata",
            "created_at",
        ]


class ProctoringSessionSerializer(serializers.ModelSerializer):
    calibration = ProctoringCalibrationSerializer(read_only=True)
    recent_events = serializers.SerializerMethodField()
    proctoring_policy = serializers.SerializerMethodField()

    class Meta:
        model = ProctoringSession
        fields = [
            "id",
            "assessment_session",
            "student",
            "assessment",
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
            "proctoring_policy",
            "calibration",
            "recent_events",
            "created_at",
            "updated_at",
        ]

    def get_proctoring_policy(self, obj):
        from .services import get_effective_proctoring_policy
        return get_effective_proctoring_policy(obj.assessment_session)

    def get_recent_events(self, obj):
        prefetch_cache = getattr(obj, "_prefetched_objects_cache", None)
        if prefetch_cache and "events" in prefetch_cache:
            events = sorted(obj.events.all(), key=lambda e: e.created_at, reverse=True)[:10]
        else:
            events = obj.events.order_by("-created_at")[:10]
        return ProctoringEventOutputSerializer(events, many=True).data

