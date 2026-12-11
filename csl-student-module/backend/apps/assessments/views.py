import logging
import time

from rest_framework.views import APIView
from rest_framework.response import Response
from rest_framework import status
from rest_framework.permissions import AllowAny, IsAdminUser
from rest_framework.authentication import SessionAuthentication, BasicAuthentication
from rest_framework.exceptions import ValidationError
from django.shortcuts import get_object_or_404
from django.db import transaction
from django.db.models import Exists, OuterRef, Q
from django.utils import timezone
from django.http import HttpResponse

from .models import (
    Candidate,
    College,
    Department,
    CollegeSection,
    Assessment,
    AssessmentAttempt,
    AttemptQuestionSnapshot,
    IntegrityEvent,
    AssessmentConfig,
    QuestionBank,
    RecoveryEvent,
    Drive,
    DriveAssessment,
    DriveRegistration,
    DriveInvitation,
    AssessmentAuditLog,
    AdminAccessGrant,
    ProctoringSession,
    ProctoringCalibration,
    ProctoringEvent,
    ProctoringEvidence,
)
from .storage_service import ProctoringEvidenceStorageService
from .serializers import (
    CandidateRegistrationSerializer,
    StudentCollegeOptionSerializer,
    StudentDepartmentOptionSerializer,
    StudentCollegeSectionOptionSerializer,
    StudentCandidateAssessmentSerializer,
    AssessmentAttemptDetailSerializer,
    AnswerSaveSerializer,
    IntegrityEventSerializer,
    AssessmentResultSerializer,
    ProctoringSessionSerializer,
    ProctoringEventInputSerializer,
    ProctoringEventOutputSerializer,
    ProctoringCalibrationSerializer,
    ProctoringEvidenceOutputSerializer,
)
from .services import (
    start_assessment_for_candidate,
    save_candidate_answer,
    finalize_assessment_attempt,
    get_or_create_default_config,
    get_or_create_default_assessment,
)
from .tokens import (
    CandidateAssessmentAuthentication,
    generate_candidate_token,
    decode_candidate_token,
    get_authorized_candidate,
    verify_attempt_ownership,
    is_simulation_or_admin_subject,
)
from .throttles import (
    CandidateAuthBurstThrottle,
    CandidateLoginThrottle,
    CandidateLoginIdentityThrottle,
    CandidateRecoveryThrottle,
    CandidateRecoveryIdentityThrottle,
    CandidateRegisterIdentityThrottle,
    CandidatePublicReadThrottle,
)

logger = logging.getLogger(__name__)


def _safe_cache_get(key, default=None):
    try:
        from django.core.cache import cache
        val = cache.get(key)
        return default if val is None else val
    except Exception:
        return default


def _safe_cache_set(key, value, timeout=60):
    try:
        from django.core.cache import cache
        cache.set(key, value, timeout=timeout)
    except Exception:
        pass


class StudentCollegesListView(APIView):
    """
    Student-facing: returns colleges for candidate registration dropdown.
    Supports ?search=, ?drive_code=, ?code=, and ensures institutions in the database
    are never blocked from display by unverified/inactive status.
    """
    permission_classes = [AllowAny]
    throttle_classes = [CandidatePublicReadThrottle]

    def get(self, request):
        search = (request.query_params.get("search") or "").strip()[:100]
        drive_code = (request.query_params.get("drive_code") or request.query_params.get("code") or "").strip()[:64]
        include_inactive = request.query_params.get("include_inactive", "").lower() in ("true", "1")

        if not search and not drive_code and not include_inactive:
            from .signals import PUBLIC_COLLEGES_CACHE_KEY
            cached = _safe_cache_get(PUBLIC_COLLEGES_CACHE_KEY)
            if cached is not None:
                resp = Response(cached)
                resp["Cache-Control"] = "public, max-age=60"
                return resp

        qs = College.objects.all() if include_inactive else College.objects.exclude(is_active=False).filter(departments__is_active=True).distinct()

        if drive_code:
            from django.db.models import Q
            drive = Drive.objects.filter(Q(drive_code=drive_code) | Q(code__iexact=drive_code)).first()
            if drive and drive.eligible_colleges.exists():
                drive_colleges = drive.eligible_colleges.exclude(is_active=False).filter(departments__is_active=True).distinct()
                qs = drive_colleges

        if search:
            from django.db.models import Q
            qs = qs.filter(
                Q(name__icontains=search) |
                Q(code__icontains=search) |
                Q(location__icontains=search) |
                Q(city__icontains=search)
            )

        colleges = qs.order_by("name")[:1000]
        data = StudentCollegeOptionSerializer(colleges, many=True).data
        resp = Response(data)
        if not search and not drive_code and not include_inactive:
            from .signals import PUBLIC_COLLEGES_CACHE_KEY
            _safe_cache_set(PUBLIC_COLLEGES_CACHE_KEY, data, timeout=60)
            resp["Cache-Control"] = "public, max-age=60"
        return resp


class StudentCollegeDepartmentsListView(APIView):
    """
    Student-facing: returns ONLY active departments belonging to the selected active college.
    """
    permission_classes = [AllowAny]
    throttle_classes = [CandidatePublicReadThrottle]

    def get(self, request, college_id):
        from .signals import public_college_departments_cache_key
        cache_key = public_college_departments_cache_key(college_id)
        cached = _safe_cache_get(cache_key)
        if cached is not None:
            resp = Response(cached)
            resp["Cache-Control"] = "public, max-age=60"
            return resp
        college = College.objects.filter(id=college_id, is_active=True).first()
        if not college:
            return Response(
                {"detail": "Selected institution was not found or is inactive."},
                status=status.HTTP_404_NOT_FOUND,
            )
        from django.db.models import Count
        depts = (
            Department.objects.filter(college=college, is_active=True)
            .annotate(annotated_sections_count=Count("sections", filter=Q(sections__is_active=True), distinct=True))
            .order_by("name")
        )
        data = StudentDepartmentOptionSerializer(depts, many=True).data
        _safe_cache_set(cache_key, data, timeout=60)
        resp = Response(data)
        resp["Cache-Control"] = "public, max-age=60"
        return resp


class StudentDepartmentSectionsListView(APIView):
    """
    Student-facing: returns ONLY active sections belonging to the selected active department.
    """
    permission_classes = [AllowAny]
    throttle_classes = [CandidatePublicReadThrottle]

    def get(self, request, department_id):
        from .signals import public_dept_sections_cache_key
        cache_key = public_dept_sections_cache_key(department_id)
        cached = _safe_cache_get(cache_key)
        if cached is not None:
            resp = Response(cached)
            resp["Cache-Control"] = "public, max-age=60"
            return resp
        dept = Department.objects.select_related("college").filter(
            id=department_id,
            is_active=True,
            college__is_active=True,
        ).first()
        if not dept:
            return Response(
                {"detail": "Selected department was not found or is inactive."},
                status=status.HTTP_404_NOT_FOUND,
            )
        sections = CollegeSection.objects.filter(department=dept, is_active=True).order_by("name")
        data = StudentCollegeSectionOptionSerializer(sections, many=True).data
        _safe_cache_set(cache_key, data, timeout=60)
        resp = Response(data)
        resp["Cache-Control"] = "public, max-age=60"
        return resp


class CandidateEligibleAssessmentsView(APIView):
    """
    Student-facing: returns assessments assigned to the authenticated candidate's college.
    """
    authentication_classes = [CandidateAssessmentAuthentication]
    permission_classes = [AllowAny]
    throttle_classes = [CandidatePublicReadThrottle]

    def get(self, request):
        candidate = get_authorized_candidate(request)
        drive_code = (request.query_params.get("drive_code") or "").strip()
        college_id = request.query_params.get("college_id")
        from django.db.models import Q

        # If drive_code not provided in request but candidate registered through a drive, scope to that drive
        if not drive_code and candidate:
            active_drive_reg = candidate.drive_registrations.filter(
                registration_status="REGISTERED"
            ).select_related("drive").first()
            if active_drive_reg and active_drive_reg.drive:
                drive_code = active_drive_reg.drive.drive_code or active_drive_reg.drive.code

        if drive_code:
            # Mode B: Drive-Based Assessment
            drive = Drive.objects.filter(
                Q(drive_code=drive_code) | Q(code__iexact=drive_code)
            ).first()
            if not drive:
                return Response(
                    {"detail": f"Drive with code '{drive_code}' not found."},
                    status=status.HTTP_404_NOT_FOUND,
                )
            if drive.status in [Drive.Status.COMPLETED, Drive.Status.ARCHIVED]:
                return Response(
                    {"detail": f"Drive '{drive.name}' is no longer active."},
                    status=status.HTTP_403_FORBIDDEN,
                )
            if drive.eligible_colleges.exists():
                if candidate:
                    if not candidate.college_ref or not drive.eligible_colleges.filter(id=candidate.college_ref.id).exists():
                        return Response(
                            {"detail": f"Your institution ({candidate.college}) is not eligible for drive '{drive.name}'."},
                            status=status.HTTP_403_FORBIDDEN,
                        )
                elif college_id:
                    if not drive.eligible_colleges.filter(id=college_id).exists():
                        return Response(
                            {"detail": f"Selected institution is not eligible for drive '{drive.name}'."},
                            status=status.HTTP_403_FORBIDDEN,
                        )
            assessments = (
                drive.assessments.filter(
                    status__in=[
                        Assessment.Status.OPEN,
                        Assessment.Status.SCHEDULED,
                        Assessment.Status.READY,
                        Assessment.Status.CLOSED,
                    ],
                    assessment_drives__status="ACTIVE",
                )
                .distinct()
            )
            # Dual college eligibility: Drive-based assessment with no assessment-level restrictions
            # inherits Drive colleges; if assessment has restrictions, candidate must satisfy both.
            if candidate and candidate.college_ref:
                assessments = assessments.filter(
                    Q(eligible_colleges__isnull=True) | Q(eligible_colleges=candidate.college_ref)
                )
            elif college_id:
                assessments = assessments.filter(
                    Q(eligible_colleges__isnull=True) | Q(eligible_colleges__id=college_id)
                )
            assessments = assessments.order_by("assessment_drives__display_order", "status", "-created_at")
        else:
            # Mode A: Open / Standalone Assessment
            # Authoritatively filter by is_standalone=True so drive-based assessments are never leaked
            base_qs = Assessment.objects.filter(
                status__in=[
                    Assessment.Status.OPEN,
                    Assessment.Status.SCHEDULED,
                    Assessment.Status.READY,
                    Assessment.Status.CLOSED,
                ],
                is_standalone=True,
            )
            if candidate:
                q_filter = Q(eligible_candidates=candidate)
                if candidate.college_ref:
                    q_filter |= Q(eligible_colleges=candidate.college_ref)
                q_filter |= Q(eligible_colleges__isnull=True, eligible_candidates__isnull=True)
                assessments = base_qs.filter(q_filter)
            elif college_id:
                assessments = base_qs.filter(Q(eligible_colleges__id=college_id) | Q(eligible_colleges__isnull=True))
            else:
                assessments = base_qs

            assessments = (
                assessments
                .distinct()
                .order_by("status", "-created_at")
            )

        assessments_list = list(
            assessments.select_related("pdf_document").prefetch_related("section_allocations__section")
        )

        attempt_stats_by_assessment = None
        if candidate and assessments_list:
            completed_states = {
                AssessmentAttempt.State.SUBMITTED,
                AssessmentAttempt.State.TIMED_OUT,
                AssessmentAttempt.State.FLAGGED_FOR_REVIEW,
                AssessmentAttempt.State.AUTO_SUBMITTED,
                AssessmentAttempt.State.COMPLETED_PENDING_MANUAL_EVALUATION,
            }
            attempt_stats_by_assessment = {}
            assessment_ids = [a.id for a in assessments_list]
            rows = (
                AssessmentAttempt.objects.filter(candidate=candidate, assessment_id__in=assessment_ids)
                .values("id", "assessment_id", "state", "created_at")
                .order_by("-created_at")
            )
            for row in rows:
                aid = row["assessment_id"]
                entry = attempt_stats_by_assessment.get(aid)
                if entry is None:
                    entry = {
                        "attempts_count": 0,
                        "completed_count": 0,
                        "latest_attempt_id": str(row["id"]),
                        "latest_attempt_state": row["state"],
                    }
                    attempt_stats_by_assessment[aid] = entry
                entry["attempts_count"] += 1
                if row["state"] in completed_states:
                    entry["completed_count"] += 1

        serializer = StudentCandidateAssessmentSerializer(
            assessments_list,
            many=True,
            context={
                "candidate": candidate,
                "attempt_stats_by_assessment": attempt_stats_by_assessment,
            },
        )
        return Response({
            "candidate": {
                "id": str(candidate.id),
                "full_name": candidate.full_name,
                "register_number": candidate.register_number,
                "college": (candidate.college_ref.name if candidate.college_ref else candidate.college) or "",
                "college_id": candidate.college_ref_id,
                "department": (candidate.department_ref.name if candidate.department_ref else candidate.department) or "",
                "department_id": candidate.department_ref_id,
                "section": candidate.section_ref.name if candidate.section_ref else "",
                "section_id": candidate.section_ref_id,
                "year_of_study": candidate.year_of_study,
                "is_active": candidate.is_active,
            } if candidate else None,
            "assessments": serializer.data,
        })



class StudentAttemptRecoveryView(APIView):
    """
    Step 4.5: Student Self-Service One-Time Accidental-Exit Recovery.
    Requires registration number + additional verification factor (email or phone).
    Enforces atomic recovery:
    - Attempt must be IN_PROGRESS or CREATED.
    - Attempt must not be expired past disconnection grace.
    - Attempt must not be in a TERMINAL_STATE (SUBMITTED, TIMED_OUT, REVOKED, etc.).
    - self-service recovery_count < (1 + admin_recovery_granted).
    - Increments recovery_count atomically and updates session metadata.
    """
    permission_classes = [AllowAny]
    throttle_classes = [CandidateRecoveryThrottle, CandidateRecoveryIdentityThrottle]

    def post(self, request):
        reg_no = (request.data.get("register_number") or "").strip().upper()
        verification_val = (request.data.get("verification_factor") or request.data.get("email") or request.data.get("phone_number") or "").strip().lower()
        attempt_id = request.data.get("attempt_id")

        if not reg_no:
            return Response(
                {"detail": "Register / Roll Number is required.", "register_number": ["Register / Roll Number is required."]},
                status=status.HTTP_400_BAD_REQUEST,
            )
        if not verification_val:
            return Response(
                {"detail": "Verification Email or Phone is required.", "verification_factor": ["Verification Email or Phone is required."]},
                status=status.HTTP_400_BAD_REQUEST,
            )

        # Match candidate using indexed exact normalized columns first, with iexact fallback
        from django.db.models import Q
        cand_qs = Candidate.objects.select_related("college_ref", "department_ref", "section_ref")
        candidate = (
            cand_qs.filter(register_number=reg_no)
            .filter(Q(email=verification_val) | Q(phone_number=verification_val))
            .first()
        )
        if not candidate:
            candidate = (
                cand_qs.filter(register_number__iexact=reg_no)
                .filter(Q(email__iexact=verification_val) | Q(phone_number__iexact=verification_val))
                .first()
            )

        if not candidate:
            cand_by_reg = Candidate.objects.filter(register_number=reg_no).first() or Candidate.objects.filter(register_number__iexact=reg_no).first()
            if cand_by_reg:
                if cand_by_reg.is_simulation:
                    return Response(
                        {"detail": "Simulation accounts cannot be accessed via student recovery."},
                        status=status.HTTP_403_FORBIDDEN,
                    )
                if not cand_by_reg.is_active:
                    return Response(
                        {"detail": "Your candidate profile has been deactivated. Please contact your administrator."},
                        status=status.HTTP_403_FORBIDDEN,
                    )
            return Response(
                {"detail": "The verification details do not match this Register / Roll Number."},
                status=status.HTTP_401_UNAUTHORIZED,
            )

        if candidate.is_simulation:
            return Response(
                {"detail": "Simulation accounts cannot be accessed via student recovery."},
                status=status.HTTP_403_FORBIDDEN,
            )

        if not candidate.is_active:
            return Response(
                {"detail": "Your candidate profile has been deactivated. Please contact your administrator."},
                status=status.HTTP_403_FORBIDDEN,
            )

        with transaction.atomic():
            attempts_qs = (
                AssessmentAttempt.objects.select_for_update(of=("self",))
                .select_related("assessment", "config")
                .filter(candidate=candidate)
            )
            if attempt_id:
                try:
                    attempt = attempts_qs.filter(id=attempt_id).first()
                except Exception:
                    attempt = None
            else:
                # Find latest active or recoverable attempt
                attempt = attempts_qs.filter(
                    state__in=[AssessmentAttempt.State.IN_PROGRESS, AssessmentAttempt.State.CREATED]
                ).order_by("-created_at").first()

            if not attempt:
                latest_any = attempts_qs.order_by("-created_at").first()
                if latest_any and latest_any.state in AssessmentAttempt.TERMINAL_STATES:
                    return Response(
                        {"detail": f"Attempt is in terminal state '{latest_any.state}' and cannot be resumed or reopened."},
                        status=status.HTTP_400_BAD_REQUEST,
                    )
                return Response(
                    {"detail": "No recoverable active attempt found for this candidate. Completed or submitted attempts cannot be recovered."},
                    status=status.HTTP_404_NOT_FOUND,
                )

            # Check terminal state
            if attempt.state in AssessmentAttempt.TERMINAL_STATES:
                return Response(
                    {"detail": f"Attempt is in terminal state '{attempt.state}' and cannot be resumed or reopened."},
                    status=status.HTTP_400_BAD_REQUEST,
                )

            # Check expiration
            if attempt.is_expired():
                finalize_assessment_attempt(attempt, final_state=AssessmentAttempt.State.TIMED_OUT)
                return Response(
                    {"detail": "Attempt duration and disconnection grace period have expired."},
                    status=status.HTTP_400_BAD_REQUEST,
                )

            # Check limit: exactly 1 self-service recovery, plus any admin_recovery_granted
            allowed_recoveries = 1 + attempt.admin_recovery_granted
            if attempt.recovery_count >= allowed_recoveries:
                return Response(
                    {
                        "detail": f"Maximum self-service recoveries ({allowed_recoveries}) exhausted for this attempt. Please contact test administrator.",
                        "recovery_exhausted": True,
                        "recovery_count": attempt.recovery_count,
                    },
                    status=status.HTTP_403_FORBIDDEN,
                )

            now = timezone.now()
            attempt.recovery_count += 1
            attempt.last_recovery_at = now
            meta = attempt.recovery_metadata or {}
            meta[f"recovery_{attempt.recovery_count}"] = {
                "timestamp": now.isoformat(),
                "ip": request.META.get("REMOTE_ADDR"),
                "user_agent": request.META.get("HTTP_USER_AGENT", "")[:150],
                "type": "STUDENT_SELF_SERVICE",
            }
            attempt.recovery_metadata = meta

            # Resume if paused
            if attempt.is_paused:
                attempt.resume_attempt(at_time=now)
            else:
                attempt.last_heartbeat = now
                attempt.save(update_fields=["recovery_count", "last_recovery_at", "recovery_metadata", "last_heartbeat", "updated_at"])

            # Create integrity telemetry event
            IntegrityEvent.objects.create(
                attempt=attempt,
                event_type=IntegrityEvent.EventType.RECONNECTED,
                metadata={"recovery_number": attempt.recovery_count, "channel": "SELF_SERVICE_RECOVERY"},
            )

            answers_restored_count = attempt.question_snapshots.exclude(selected_option="").count()
            rem_seconds = attempt.get_remaining_seconds()

            # Persist structured RecoveryEvent
            RecoveryEvent.objects.create(
                attempt=attempt,
                recovery_type=RecoveryEvent.RecoveryType.STUDENT_SELF_SERVICE,
                session_key=request.session.session_key or "",
                ip_address=request.META.get("REMOTE_ADDR") or None,
                user_agent=request.META.get("HTTP_USER_AGENT", "")[:255],
                timer_remaining_seconds=rem_seconds,
                answers_restored_count=answers_restored_count,
            )

            token = generate_candidate_token(str(candidate.id), str(attempt.id))

        cand_dept = candidate.department_ref.name if candidate.department_ref else (candidate.department or "")
        return Response({
            "message": "Attempt successfully recovered.",
            "attempt_id": str(attempt.id),
            "state": attempt.state,
            "recovery_count": attempt.recovery_count,
            "max_self_recoveries": allowed_recoveries,
            "remaining_recoveries": max(0, allowed_recoveries - attempt.recovery_count),
            "remaining_seconds": rem_seconds,
            "answers_restored_count": answers_restored_count,
            "token": token,
            "candidate": {
                "id": str(candidate.id),
                "full_name": candidate.full_name,
                "register_number": candidate.register_number,
                "college": (candidate.college_ref.name if candidate.college_ref else candidate.college) or "",
                "department": cand_dept,
                "section": candidate.section_ref.name if candidate.section_ref else "",
                "year_of_study": candidate.year_of_study,
            },
            "assessment": {
                "id": str(attempt.assessment.id) if attempt.assessment else None,
                "code": attempt.assessment.code if attempt.assessment else "CSL",
                "title": attempt.assessment.title if attempt.assessment else (attempt.config.title if attempt.config else ""),
                "duration_minutes": attempt.assessment.duration_minutes if attempt.assessment else (attempt.config.duration_minutes if attempt.config else 60),
                "total_marks": attempt.snapshot_total_marks,
                "delivery_mode": attempt.assessment.delivery_mode if attempt.assessment else "MCQ",
                "remaining_seconds": rem_seconds,
            },
        })


class DriveLinkCandidateView(APIView):
    """
    Allows existing registered candidates (either authenticated via candidate session token
    or verified via registration number + email/phone) to link their profile to a Drive
    without creating duplicate candidate records or re-entering registration forms.
    """
    permission_classes = [AllowAny]

    def post(self, request):
        drive_code = (request.data.get("drive_code") or "").strip()
        access_code = (request.data.get("access_code") or "").strip()
        invite_token = (request.data.get("invite_token") or "").strip()
        reg_number = (request.data.get("register_number") or "").strip().upper()
        verification_factor = (request.data.get("verification_factor") or "").strip().lower()
        candidate_token = (request.data.get("token") or "").strip()

        # 1. Resolve Candidate
        candidate = None
        auth_header = request.headers.get("Authorization", "")
        token_to_check = candidate_token
        if auth_header.startswith("Bearer "):
            token_to_check = auth_header.split(" ", 1)[1].strip()
        elif "X-Assessment-Token" in request.headers:
            token_to_check = request.headers["X-Assessment-Token"].strip()

        if token_to_check:
            try:
                data = decode_candidate_token(token_to_check)
                candidate_id = data.get("candidate_id")
                candidate = Candidate.objects.filter(id=candidate_id, is_active=True).first()
            except Exception:
                pass

        if not candidate and reg_number and verification_factor:
            candidate = (
                Candidate.objects.filter(register_number__iexact=reg_number, email__iexact=verification_factor, is_active=True).first()
                or Candidate.objects.filter(register_number__iexact=reg_number, phone_number=verification_factor, is_active=True).first()
            )

        if not candidate:
            if reg_number:
                cand_inactive = Candidate.objects.filter(register_number__iexact=reg_number, is_active=False).first()
                if cand_inactive:
                    return Response(
                        {"detail": "Your candidate profile has been deactivated. Please contact your administrator."},
                        status=status.HTTP_403_FORBIDDEN,
                    )
                cand_exists = Candidate.objects.filter(register_number__iexact=reg_number).first()
                if cand_exists and verification_factor:
                    return Response(
                        {"detail": f"Verification factor does not match our records for register number '{reg_number}'."},
                        status=status.HTTP_401_UNAUTHORIZED,
                    )
            return Response(
                {"detail": "Candidate profile not recognized. Please sign in with your Register Number and registered Email/Mobile."},
                status=status.HTTP_401_UNAUTHORIZED,
            )

        # 2. Resolve Drive and Invitation
        target_drive = None
        invitation_obj = None

        if invite_token:
            invitation_obj = (
                DriveInvitation.objects.filter(token_hash=invite_token, is_active=True).first()
                or DriveInvitation.objects.filter(access_code__iexact=invite_token, is_active=True).first()
            )
            if not invitation_obj:
                return Response({"detail": "Invalid or inactive invitation token."}, status=status.HTTP_400_BAD_REQUEST)
            if not invitation_obj.is_valid():
                return Response({"detail": "This invitation has expired or reached its maximum usage limit."}, status=status.HTTP_400_BAD_REQUEST)
            target_drive = invitation_obj.drive

        if access_code and not target_drive:
            inv_by_code = DriveInvitation.objects.filter(access_code__iexact=access_code, is_active=True).first()
            if inv_by_code:
                if not inv_by_code.is_valid():
                    return Response({"detail": "This access code has expired or reached its maximum usage limit."}, status=status.HTTP_400_BAD_REQUEST)
                invitation_obj = inv_by_code
                target_drive = inv_by_code.drive
            else:
                from django.db.models import Q
                target_drive = Drive.objects.filter(Q(drive_code=access_code) | Q(code__iexact=access_code)).first()

        if drive_code and not target_drive:
            from django.db.models import Q
            target_drive = Drive.objects.filter(Q(drive_code=drive_code) | Q(code__iexact=drive_code)).first()

        if not target_drive:
            return Response({"detail": "Recruitment drive not found."}, status=status.HTTP_404_NOT_FOUND)

        # 3. Validate Drive Lifecycle
        now = timezone.now()
        if target_drive.registration_start and now < target_drive.registration_start:
            return Response({"detail": f"Registration for drive '{target_drive.name}' has not opened yet."}, status=status.HTTP_403_FORBIDDEN)
        if target_drive.registration_end and now > target_drive.registration_end:
            return Response({"detail": f"Registration for drive '{target_drive.name}' has closed."}, status=status.HTTP_403_FORBIDDEN)
        if target_drive.status in [Drive.Status.COMPLETED, Drive.Status.ARCHIVED]:
            return Response({"detail": f"Drive '{target_drive.name}' is no longer active."}, status=status.HTTP_403_FORBIDDEN)

        college_obj = candidate.college_ref
        if target_drive.eligible_colleges.exists():
            if not college_obj or not target_drive.eligible_colleges.filter(id=college_obj.id).exists():
                return Response({"detail": f"Your institution is not eligible for drive '{target_drive.name}'."}, status=status.HTTP_403_FORBIDDEN)

        if target_drive.visibility == Drive.Visibility.INVITE_ONLY and not invitation_obj:
            code_matched = (
                (access_code and (access_code == target_drive.drive_code or access_code.lower() == target_drive.code.lower()))
                or (drive_code and (drive_code == target_drive.drive_code or drive_code.lower() == target_drive.code.lower()))
            )
            if not code_matched:
                return Response({"detail": f"Drive '{target_drive.name}' is invite-only. A valid invitation link or access code is required."}, status=status.HTTP_403_FORBIDDEN)

        # 4. Atomically link Candidate to Drive and Drive Assessments
        with transaction.atomic():
            reg_source = DriveRegistration.Source.PUBLIC_URL
            if invitation_obj:
                reg_source = DriveRegistration.Source.INVITE_LINK if invite_token else DriveRegistration.Source.ACCESS_CODE
            drive_reg, created_reg = DriveRegistration.objects.get_or_create(
                drive=target_drive,
                candidate=candidate,
                defaults={"registration_source": reg_source, "registration_status": DriveRegistration.Status.REGISTERED},
            )
            if invitation_obj and created_reg:
                invitation_obj.usage_count += 1
                invitation_obj.save(update_fields=["usage_count"])

            for da in target_drive.drive_assessments.filter(registration_enabled=True).select_related("assessment"):
                a = da.assessment
                if not a.eligible_colleges.exists() or (college_obj and a.eligible_colleges.filter(id=college_obj.id).exists()):
                    a.eligible_candidates.add(candidate)

            token = generate_candidate_token(str(candidate.id))

        return Response({
            "success": True,
            "message": f"Successfully linked your account to {target_drive.name}.",
            "candidate_id": str(candidate.id),
            "full_name": candidate.full_name,
            "register_number": candidate.register_number,
            "college": (candidate.college_ref.name if candidate.college_ref else candidate.college) or "",
            "college_id": candidate.college_ref_id,
            "drive_id": str(target_drive.id),
            "drive_name": target_drive.name,
            "drive_code": target_drive.code,
            "eight_digit_code": target_drive.drive_code,
            "assessment_token": token,
        })


class CandidateRegisterView(APIView):
    """
    Step 1: Student opens assessment portal, enters academic & identity details.
    Selects from managed active Colleges. Enforces mandatory mobile phone number.
    Returns secure, signed assessment token for subsequent requests.
    """
    permission_classes = [AllowAny]
    throttle_classes = [CandidateAuthBurstThrottle, CandidateRegisterIdentityThrottle]

    def post(self, request):
        serializer = CandidateRegistrationSerializer(data=request.data)
        if not serializer.is_valid():
            return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)

        data = serializer.validated_data
        email = data["email"].strip().lower()
        college_id = data.get("college_id")
        college_name = data.get("college", "").strip()
        reg_no = data["register_number"].strip().upper()
        phone_no = data.get("phone_number", "").strip()
        drive_code = (data.get("drive_code") or "").strip()
        invite_token = (data.get("invite_token") or "").strip()
        access_code = (data.get("access_code") or "").strip()
        target_assessment_id = data.get("assessment_id")

        # Resolve College entity
        college_obj = None
        if college_id:
            college_obj = College.objects.exclude(is_active=False).filter(id=college_id).first()
            if not college_obj:
                college_obj = College.objects.filter(id=college_id).first()
            if not college_obj:
                return Response(
                    {"college_id": ["Selected institution is currently invalid."]},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            college_name = college_obj.name
        elif college_name:
            from .services import resolve_or_create_college
            college_obj = resolve_or_create_college(college_name, is_student_entry=True)
            if not college_obj:
                college_obj = (
                    College.objects.filter(name__iexact=college_name).first()
                    or College.objects.filter(code__iexact=college_name).first()
                )
            if college_obj:
                college_name = college_obj.name

        if not college_obj:
            return Response(
                {"college": ["Please select a college or institution from the list."]},
                status=status.HTTP_400_BAD_REQUEST,
            )

        if not college_obj.is_active:
            return Response(
                {"college_id": ["Selected institution is currently inactive."]},
                status=status.HTTP_400_BAD_REQUEST,
            )

        if not college_obj.departments.filter(is_active=True).exists():
            return Response(
                {"college_id": ["Selected institution is not ready for registration yet (no active departments configured)."]},
                status=status.HTTP_400_BAD_REQUEST,
            )

        # Resolve Department -> Section hierarchy safely
        department_id = data.get("department_id")
        section_id = data.get("section_id")
        raw_dept_name = (data.get("department") or "").strip()
        dept_obj = None
        sec_obj = None

        if department_id:
            dept_obj = Department.objects.filter(id=department_id, is_active=True).first()
            if not dept_obj or dept_obj.college_id != college_obj.id:
                return Response(
                    {"department_id": ["Selected department is invalid, inactive, or does not belong to your college."]},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            resolved_dept_name = dept_obj.name
        else:
            if college_obj.departments.filter(is_active=True).exists():
                return Response(
                    {"department_id": ["Please select a Department."]},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            resolved_dept_name = raw_dept_name or "General"

        if section_id:
            if not dept_obj:
                return Response(
                    {"section_id": ["Cannot select a section without selecting a valid department."]},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            sec_obj = CollegeSection.objects.filter(id=section_id, is_active=True).first()
            if not sec_obj or sec_obj.department_id != dept_obj.id:
                return Response(
                    {"section_id": ["Selected section is invalid, inactive, or does not belong to your department."]},
                    status=status.HTTP_400_BAD_REQUEST,
                )
        elif dept_obj and dept_obj.sections.filter(is_active=True).exists():
            return Response(
                {"section_id": ["Please select an active section for your department."]},
                status=status.HTTP_400_BAD_REQUEST,
            )

        target_drive = None
        invitation_obj = None

        if invite_token:
            invitation_obj = (
                DriveInvitation.objects.filter(token_hash=invite_token, is_active=True).first()
                or DriveInvitation.objects.filter(access_code__iexact=invite_token, is_active=True).first()
            )
            if not invitation_obj:
                return Response({"invite_token": ["Invalid or inactive invitation token."]}, status=status.HTTP_400_BAD_REQUEST)
            if not invitation_obj.is_valid():
                return Response({"invite_token": ["This invitation has expired or reached its maximum usage limit."]}, status=status.HTTP_400_BAD_REQUEST)
            target_drive = invitation_obj.drive

        if access_code:
            inv_by_code = DriveInvitation.objects.filter(access_code__iexact=access_code, is_active=True).first()
            if inv_by_code:
                if not inv_by_code.is_valid():
                    return Response({"access_code": ["This access code has expired or reached its maximum usage limit."]}, status=status.HTTP_400_BAD_REQUEST)
                invitation_obj = inv_by_code
                target_drive = inv_by_code.drive
            else:
                assessment_by_code = Assessment.objects.filter(access_code__iexact=access_code).first()
                if assessment_by_code:
                    target_assessment_id = str(assessment_by_code.id)
                else:
                    from django.db.models import Q
                    drive_by_access = Drive.objects.filter(Q(drive_code=access_code) | Q(code__iexact=access_code)).first()
                    if drive_by_access:
                        target_drive = drive_by_access

        if drive_code and not target_drive:
            from django.db.models import Q
            target_drive = Drive.objects.filter(Q(drive_code=drive_code) | Q(code__iexact=drive_code)).first()
            if not target_drive:
                return Response({"drive_code": [f"Drive with code '{drive_code}' not found."]}, status=status.HTTP_404_NOT_FOUND)

        if target_drive:
            now = timezone.now()
            if target_drive.registration_start and now < target_drive.registration_start:
                return Response({"detail": f"Registration for drive '{target_drive.name}' has not opened yet."}, status=status.HTTP_403_FORBIDDEN)
            if target_drive.registration_end and now > target_drive.registration_end:
                return Response({"detail": f"Registration for drive '{target_drive.name}' has closed."}, status=status.HTTP_403_FORBIDDEN)
            if target_drive.status in [Drive.Status.COMPLETED, Drive.Status.ARCHIVED]:
                return Response({"detail": f"Drive '{target_drive.name}' is no longer active."}, status=status.HTTP_403_FORBIDDEN)

            if target_drive.eligible_colleges.exists():
                if not college_obj or not target_drive.eligible_colleges.filter(id=college_obj.id).exists():
                    return Response({"college": [f"Your institution is not eligible for drive '{target_drive.name}'."]}, status=status.HTTP_403_FORBIDDEN)

            if target_drive.visibility == Drive.Visibility.INVITE_ONLY and not invitation_obj:
                code_matched = (
                    (access_code and (access_code == target_drive.drive_code or access_code.lower() == target_drive.code.lower()))
                    or (drive_code and (drive_code == target_drive.drive_code or drive_code.lower() == target_drive.code.lower()))
                )
                if not code_matched:
                    return Response({"detail": f"Drive '{target_drive.name}' is invite-only. A valid invitation link or access code is required."}, status=status.HTTP_403_FORBIDDEN)

        with transaction.atomic():
            from django.db.models import Q
            # Single locked lookup covering email, (college_ref, register_number), and register_number priority
            matched_candidates = list(
                Candidate.objects.select_for_update(of=("self",))
                .select_related("college_ref", "department_ref", "section_ref")
                .filter(Q(email=email) | Q(register_number=reg_no))
            )
            existing_candidate = next((c for c in matched_candidates if c.email == email), None)
            if not existing_candidate:
                existing_candidate = next(
                    (c for c in matched_candidates if c.college_ref_id == college_obj.id and c.register_number == reg_no),
                    None,
                )
            if not existing_candidate:
                existing_candidate = next((c for c in matched_candidates if c.register_number == reg_no), None)

            if existing_candidate:
                # Active candidate & institution check
                if not existing_candidate.is_active:
                    return Response(
                        {"detail": "Your candidate profile has been deactivated. Please contact your administrator."},
                        status=status.HTTP_403_FORBIDDEN,
                    )
                if college_obj and not college_obj.is_active:
                    return Response(
                        {"detail": f"Institutional registration for {college_obj.name} is currently suspended."},
                        status=status.HTTP_403_FORBIDDEN,
                    )

                existing_email = (existing_candidate.email or "").strip().lower()
                existing_reg = (existing_candidate.register_number or "").strip().upper()
                if (existing_email and existing_email != email) or (existing_reg and existing_reg != reg_no):
                    return Response(
                        {
                            "detail": "A candidate profile with this Register Number or Email already exists with different credentials. Please sign in with your matching Register Number and Registered Email Address."
                        },
                        status=status.HTTP_409_CONFLICT,
                    )

                # Keep candidate record updated idempotently
                if not existing_candidate.email:
                    existing_candidate.email = email
                if phone_no:
                    existing_candidate.phone_number = phone_no
                if dept_obj:
                    existing_candidate.department_ref = dept_obj
                    existing_candidate.department = dept_obj.name
                    existing_candidate.section_ref = sec_obj
                elif resolved_dept_name:
                    existing_candidate.department = resolved_dept_name
                    if sec_obj is None and existing_candidate.department_ref_id and existing_candidate.college_ref_id != college_obj.id:
                        existing_candidate.department_ref = None
                        existing_candidate.section_ref = None
                if data.get("year_of_study"):
                    existing_candidate.year_of_study = data.get("year_of_study")
                if data.get("full_name") and existing_candidate.full_name != data["full_name"]:
                    existing_candidate.full_name = data["full_name"]
                if existing_candidate.college_ref_id != college_obj.id:
                    existing_candidate.college_ref = college_obj
                    existing_candidate.college = college_obj.name
                existing_candidate.save()

                # Determine target assessment if specified or singular
                target_assessment = None
                target_assessment_id = data.get("assessment_id")
                if target_assessment_id:
                    target_assessment = Assessment.objects.filter(id=target_assessment_id).first()
                    if target_assessment:
                        has_colleges = target_assessment.eligible_colleges.exists()
                        has_candidates = target_assessment.eligible_candidates.exists()
                        is_directly_eligible = (
                            target_assessment.eligible_candidates.filter(id=existing_candidate.id).exists()
                            if has_candidates
                            else False
                        )
                        is_college_eligible = (
                            bool(college_obj and target_assessment.eligible_colleges.filter(id=college_obj.id).exists())
                            if has_colleges
                            else bool(target_drive and not has_colleges)
                        )
                        is_open_to_all = (not has_colleges) and (not has_candidates) and (not target_drive)
                        if not (is_directly_eligible or is_college_eligible or is_open_to_all):
                            return Response(
                                {"detail": f"You are not eligible for '{target_assessment.title}'."},
                                status=status.HTTP_400_BAD_REQUEST,
                            )
                if not target_assessment and college_obj:
                    open_assigned = college_obj.assigned_assessments.filter(status=Assessment.Status.OPEN)
                    if open_assigned.count() == 1:
                        target_assessment = open_assigned.first()

                if target_assessment:
                    from .models import AssessmentRegistration
                    AssessmentRegistration.objects.get_or_create(
                        assessment=target_assessment,
                        candidate=existing_candidate,
                        defaults={"drive": target_drive},
                    )

                # Check for active in-progress attempt
                attempt_qs = existing_candidate.attempts.all()
                if target_assessment:
                    active_attempt = attempt_qs.filter(
                        assessment=target_assessment,
                        state__in=[AssessmentAttempt.State.CREATED, AssessmentAttempt.State.IN_PROGRESS],
                    ).order_by("-created_at").first()
                else:
                    active_attempt = attempt_qs.filter(
                        state__in=[AssessmentAttempt.State.CREATED, AssessmentAttempt.State.IN_PROGRESS],
                    ).order_by("-created_at").first()

                if active_attempt and active_attempt.is_expired():
                    finalize_assessment_attempt(active_attempt, final_state=AssessmentAttempt.State.TIMED_OUT)
                    active_attempt = None

                # Check completed attempts against attempt limit
                if target_assessment:
                    completed_attempts = attempt_qs.filter(
                        assessment=target_assessment,
                        state__in=[
                            AssessmentAttempt.State.SUBMITTED,
                            AssessmentAttempt.State.TIMED_OUT,
                            AssessmentAttempt.State.FLAGGED_FOR_REVIEW,
                            AssessmentAttempt.State.AUTO_SUBMITTED,
                            AssessmentAttempt.State.COMPLETED_PENDING_MANUAL_EVALUATION,
                        ],
                    )
                    already_completed = completed_attempts.count() >= target_assessment.max_attempts
                    last_completed = completed_attempts.order_by("-created_at").first()
                else:
                    open_assigned = college_obj.assigned_assessments.filter(status=Assessment.Status.OPEN) if college_obj else Assessment.objects.none()
                    if open_assigned.exists():
                        eligible_for_any = False
                        for a in open_assigned:
                            done_count = attempt_qs.filter(
                                assessment=a,
                                state__in=[
                                    AssessmentAttempt.State.SUBMITTED,
                                    AssessmentAttempt.State.TIMED_OUT,
                                    AssessmentAttempt.State.FLAGGED_FOR_REVIEW,
                                    AssessmentAttempt.State.AUTO_SUBMITTED,
                                    AssessmentAttempt.State.COMPLETED_PENDING_MANUAL_EVALUATION,
                                ],
                            ).count()
                            if done_count < a.max_attempts:
                                eligible_for_any = True
                                break
                        already_completed = not eligible_for_any
                        last_completed = attempt_qs.filter(
                            state__in=[
                                AssessmentAttempt.State.SUBMITTED,
                                AssessmentAttempt.State.TIMED_OUT,
                                AssessmentAttempt.State.FLAGGED_FOR_REVIEW,
                            ]
                        ).order_by("-created_at").first()
                    else:
                        completed_attempts = attempt_qs.filter(
                            state__in=[
                                AssessmentAttempt.State.SUBMITTED,
                                AssessmentAttempt.State.TIMED_OUT,
                                AssessmentAttempt.State.FLAGGED_FOR_REVIEW,
                            ]
                        )
                        already_completed = completed_attempts.exists()
                        last_completed = completed_attempts.order_by("-created_at").first()

                if target_drive:
                    reg_source = DriveRegistration.Source.PUBLIC_URL
                    if invitation_obj:
                        reg_source = DriveRegistration.Source.INVITE_LINK if invite_token else DriveRegistration.Source.ACCESS_CODE
                    drive_reg, created_reg = DriveRegistration.objects.get_or_create(
                        drive=target_drive,
                        candidate=existing_candidate,
                        defaults={"registration_source": reg_source, "registration_status": DriveRegistration.Status.REGISTERED},
                    )
                    if invitation_obj and created_reg:
                        invitation_obj.usage_count += 1
                        invitation_obj.save(update_fields=["usage_count"])
                    for da in target_drive.drive_assessments.filter(registration_enabled=True).select_related("assessment"):
                        a = da.assessment
                        if not a.eligible_colleges.exists() or (college_obj and a.eligible_colleges.filter(id=college_obj.id).exists()):
                            a.eligible_candidates.add(existing_candidate)

                if active_attempt:
                    registration_status = "IN_PROGRESS"
                elif already_completed:
                    registration_status = "COMPLETED"
                else:
                    registration_status = "NOT_STARTED"

                token = generate_candidate_token(
                    str(existing_candidate.id),
                    str(active_attempt.id) if active_attempt else (str(last_completed.id) if (already_completed and last_completed) else None),
                )

                remaining_secs = 0
                if active_attempt and active_attempt.deadline:
                    remaining_secs = max(0, int((active_attempt.deadline - timezone.now()).total_seconds()))

                return Response(
                    {
                        "candidate_id": str(existing_candidate.id),
                        "assessment_token": token,
                        "full_name": existing_candidate.full_name,
                        "college": (existing_candidate.college_ref.name if existing_candidate.college_ref else existing_candidate.college) or "",
                        "college_id": existing_candidate.college_ref_id,
                        "department": (existing_candidate.department_ref.name if existing_candidate.department_ref else existing_candidate.department) or "",
                        "department_id": existing_candidate.department_ref_id,
                        "section": existing_candidate.section_ref.name if existing_candidate.section_ref else "",
                        "section_id": existing_candidate.section_ref_id,
                        "registration_status": registration_status,
                        "drive_id": str(target_drive.id) if target_drive else None,
                        "drive_name": target_drive.name if target_drive else None,
                        "drive_code": target_drive.code if target_drive else None,
                        "eight_digit_code": target_drive.drive_code if target_drive else None,
                        "is_active_attempt": bool(active_attempt),
                        "already_completed": already_completed and not bool(active_attempt),
                        "attempt_id": str(active_attempt.id if active_attempt else (last_completed.id if (already_completed and last_completed) else "")),
                        "attempt_state": active_attempt.state if active_attempt else (last_completed.state if (already_completed and last_completed) else ""),
                        "assessment_title": active_attempt.assessment.title if (active_attempt and active_attempt.assessment) else (last_completed.assessment.title if (already_completed and last_completed and last_completed.assessment) else "Assessment"),
                        "assessment_code": active_attempt.assessment.code if (active_attempt and active_attempt.assessment) else (last_completed.assessment.code if (already_completed and last_completed and last_completed.assessment) else "CSL"),
                        "remaining_seconds": remaining_secs,
                        "message": (
                            "Welcome back. Active session found."
                            if active_attempt
                            else ("Assessment already completed." if already_completed else "Registration verified. You may proceed to your assessment.")
                        ),
                    },
                    status=status.HTTP_200_OK,
                )
            else:
                target_assessment_id = data.get("assessment_id")
                if target_assessment_id:
                    target_assessment = Assessment.objects.filter(id=target_assessment_id).first()
                    if target_assessment:
                        has_colleges = target_assessment.eligible_colleges.exists()
                        has_candidates = target_assessment.eligible_candidates.exists()
                        is_college_eligible = (
                            bool(college_obj and target_assessment.eligible_colleges.filter(id=college_obj.id).exists())
                            if has_colleges
                            else False
                        )
                        is_open_to_all = (not has_colleges) and (not has_candidates)
                        # Check direct eligibility by reg_no or email for pre-assigned candidate
                        is_directly_eligible = (
                            target_assessment.eligible_candidates.filter(
                                models.Q(register_number=reg_no) | models.Q(email=email)
                            ).exists()
                            if has_candidates
                            else False
                        )
                        if not (is_directly_eligible or is_college_eligible or is_open_to_all):
                            return Response(
                                {"detail": f"You are not eligible for '{target_assessment.title}'."},
                                status=status.HTTP_400_BAD_REQUEST,
                            )

                candidate = Candidate.objects.create(
                    full_name=data["full_name"],
                    register_number=reg_no,
                    email=email,
                    college_ref=college_obj,
                    college=college_name,
                    department=resolved_dept_name,
                    department_ref=dept_obj,
                    section_ref=sec_obj,
                    year_of_study=data.get("year_of_study", "Final Year"),
                    phone_number=phone_no,
                    is_active=True,
                )

                if target_drive:
                    reg_source = DriveRegistration.Source.PUBLIC_URL
                    if invitation_obj:
                        reg_source = DriveRegistration.Source.INVITE_LINK if invite_token else DriveRegistration.Source.ACCESS_CODE
                    DriveRegistration.objects.create(
                        drive=target_drive,
                        candidate=candidate,
                        registration_source=reg_source,
                        registration_status=DriveRegistration.Status.REGISTERED,
                    )
                    if invitation_obj:
                        invitation_obj.usage_count += 1
                        invitation_obj.save(update_fields=["usage_count"])
                    for da in target_drive.drive_assessments.filter(registration_enabled=True).select_related("assessment"):
                        a = da.assessment
                        if not a.eligible_colleges.exists() or (college_obj and a.eligible_colleges.filter(id=college_obj.id).exists()):
                            a.eligible_candidates.add(candidate)

                target_assessment_id = data.get("assessment_id")
                if target_assessment_id:
                    target_assessment = Assessment.objects.filter(id=target_assessment_id).first()
                    if target_assessment:
                        from .models import AssessmentRegistration
                        AssessmentRegistration.objects.get_or_create(
                            assessment=target_assessment,
                            candidate=candidate,
                            defaults={"drive": target_drive},
                        )

        token = generate_candidate_token(str(candidate.id))

        return Response(
            {
                "candidate_id": str(candidate.id),
                "assessment_token": token,
                "full_name": candidate.full_name,
                "college": (candidate.college_ref.name if candidate.college_ref else candidate.college) or "",
                "college_id": candidate.college_ref_id,
                "department": (candidate.department_ref.name if candidate.department_ref else candidate.department) or "",
                "department_id": candidate.department_ref_id,
                "section": candidate.section_ref.name if candidate.section_ref else "",
                "section_id": candidate.section_ref_id,
                "drive_id": str(target_drive.id) if target_drive else None,
                "drive_name": target_drive.name if target_drive else None,
                "drive_code": target_drive.code if target_drive else None,
                "eight_digit_code": target_drive.drive_code if target_drive else None,
                "registration_status": "NEW_REGISTRATION",
                "is_active_attempt": False,
                "already_completed": False,
                "message": "Registration successful. You may proceed to your assessment.",
            },
            status=status.HTTP_201_CREATED,
        )


class PublicDriveDetailView(APIView):
    """
    Public metadata for a drive during registration.
    """
    permission_classes = [AllowAny]

    def get(self, request, code_or_id):
        import uuid
        from django.db.models import Q
        drive = Drive.objects.filter(Q(drive_code=code_or_id) | Q(code__iexact=code_or_id)).first()
        if not drive:
            try:
                uuid.UUID(str(code_or_id))
                drive = Drive.objects.filter(id=code_or_id).first()
            except (ValueError, TypeError):
                drive = None

        if not drive:
            return Response({"detail": "Drive not found."}, status=status.HTTP_404_NOT_FOUND)

        now = timezone.now()
        is_registration_open = True
        if drive.status not in [Drive.Status.ACTIVE, Drive.Status.UPCOMING]:
            is_registration_open = False
        if drive.registration_start and now < drive.registration_start:
            is_registration_open = False
        if drive.registration_end and now > drive.registration_end:
            is_registration_open = False

        assessments_list = []
        for da in drive.drive_assessments.filter(registration_enabled=True).select_related("assessment"):
            assessments_list.append({
                "id": str(da.assessment.id),
                "code": da.assessment.code,
                "title": da.assessment.title,
                "duration_minutes": da.assessment.duration_minutes,
                "total_marks": da.assessment.total_marks,
                "is_required": da.is_required,
                "delivery_mode": da.assessment.delivery_mode,
                "assessment_type": da.assessment.assessment_type,
            })

        eligible_colleges_list = [
            {"id": c.id, "name": c.name, "code": c.code}
            for c in drive.eligible_colleges.filter(is_active=True)
        ]

        return Response({
            "id": str(drive.id),
            "code": drive.code,
            "eight_digit_code": drive.drive_code,
            "name": drive.name,
            "description": drive.description,
            "status": drive.status,
            "visibility": drive.visibility,
            "start_date": drive.start_date.isoformat() if drive.start_date else None,
            "end_date": drive.end_date.isoformat() if drive.end_date else None,
            "registration_start": drive.registration_start.isoformat() if drive.registration_start else None,
            "registration_end": drive.registration_end.isoformat() if drive.registration_end else None,
            "is_registration_open": is_registration_open,
            "eligible_colleges": eligible_colleges_list,
            "assessments": assessments_list,
        })


class ResolveAccessCodeView(APIView):
    """
    Validates an invite access code or token and returns the corresponding Drive or Assessment.
    """
    permission_classes = [AllowAny]
    throttle_classes = [CandidateAuthBurstThrottle]

    def post(self, request):
        code = request.data.get("code", "").strip()
        if not code:
            return Response({"detail": "Access code or token is required."}, status=status.HTTP_400_BAD_REQUEST)

        # 1. Check DriveInvitation token or access code
        inv = (
            DriveInvitation.objects.filter(access_code__iexact=code, is_active=True).first()
            or DriveInvitation.objects.filter(token_hash=code, is_active=True).first()
        )
        if inv:
            if not inv.is_valid():
                return Response({"valid": False, "detail": "This invitation has expired or reached its maximum usage limit."}, status=status.HTTP_400_BAD_REQUEST)
            drive = inv.drive
            eligible_colleges = list(drive.eligible_colleges.values("id", "name", "code", "location"))
            return Response({
                "valid": True,
                "type": "DRIVE_INVITATION",
                "target_id": str(drive.id),
                "name": drive.name,
                "title": drive.name,
                "code": drive.code,
                "drive_id": str(drive.id),
                "drive_code": drive.code,
                "eight_digit_code": drive.drive_code,
                "drive_name": drive.name,
                "visibility": drive.visibility,
                "invite_token": inv.access_code or inv.token_hash,
                "eligible_colleges": eligible_colleges,
                "eligible_college_ids": [c["id"] for c in eligible_colleges],
                "message": f"Invitation verified for {drive.name}.",
            })

        # 2. Check Assessment access code
        assessment = Assessment.objects.filter(access_code__iexact=code).first()
        if assessment:
            eligible_colleges = list(assessment.eligible_colleges.values("id", "name", "code", "location"))
            return Response({
                "valid": True,
                "type": "ASSESSMENT",
                "target_id": str(assessment.id),
                "name": assessment.title,
                "title": assessment.title,
                "code": assessment.access_code or assessment.code,
                "assessment_id": str(assessment.id),
                "assessment_code": assessment.code,
                "assessment_title": assessment.title,
                "visibility": assessment.visibility,
                "eligible_colleges": eligible_colleges,
                "eligible_college_ids": [c["id"] for c in eligible_colleges],
                "message": f"Access code verified for '{assessment.title}'.",
            })

        # 3. Check Drive code directly (both 8-digit numeric code and alphanumeric code)
        from django.db.models import Q
        drive = Drive.objects.filter(Q(drive_code=code) | Q(code__iexact=code)).first()
        if drive:
            if drive.status in [Drive.Status.COMPLETED, Drive.Status.ARCHIVED]:
                return Response({"valid": False, "detail": f"Drive '{drive.name}' is no longer active."}, status=status.HTTP_403_FORBIDDEN)
            # An 8-digit access code or drive code directly authorizes entry to an invite-only drive
            if drive.visibility == Drive.Visibility.INVITE_ONLY and not (code == drive.drive_code or code.lower() == drive.code.lower()):
                return Response({"valid": False, "detail": "This drive is invite-only. A valid invitation token or access code is required."}, status=status.HTTP_403_FORBIDDEN)
            eligible_colleges = list(drive.eligible_colleges.values("id", "name", "code", "location"))
            return Response({
                "valid": True,
                "type": "DRIVE",
                "target_id": str(drive.id),
                "name": drive.name,
                "title": drive.name,
                "code": drive.code,
                "drive_id": str(drive.id),
                "drive_code": drive.code,
                "eight_digit_code": drive.drive_code,
                "drive_name": drive.name,
                "visibility": drive.visibility,
                "eligible_colleges": eligible_colleges,
                "eligible_college_ids": [c["id"] for c in eligible_colleges],
                "message": f"Drive verified: {drive.name}.",
            })

        return Response({"valid": False, "detail": "Invalid access code or token."}, status=status.HTTP_404_NOT_FOUND)


class StartAssessmentView(APIView):
    """
    Step 2: Start or resume assessment attempt.
    Requires CandidateAssessmentAuthentication token.
    Accepts optional assessment_id to target a specific independent assessment.
    Enforces Safe Exam Browser (SEB) requirement when enabled on assessment.
    Persists camera calibration and SEB verification status.
    """
    authentication_classes = [CandidateAssessmentAuthentication]
    permission_classes = [AllowAny]

    def post(self, request):
        view_started = time.perf_counter()
        candidate = get_authorized_candidate(request)
        if not candidate:
            return Response(
                {"detail": "Authentication required. Valid assessment token must be provided."},
                status=status.HTTP_401_UNAUTHORIZED,
            )

        assessment_id = request.data.get("assessment_id")
        assessment = None
        if assessment_id:
            assessment = (
                Assessment.objects.annotate(
                    has_pool_questions=Exists(
                        Assessment.questions.through.objects.filter(assessment_id=OuterRef("pk"))
                    )
                )
                .prefetch_related(
                    "eligible_colleges",
                    "section_allocations__section",
                )
                .filter(id=assessment_id)
                .first()
            )
            if not assessment:
                return Response(
                    {"detail": f"Assessment '{assessment_id}' not found."},
                    status=status.HTTP_404_NOT_FOUND,
                )

        # Enforce Safe Exam Browser (SEB) if required
        if assessment and assessment.is_seb_required:
            seb_header = (
                request.headers.get("X-SafeExamBrowser-RequestHash")
                or request.META.get("HTTP_X_SAFEEXAMBROWSER_REQUESTHASH")
            )
            user_agent = request.META.get("HTTP_USER_AGENT", "")
            bek_received = (
                request.headers.get("X-SafeExamBrowser-BrowserExamKey")
                or request.META.get("HTTP_X_SAFEEXAMBROWSER_BROWSEREXAMKEY")
                or request.data.get("browser_exam_key")
            )
            is_seb_client = bool(seb_header) or ("SEB" in user_agent.upper()) or ("SAFEEXAMBROWSER" in user_agent.upper())
            if not is_seb_client:
                return Response(
                    {
                        "detail": "This assessment is protected and requires Safe Exam Browser (SEB). Please launch via SEB.",
                        "is_seb_required": True,
                        "seb_config_url": f"/api/assessment/{assessment.id}/seb-config/",
                    },
                    status=status.HTTP_403_FORBIDDEN,
                )
            if assessment.seb_browser_exam_key and bek_received:
                if bek_received.strip() != assessment.seb_browser_exam_key.strip():
                    return Response(
                        {
                            "detail": "Invalid Safe Exam Browser Exam Key. The configuration file being used does not match the official exam key for this assessment.",
                            "is_seb_required": True,
                        },
                        status=status.HTTP_403_FORBIDDEN,
                    )

        config = get_or_create_default_config()
        lookup_ms = (time.perf_counter() - view_started) * 1000.0

        try:
            service_started = time.perf_counter()
            attempt = start_assessment_for_candidate(candidate, assessment=assessment, config=config)
            service_ms = (time.perf_counter() - service_started) * 1000.0

            # Update calibration, bypass, and SEB verification
            update_fields = []
            if assessment and assessment.is_seb_required:
                attempt.is_seb_verified = True
                update_fields.append("is_seb_verified")

            # Check admin camera bypass if grant_id provided
            grant_id = request.data.get("bypass_grant_id") or request.data.get("grant_id")
            if grant_id:
                bypass_grant = AdminAccessGrant.objects.filter(
                    id=grant_id,
                    candidate=candidate,
                    grant_type="CAMERA_BYPASS",
                    is_used=False
                ).first()
                if bypass_grant:
                    attempt.camera_calibrated = True
                    update_fields.append("camera_calibrated")
                    bypass_grant.is_used = True
                    bypass_grant.used_at = timezone.now()
                    bypass_grant.save(update_fields=["is_used", "used_at"])
            else:
                if request.data.get("camera_calibrated") is not None:
                    attempt.camera_calibrated = bool(request.data.get("camera_calibrated"))
                    update_fields.append("camera_calibrated")
                if request.data.get("camera_calibration_data"):
                    attempt.camera_calibration_data = request.data.get("camera_calibration_data")
                    update_fields.append("camera_calibration_data")

            if update_fields:
                attempt.save(update_fields=list(set(update_fields)))

            token = generate_candidate_token(str(candidate.id), str(attempt.id))

            prep_started = time.perf_counter()
            if not (
                hasattr(attempt, "_prefetched_objects_cache")
                and "question_snapshots" in attempt._prefetched_objects_cache
            ):
                attempt = (
                    AssessmentAttempt.objects.select_related("candidate", "assessment", "config")
                    .prefetch_related(
                        "question_snapshots__question",
                        "assessment__section_allocations__section",
                    )
                    .get(pk=attempt.pk)
                )
            prep_ms = (time.perf_counter() - prep_started) * 1000.0

            serializer_started = time.perf_counter()
            serializer = AssessmentAttemptDetailSerializer(attempt)
            res_data = dict(serializer.data)
            serializer_ms = (time.perf_counter() - serializer_started) * 1000.0
            total_ms = (time.perf_counter() - view_started) * 1000.0

            logger.info(
                "ASSESSMENT_START_TIMING lookup_ms=%.1f service_ms=%.1f prep_ms=%.1f serializer_ms=%.1f total_ms=%.1f attempt_id=%s",
                lookup_ms,
                service_ms,
                prep_ms,
                serializer_ms,
                total_ms,
                attempt.id,
            )

            res_data["assessment_token"] = token
            return Response(res_data, status=status.HTTP_200_OK)
        
        except ValidationError as e:
            detail_msg = getattr(e, "detail", str(e))
            if isinstance(detail_msg, dict):
                return Response(detail_msg, status=status.HTTP_400_BAD_REQUEST)
            return Response({"detail": str(detail_msg)}, status=status.HTTP_400_BAD_REQUEST)
        except Exception as e:
            logger.exception(f"Unexpected assessment generation failure for candidate {candidate.id}: {e}")
            detail_msg = getattr(e, "detail", None)
            if detail_msg:
                if isinstance(detail_msg, dict):
                    return Response(detail_msg, status=status.HTTP_400_BAD_REQUEST)
                return Response({"detail": str(detail_msg)}, status=status.HTTP_400_BAD_REQUEST)
            return Response(
                {"detail": "Assessment generation could not be completed. Please contact your administrator."},
                status=status.HTTP_400_BAD_REQUEST,
            )


class AttemptStateView(APIView):
    """
    Step 3: Retrieve current active attempt (for reconnect / page refresh).
    Strict ownership check.
    """
    authentication_classes = [CandidateAssessmentAuthentication]
    permission_classes = [AllowAny]

    def get(self, request, attempt_id):
        attempt = get_object_or_404(
            AssessmentAttempt.objects.select_related(
                "candidate", "candidate__college_ref", "assessment", "config"
            ).prefetch_related(
                "question_snapshots__question__programming_details",
                "assessment__section_allocations__section",
            ),
            id=attempt_id,
        )
        if not verify_attempt_ownership(request, attempt):
            return Response({"detail": "Access forbidden: you do not own this attempt."}, status=status.HTTP_403_FORBIDDEN)

        # If attempt was paused, resume it upon reconnection
        if attempt.state == AssessmentAttempt.State.IN_PROGRESS and attempt.is_paused:
            credited = attempt.resume_attempt()
            if credited > 0:
                IntegrityEvent.objects.create(
                    attempt=attempt,
                    event_type=IntegrityEvent.EventType.RECONNECTED,
                    metadata={"credited_seconds": credited, "source": "ATTEMPT_STATE_RECONNECT"},
                )

        # Check timeout server-side
        if attempt.state == AssessmentAttempt.State.IN_PROGRESS and attempt.is_expired():
            attempt = finalize_assessment_attempt(attempt, final_state=AssessmentAttempt.State.TIMED_OUT)

        serializer = AssessmentAttemptDetailSerializer(attempt)
        return Response(serializer.data, status=status.HTTP_200_OK)


class SaveAnswerView(APIView):
    """
    Step 4: Save individual MCQ answer. Validates deadline server-side with strict ownership.
    """
    authentication_classes = [CandidateAssessmentAuthentication]
    permission_classes = [AllowAny]

    def post(self, request, attempt_id):
        serializer = AnswerSaveSerializer(data=request.data)
        if not serializer.is_valid():
            return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)

        q_order = serializer.validated_data["question_order"]
        sel_opt = serializer.validated_data.get("selected_option", "")

        snapshot = save_candidate_answer(attempt_id, q_order, sel_opt, request=request)
        return Response(
            {
                "question_order": snapshot.question_order,
                "selected_option": snapshot.selected_option,
                "saved_at": snapshot.answered_at,
                "status": "saved",
            },
            status=status.HTTP_200_OK,
        )


class AttemptHeartbeatView(APIView):
    """
    Heartbeat and connection health monitor for active candidate attempts.
    - Synchronizes authoritative server timer
    - Resumes paused timer upon reconnect
    - Gracefully pauses timer if explicit disconnect reported
    - Enforces timeout server-side
    - Avoids exclusive row locks on routine steady-state heartbeats
    """
    authentication_classes = [CandidateAssessmentAuthentication]
    permission_classes = [AllowAny]

    def post(self, request, attempt_id):
        attempt = (
            AssessmentAttempt.objects.only(
                "id",
                "candidate_id",
                "state",
                "deadline",
                "is_paused",
                "paused_at",
                "total_paused_seconds",
                "max_disconnection_grace_seconds",
                "last_heartbeat",
            )
            .filter(id=attempt_id)
            .first()
        )
        if not attempt:
            return Response({"detail": "Attempt not found."}, status=status.HTTP_404_NOT_FOUND)

        if not verify_attempt_ownership(request, attempt):
            return Response({"detail": "Access forbidden: you do not own this attempt."}, status=status.HTTP_403_FORBIDDEN)

        now = timezone.now()
        action = (request.data.get("action") or "").lower()

        if attempt.state in AssessmentAttempt.TERMINAL_STATES:
            return Response(
                {
                    "status": "finalized",
                    "attempt_id": str(attempt.id),
                    "state": attempt.state,
                    "remaining_seconds": 0,
                    "server_time": now.isoformat(),
                    "is_paused": False,
                },
                status=status.HTTP_200_OK,
            )

        # Fast-path non-locking update for routine steady-state heartbeats
        if not attempt.is_paused and action != "pause" and not attempt.is_expired():
            updated = AssessmentAttempt.objects.filter(
                id=attempt_id,
                state=attempt.state,
                is_paused=False,
            ).update(last_heartbeat=now, updated_at=now)
            if updated:
                return Response(
                    {
                        "status": "ok",
                        "attempt_id": str(attempt.id),
                        "state": attempt.state,
                        "remaining_seconds": attempt.get_remaining_seconds(),
                        "server_time": now.isoformat(),
                        "is_paused": False,
                        "total_paused_seconds": attempt.total_paused_seconds,
                        "max_disconnection_grace_seconds": attempt.max_disconnection_grace_seconds,
                        "deadline": attempt.deadline.isoformat() if attempt.deadline else None,
                    },
                    status=status.HTTP_200_OK,
                )

        # Stateful pause / resume / expiration transitions acquire row lock atomically
        with transaction.atomic():
            attempt = (
                AssessmentAttempt.objects.select_for_update(of=("self",))
                .select_related("assessment", "config")
                .filter(id=attempt_id)
                .first()
            )
            if not attempt:
                return Response({"detail": "Attempt not found."}, status=status.HTTP_404_NOT_FOUND)

            if attempt.state in AssessmentAttempt.TERMINAL_STATES:
                return Response(
                    {
                        "status": "finalized",
                        "attempt_id": str(attempt.id),
                        "state": attempt.state,
                        "remaining_seconds": 0,
                        "server_time": now.isoformat(),
                        "is_paused": False,
                    },
                    status=status.HTTP_200_OK,
                )

            if attempt.is_expired():
                attempt = finalize_assessment_attempt(attempt, final_state=AssessmentAttempt.State.TIMED_OUT)
                return Response(
                    {
                        "status": "expired",
                        "attempt_id": str(attempt.id),
                        "state": attempt.state,
                        "remaining_seconds": 0,
                        "server_time": now.isoformat(),
                        "is_paused": False,
                    },
                    status=status.HTTP_200_OK,
                )

            if action == "pause":
                if not attempt.is_paused:
                    attempt.pause_attempt(at_time=now)
                    IntegrityEvent.objects.create(
                        attempt=attempt,
                        event_type=IntegrityEvent.EventType.TAB_HIDDEN,
                        metadata={"reason": "CLIENT_OFFLINE_PAUSE", "paused_at": now.isoformat()},
                    )
            else:
                if attempt.is_paused:
                    credited = attempt.resume_attempt(at_time=now)
                    if credited > 0:
                        IntegrityEvent.objects.create(
                            attempt=attempt,
                            event_type=IntegrityEvent.EventType.RECONNECTED,
                            metadata={"credited_seconds": credited, "source": "HEARTBEAT_RESUME"},
                        )
                else:
                    attempt.last_heartbeat = now
                    attempt.save(update_fields=["last_heartbeat", "updated_at"])

            return Response(
                {
                    "status": "ok",
                    "attempt_id": str(attempt.id),
                    "state": attempt.state,
                    "remaining_seconds": attempt.get_remaining_seconds(),
                    "server_time": now.isoformat(),
                    "is_paused": attempt.is_paused,
                    "total_paused_seconds": attempt.total_paused_seconds,
                    "max_disconnection_grace_seconds": attempt.max_disconnection_grace_seconds,
                    "deadline": attempt.deadline.isoformat() if attempt.deadline else None,
                },
                status=status.HTTP_200_OK,
            )


class SyncAnswersView(APIView):
    """
    Batch answer synchronization for network recovery.
    Applies multiple locally persisted answers idempotently within a single transaction.
    """
    authentication_classes = [CandidateAssessmentAuthentication]
    permission_classes = [AllowAny]

    def post(self, request, attempt_id):
        attempt = get_object_or_404(AssessmentAttempt, id=attempt_id)
        if not verify_attempt_ownership(request, attempt):
            return Response({"detail": "Access forbidden: you do not own this attempt."}, status=status.HTTP_403_FORBIDDEN)

        if attempt.state != AssessmentAttempt.State.IN_PROGRESS:
            return Response({"detail": f"Attempt is not active (state: {attempt.state})."}, status=status.HTTP_400_BAD_REQUEST)

        if attempt.assessment and attempt.assessment.delivery_mode == Assessment.DeliveryMode.PDF_CODING:
            return Response(
                {"detail": "Digital answer synchronization is not supported for PDF Coding Assessments. Answers must be written on paper."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        if attempt.is_expired():
            finalize_assessment_attempt(attempt, final_state=AssessmentAttempt.State.TIMED_OUT)
            return Response({"detail": "Assessment time has expired."}, status=status.HTTP_400_BAD_REQUEST)

        answers = request.data.get("answers", [])
        if not isinstance(answers, list):
            return Response({"detail": "Answers must be a list."}, status=status.HTTP_400_BAD_REQUEST)

        synced_orders = []
        now = timezone.now()

        with transaction.atomic():
            locked_attempt = (
                AssessmentAttempt.objects.select_for_update(of=("self",))
                .only("id", "state")
                .filter(id=attempt.id)
                .first()
            )
            if not locked_attempt or locked_attempt.state != AssessmentAttempt.State.IN_PROGRESS:
                return Response({"detail": "Attempt is no longer active."}, status=status.HTTP_400_BAD_REQUEST)

            snapshots = {s.question_order: s for s in locked_attempt.question_snapshots.select_for_update().all()}
            dirty_snapshots = []
            for item in answers:
                if not isinstance(item, dict):
                    continue
                q_order = item.get("question_order")
                sel_opt = (item.get("selected_option") or "").strip().upper()
                if q_order in snapshots and sel_opt in ("", "A", "B", "C", "D"):
                    snap = snapshots[q_order]
                    snap.selected_option = sel_opt
                    snap.answered_at = now
                    snap.updated_at = now
                    dirty_snapshots.append(snap)
                    synced_orders.append(q_order)
            if dirty_snapshots:
                AttemptQuestionSnapshot.objects.bulk_update(
                    dirty_snapshots,
                    ["selected_option", "answered_at", "updated_at"],
                )

        return Response(
            {
                "status": "synced",
                "synced_count": len(synced_orders),
                "synced_orders": synced_orders,
            },
            status=status.HTTP_200_OK,
        )


class RecordIntegrityEventView(APIView):
    """
    Step 5: Record tab switch, full-screen toggle, reconnect integrity events.
    Enforces the tab switch limit (default 2 warnings; 3rd switch auto-submits).
    Supports event_id deduplication for network idempotency.
    """
    authentication_classes = [CandidateAssessmentAuthentication]
    permission_classes = [AllowAny]

    def post(self, request, attempt_id):
        serializer = IntegrityEventSerializer(data=request.data)
        if not serializer.is_valid():
            return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)

        ev_type = serializer.validated_data["event_type"]
        event_id = serializer.validated_data.get("event_id", "").strip()
        client_ts = serializer.validated_data.get("client_timestamp")
        metadata = serializer.validated_data.get("metadata", {})

        with transaction.atomic():
            attempt = (
                AssessmentAttempt.objects.select_for_update(of=("self",))
                .select_related("assessment", "config")
                .filter(id=attempt_id)
                .first()
            )
            if not attempt:
                return Response({"detail": "Attempt not found."}, status=status.HTTP_404_NOT_FOUND)

            if not verify_attempt_ownership(request, attempt):
                return Response(
                    {"detail": "Access forbidden: you do not own this attempt."},
                    status=status.HTTP_403_FORBIDDEN,
                )

            if is_simulation_or_admin_subject(request, attempt):
                return Response(
                    {
                        "status": "simulation_ignored",
                        "event_type": ev_type,
                        "tab_switches": attempt.tab_switch_count,
                        "max_switches": attempt.snapshot_tab_switch_limit,
                        "remaining_switches": attempt.snapshot_tab_switch_limit,
                        "is_finalized": False,
                    },
                    status=status.HTTP_200_OK,
                )

            allowed = (
                attempt.assessment.max_tab_switches_warning
                if attempt.assessment
                else (attempt.config.max_tab_switches_warning if attempt.config else 2)
            )
            auto_submit = (
                attempt.assessment.auto_submit_on_tab_limit
                if attempt.assessment
                else (attempt.config.auto_submit_on_tab_limit if attempt.config else True)
            )

            # Flood protection: check how many events were recorded in last 60 seconds
            from datetime import timedelta
            one_minute_ago = timezone.now() - timedelta(seconds=60)
            if IntegrityEvent.objects.filter(attempt=attempt, server_timestamp__gte=one_minute_ago).count() >= 30:
                return Response(
                    {"status": "rate_limited", "detail": "Integrity event rate limit exceeded."},
                    status=status.HTTP_429_TOO_MANY_REQUESTS,
                )

            # If attempt is already in a terminal state, return current status
            if attempt.state in AssessmentAttempt.TERMINAL_STATES:
                return Response(
                    {
                        "status": "already_finalized",
                        "event_type": ev_type,
                        "tab_switches": attempt.tab_switch_count,
                        "max_switches": allowed,
                        "remaining_switches": max(0, allowed - attempt.tab_switch_count),
                        "is_finalized": True,
                        "state": attempt.state,
                        "flag_reason": attempt.flag_reason,
                    },
                    status=status.HTTP_200_OK,
                )

            # Deduplication: Check if this event_id was already recorded
            if event_id and IntegrityEvent.objects.filter(attempt=attempt, event_id=event_id).exists():
                return Response(
                    {
                        "status": "duplicate_ignored",
                        "event_type": ev_type,
                        "tab_switches": attempt.tab_switch_count,
                        "max_switches": allowed,
                        "remaining_switches": max(0, allowed - attempt.tab_switch_count),
                        "is_finalized": False,
                        "state": attempt.state,
                        "flag_reason": attempt.flag_reason,
                    },
                    status=status.HTTP_200_OK,
                )

            is_consecutive_hidden = False
            if ev_type == IntegrityEvent.EventType.TAB_HIDDEN:
                last_vis = (
                    IntegrityEvent.objects.filter(
                        attempt=attempt,
                        event_type__in=[
                            IntegrityEvent.EventType.TAB_HIDDEN,
                            IntegrityEvent.EventType.TAB_VISIBLE,
                        ],
                    )
                    .order_by("-server_timestamp", "-id")
                    .first()
                )
                if last_vis and last_vis.event_type == IntegrityEvent.EventType.TAB_HIDDEN:
                    is_consecutive_hidden = True

                if not is_consecutive_hidden:
                    attempt.tab_switch_count += 1

                    if auto_submit and attempt.tab_switch_count > allowed:
                        attempt.is_flagged = True
                        attempt.flag_reason = (
                            f"TAB_SWITCH_LIMIT_EXCEEDED: Exceeded permitted tab switches "
                            f"({attempt.tab_switch_count} switches recorded, limit is {allowed})"
                        )

                    attempt.save(
                        update_fields=[
                            "tab_switch_count",
                            "is_flagged",
                            "flag_reason",
                            "updated_at",
                        ]
                    )

                    if auto_submit and attempt.tab_switch_count > allowed:
                        attempt = finalize_assessment_attempt(
                            attempt, final_state=AssessmentAttempt.State.FLAGGED_FOR_REVIEW
                        )

            elif ev_type == IntegrityEvent.EventType.FULLSCREEN_EXIT:
                attempt.fullscreen_exit_count += 1
                attempt.save(update_fields=["fullscreen_exit_count", "updated_at"])

            IntegrityEvent.objects.create(
                attempt=attempt,
                event_type=ev_type,
                event_id=event_id,
                client_timestamp=client_ts,
                metadata=metadata,
            )

            is_final = attempt.state in [
                AssessmentAttempt.State.SUBMITTED,
                AssessmentAttempt.State.COMPLETED_PENDING_MANUAL_EVALUATION,
                AssessmentAttempt.State.TIMED_OUT,
                AssessmentAttempt.State.FLAGGED_FOR_REVIEW,
            ]

            return Response(
                {
                    "status": "recorded",
                    "event_type": ev_type,
                    "tab_switches": attempt.tab_switch_count,
                    "max_switches": allowed,
                    "remaining_switches": max(0, allowed - attempt.tab_switch_count),
                    "is_finalized": is_final,
                    "state": attempt.state,
                    "flag_reason": attempt.flag_reason,
                },
                status=status.HTTP_200_OK,
            )


class FinalizeAssessmentView(APIView):
    """
    Step 6: Finalize assessment and calculate scores. Strict ownership check.
    """
    authentication_classes = [CandidateAssessmentAuthentication, SessionAuthentication, BasicAuthentication]
    permission_classes = [AllowAny]

    def post(self, request, attempt_id):
        finalized_attempt = finalize_assessment_attempt(attempt_id, request=request)
        serializer = AssessmentResultSerializer(finalized_attempt, context={"request": request})
        return Response(serializer.data, status=status.HTTP_200_OK)


class AssessmentResultView(APIView):
    """
    Step 7: View finalized result. Strict ownership check.
    """
    authentication_classes = [CandidateAssessmentAuthentication, SessionAuthentication, BasicAuthentication]
    permission_classes = [AllowAny]

    def get(self, request, attempt_id):
        attempt = get_object_or_404(AssessmentAttempt, id=attempt_id)
        if not verify_attempt_ownership(request, attempt, allow_staff=True):
            return Response({"detail": "Access forbidden: you do not own this attempt."}, status=status.HTTP_403_FORBIDDEN)

        if attempt.state in [AssessmentAttempt.State.CREATED, AssessmentAttempt.State.IN_PROGRESS]:
            if attempt.is_expired():
                finalize_assessment_attempt(attempt, final_state=AssessmentAttempt.State.TIMED_OUT)
            else:
                return Response(
                    {"detail": "Assessment attempt is still in progress."},
                    status=status.HTTP_400_BAD_REQUEST,
                )

        serializer = AssessmentResultSerializer(attempt, context={"request": request})
        return Response(serializer.data, status=status.HTTP_200_OK)


class QuestionBankSummaryView(APIView):
    """
    Admin-only operational view for Question Bank metrics.
    Provides accurate counts of active, inactive, aptitude, coding, and category breakdowns.
    """
    permission_classes = [IsAdminUser]

    def get(self, request):
        total = QuestionBank.objects.count()
        active = QuestionBank.objects.filter(is_active=True).count()
        inactive = total - active
        aptitude_active = QuestionBank.objects.filter(section_type=QuestionBank.SectionType.APTITUDE, is_active=True).count()
        coding_active = QuestionBank.objects.filter(section_type=QuestionBank.SectionType.CODING, is_active=True).count()

        config = get_or_create_default_config()

        # Dynamic section breakdown
        from django.db.models import Q
        sections_summary = []
        for sec in AssessmentSection.objects.filter(is_active=True).order_by("order", "name"):
            sec_cnt = QuestionBank.objects.filter(
                Q(section=sec) | Q(section_type__iexact=sec.code) | Q(section_type__iexact=sec.name),
                is_active=True,
            ).distinct().count()
            sections_summary.append({
                "id": sec.id,
                "name": sec.name,
                "code": sec.code,
                "active_questions": sec_cnt,
            })

        return Response({
            "total_questions": total,
            "active_questions": active,
            "inactive_questions": inactive,
            "aptitude_active": aptitude_active,
            "coding_active": coding_active,
            "aptitude_required": config.aptitude_count,
            "coding_required": config.coding_count,
            "is_sufficient": (aptitude_active >= config.aptitude_count and coding_active >= config.coding_count),
            "sections": sections_summary,
        })


class CandidateAttemptPdfDownloadView(APIView):
    """
    Candidate endpoint to stream the assessment question paper PDF.
    Requires CandidateAssessmentAuthentication token or active session.
    Strictly verifies:
    1. Candidate is authenticated
    2. Attempt belongs to the candidate
    3. Assessment delivery_mode is PDF_CODING
    4. Attempt is not expired (auto-times out if expired)
    """
    authentication_classes = [CandidateAssessmentAuthentication, SessionAuthentication, BasicAuthentication]
    permission_classes = [AllowAny]

    def get(self, request, attempt_id):
        attempt = get_object_or_404(
            AssessmentAttempt.objects.select_related("candidate", "assessment"),
            id=attempt_id,
        )

        if not verify_attempt_ownership(request, attempt):
            return Response(
                {"detail": "Access forbidden: you do not own this attempt."},
                status=status.HTTP_403_FORBIDDEN,
            )

        is_pdf_mode = (
            attempt.assessment
            and (
                attempt.assessment.delivery_mode == Assessment.DeliveryMode.PDF_CODING
                or (hasattr(attempt.assessment, "pdf_document") and bool(attempt.assessment.pdf_document))
            )
        )
        if not is_pdf_mode:
            return Response(
                {"detail": "PDF question paper is only available for PDF Coding Assessments."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        # Check timeout server-side
        if attempt.state == AssessmentAttempt.State.IN_PROGRESS and attempt.is_expired():
            finalize_assessment_attempt(attempt, final_state=AssessmentAttempt.State.TIMED_OUT)
            return Response(
                {"detail": "Your assessment attempt has expired."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        if not hasattr(attempt.assessment, "pdf_document") or not attempt.assessment.pdf_document:
            return Response(
                {"detail": "The assessment question paper PDF is currently unavailable. Please contact your test administrator."},
                status=status.HTTP_404_NOT_FOUND,
            )

        pdf_doc = attempt.assessment.pdf_document
        pdf_bytes = pdf_doc.get_file_bytes()
        if not pdf_bytes:
            return Response(
                {"detail": "The question paper PDF content could not be retrieved from storage."},
                status=status.HTTP_500_INTERNAL_SERVER_ERROR,
            )

        resp = HttpResponse(pdf_bytes, content_type="application/pdf")
        resp["Content-Disposition"] = f'inline; filename="{pdf_doc.original_filename}"'
        resp["Content-Length"] = len(pdf_bytes)
        resp["X-Content-Type-Options"] = "nosniff"
        resp["Cache-Control"] = "private, no-cache, no-store, must-revalidate"
        return resp


class StudentInstitutionRequestView(APIView):
    """
    Allows candidates to submit an institution enrollment request if their college
    is not yet present in the platform's College Directory.
    Preserves directory integrity without automatically injecting unverified entities.
    """
    permission_classes = [AllowAny]
    throttle_classes = [CandidateAuthBurstThrottle]

    def post(self, request):
        institution_name = (request.data.get("institution_name") or "").strip()
        student_email = (request.data.get("email") or "").strip().lower()
        city = (request.data.get("city") or "").strip()
        state_name = (request.data.get("state") or "").strip()

        if not institution_name:
            return Response(
                {"institution_name": ["Institution name is required."]},
                status=status.HTTP_400_BAD_REQUEST,
            )

        # Check for duplicate recent request
        existing_request = AssessmentAuditLog.objects.filter(
            entity_type="COLLEGE_REQUEST",
            details__institution_name__iexact=institution_name,
        )
        if student_email:
            existing_request = existing_request.filter(entity_id=student_email)

        if existing_request.exists():
            return Response(
                {
                    "message": f"A request for '{institution_name}' has already been submitted and is currently pending review.",
                    "success": True,
                    "duplicate": True,
                },
                status=status.HTTP_200_OK,
            )

        action_choice = getattr(AssessmentAuditLog.Action, "INSTITUTION_REQUESTED", "INSTITUTION_REQUESTED")
        audit_log = AssessmentAuditLog.objects.create(
            action=action_choice,
            entity_type="COLLEGE_REQUEST",
            entity_id=student_email or "STUDENT",
            details={
                "institution_name": institution_name,
                "email": student_email,
                "city": city,
                "state": state_name,
            },
        )

        return Response(
            {
                "message": f"Your request to add '{institution_name}' has been received. Our administration team has been notified.",
                "success": True,
                "audit_id": audit_log.id,
            },
            status=status.HTTP_200_OK,
        )


class StudentCodeRunView(APIView):
    """
    Candidate executes programming code in Monaco Editor against custom stdin or public sample test cases.
    Provides immediate console output feedback without altering assessment score.
    """
    authentication_classes = [CandidateAssessmentAuthentication]
    permission_classes = [AllowAny]

    def post(self, request):
        candidate = get_authorized_candidate(request)
        if not candidate:
            return Response({"detail": "Valid candidate authentication required."}, status=status.HTTP_401_UNAUTHORIZED)

        attempt_id = request.data.get("attempt_id")
        raw_question_id = request.data.get("question_id")
        language = (request.data.get("language") or "python").lower().strip()
        if language == "python3":
            language = "python"
        source_code = request.data.get("source_code", "")
        custom_input = request.data.get("custom_input")
        if custom_input is None:
            custom_input = request.data.get("stdin", None)

        if not attempt_id:
            return Response({"detail": "attempt_id is required."}, status=status.HTTP_400_BAD_REQUEST)
        if raw_question_id is None or str(raw_question_id).strip() == "":
            return Response({"detail": "Authoritative database question_id is required."}, status=status.HTTP_400_BAD_REQUEST)
        try:
            question_id = int(raw_question_id)
        except (TypeError, ValueError):
            return Response({"detail": f"Invalid question_id '{raw_question_id}'. Expected database integer question ID."}, status=status.HTTP_400_BAD_REQUEST)

        if not isinstance(source_code, str) or not source_code.strip():
            return Response({"detail": "Source code cannot be empty."}, status=status.HTTP_400_BAD_REQUEST)

        attempt = get_object_or_404(AssessmentAttempt, id=attempt_id)
        if attempt.candidate_id != candidate.id:
            return Response({"detail": "Access forbidden: you do not own this assessment attempt."}, status=status.HTTP_403_FORBIDDEN)
        if attempt.state in AssessmentAttempt.TERMINAL_STATES:
            return Response({"detail": f"Attempt is {attempt.state}; code execution is no longer permitted."}, status=status.HTTP_403_FORBIDDEN)
        if attempt.is_expired():
            return Response({"detail": "Assessment time has expired. Code execution is no longer permitted."}, status=status.HTTP_403_FORBIDDEN)

        # Validate question belongs to this attempt via snapshot (or legacy M2M fallback)
        snapshot = attempt.question_snapshots.filter(question_id=question_id).first()
        has_legacy_question = bool(
            not attempt.question_snapshots.exists()
            and attempt.assessment_id
            and attempt.assessment.questions.filter(id=question_id).exists()
        )
        if not snapshot and not has_legacy_question:
            return Response(
                {"detail": f"Question ID {question_id} does not belong to attempt {attempt.id}."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        from .coding_service import execute_single_run, normalize_code_output
        from .models import ProgrammingQuestion

        prog_q = ProgrammingQuestion.objects.filter(question_id=question_id).first()
        time_limit = (
            snapshot.programming_data.get("time_limit_seconds")
            if (snapshot and snapshot.programming_data)
            else (prog_q.time_limit_seconds if prog_q else 2.0)
        ) or 2.0
        memory_limit = (
            snapshot.programming_data.get("memory_limit_mb")
            if (snapshot and snapshot.programming_data)
            else (prog_q.memory_limit_mb if prog_q else 256)
        ) or 256

        allowed_languages = (
            snapshot.programming_data.get("allowed_languages")
            if (snapshot and snapshot.programming_data)
            else (prog_q.allowed_languages if prog_q else ["python", "java"])
        )
        if allowed_languages and language not in [l.lower() for l in allowed_languages]:
            return Response(
                {"detail": f"Language '{language}' is not permitted for this problem. Allowed languages: {', '.join(allowed_languages)}."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        if custom_input is not None:
            res = execute_single_run(
                language=language,
                source_code=source_code,
                stdin=custom_input,
                time_limit=time_limit,
                memory_limit_mb=memory_limit,
            )
            return Response({
                "mode": "CUSTOM_INPUT",
                "verdict": res.get("verdict"),
                "status": res.get("verdict"),
                "stdout": res.get("stdout"),
                "stderr": res.get("stderr"),
                "compile_output": res.get("compile_output"),
                "execution_time_ms": res.get("execution_time_ms"),
                "memory_used_kb": res.get("memory_used_kb"),
            })
        else:
            sample_results = []
            sample_cases = []
            if snapshot and snapshot.programming_data and snapshot.programming_data.get("test_cases"):
                sample_cases = [tc for tc in snapshot.programming_data["test_cases"] if tc.get("is_public")]
            elif prog_q:
                sample_cases = [
                    {
                        "id": str(tc.id),
                        "input_text": tc.input_text,
                        "expected_output": tc.expected_output,
                    }
                    for tc in prog_q.test_cases.filter(is_public=True, is_active=True).order_by("order", "created_at")
                ]

            for tc in sample_cases:
                tc_in = tc.get("input_text", "")
                tc_exp = tc.get("expected_output", "")
                res = execute_single_run(
                    language=language,
                    source_code=source_code,
                    stdin=tc_in or "",
                    time_limit=time_limit,
                    memory_limit_mb=memory_limit,
                )
                actual = normalize_code_output(res.get("stdout", ""))
                expected = normalize_code_output(tc_exp)
                passed = (res.get("verdict") == "ACCEPTED") and (actual == expected)
                sample_results.append({
                    "test_case_id": str(tc.get("id")),
                    "input_text": tc_in,
                    "expected_output": tc_exp,
                    "actual_output": res.get("stdout"),
                    "passed": passed,
                    "verdict": res.get("verdict"),
                    "execution_time_ms": res.get("execution_time_ms"),
                    "memory_used_kb": res.get("memory_used_kb"),
                })

            all_passed = all(r["passed"] for r in sample_results) if sample_results else False
            first_fail = next((r["verdict"] for r in sample_results if not r["passed"]), "ACCEPTED")
            overall_verdict = "ACCEPTED" if all_passed else first_fail

            return Response({
                "mode": "SAMPLE_CASES",
                "verdict": overall_verdict,
                "status": overall_verdict,
                "total_samples": len(sample_results),
                "passed_samples": sum(1 for r in sample_results if r["passed"]),
                "results": sample_results,
                "sample_results": sample_results,
            })


class StudentCodeEvaluationCasesView(APIView):
    """
    Loads the frozen evaluation test-case suite (SAMPLE, ADDITIONAL, HIDDEN) for an active
    candidate attempt so browser-based WebAssembly grading can execute all configured test cases
    when Submit is triggered.

    SECURITY NOTE: Because evaluation runs inside the candidate-controlled browser, test cases
    delivered to the browser are inspectable client-side and scores returned from browser execution
    are never trusted blindly without Django validation and max-mark bounds.
    """
    authentication_classes = [CandidateAssessmentAuthentication]
    permission_classes = [AllowAny]

    def get(self, request):
        candidate = get_authorized_candidate(request)
        if not candidate:
            return Response({"detail": "Valid candidate authentication required."}, status=status.HTTP_401_UNAUTHORIZED)

        attempt_id = request.query_params.get("attempt_id")
        raw_question_id = request.query_params.get("question_id")
        if not attempt_id or not raw_question_id:
            return Response({"detail": "attempt_id and question_id are required."}, status=status.HTTP_400_BAD_REQUEST)
        try:
            question_id = int(raw_question_id)
        except (TypeError, ValueError):
            return Response({"detail": "Invalid question_id."}, status=status.HTTP_400_BAD_REQUEST)

        attempt = get_object_or_404(
            AssessmentAttempt.objects.select_related("assessment", "config"),
            id=attempt_id,
        )
        if not verify_attempt_ownership(request, attempt):
            return Response({"detail": "Access forbidden: you do not own this assessment attempt."}, status=status.HTTP_403_FORBIDDEN)
        if attempt.state in AssessmentAttempt.TERMINAL_STATES or attempt.is_expired():
            return Response({"detail": "Attempt is no longer active."}, status=status.HTTP_403_FORBIDDEN)

        snapshot = attempt.question_snapshots.filter(question_id=question_id).first()
        if not snapshot:
            return Response({"detail": f"Question {question_id} does not belong to attempt {attempt.id}."}, status=status.HTTP_400_BAD_REQUEST)

        from .models import ProgrammingQuestion
        prog_data = snapshot.programming_data or {}
        raw_cases = prog_data.get("test_cases")
        prog_q = None
        if not raw_cases or not prog_data.get("comparison_mode") or not prog_data.get("marks"):
            prog_q = (
                ProgrammingQuestion.objects.select_related("question")
                .filter(question_id=question_id)
                .first()
            )
            if not raw_cases and prog_q:
                raw_cases = [
                    {
                        "id": str(tc.id),
                        "input_text": tc.input_text or "",
                        "expected_output": tc.expected_output or "",
                        "is_public": tc.is_public,
                        "visibility_scope": getattr(tc, "visibility_scope", "SAMPLE" if tc.is_public else "HIDDEN"),
                        "comparison_mode": getattr(tc, "comparison_mode", "INHERIT") or "INHERIT",
                        "marks_weightage": tc.marks_weightage,
                        "explanation": tc.explanation if tc.is_public else "",
                    }
                    for tc in prog_q.test_cases.filter(is_active=True).order_by("order", "created_at")
                ]

        max_marks = float(prog_data.get("marks") or (prog_q.question.marks if prog_q else 1) or 1)
        if attempt.assessment_id:
            sec_code = (snapshot.section_type or "CODING") or "CODING"
            alloc = attempt.assessment.section_allocations.filter(section__code__iexact=sec_code).only("marks_per_question").first()
            if alloc and alloc.marks_per_question:
                max_marks = float(alloc.marks_per_question)

        return Response(
            {
                "question_id": question_id,
                "comparison_mode": prog_data.get("comparison_mode") or (getattr(prog_q, "comparison_mode", "TRIMMED") if prog_q else "TRIMMED"),
                "max_marks": max_marks,
                "test_cases": [
                    {
                        "id": str(tc.get("id")),
                        "input_text": tc.get("input_text", ""),
                        "expected_output": tc.get("expected_output", ""),
                        "is_public": bool(tc.get("is_public") or tc.get("visibility_scope") == "SAMPLE"),
                        "visibility_scope": tc.get("visibility_scope") or ("SAMPLE" if tc.get("is_public") else "HIDDEN"),
                        "comparison_mode": tc.get("comparison_mode") or "INHERIT",
                        "marks_weightage": float(tc.get("marks_weightage") or 1.0),
                        "explanation": tc.get("explanation", "") if (tc.get("is_public") or tc.get("visibility_scope") == "SAMPLE") else "",
                    }
                    for tc in (raw_cases or [])
                ],
            },
            status=status.HTTP_200_OK,
        )


class StudentCodeSubmitView(APIView):
    """
    Browser-First Coding Submission Persistence Endpoint.
    Validates candidate authentication, attempt ownership, expiry, question membership,
    permitted language, and non-empty source code. Persists a new CodeSubmission record
    with PENDING_REVIEW status without invoking Judge0 or executing candidate code.
    """
    authentication_classes = [CandidateAssessmentAuthentication]
    permission_classes = [AllowAny]

    @staticmethod
    def _normalize_lang(raw_lang: str) -> str:
        clean = (raw_lang or "").strip().lower()
        if clean in ("python3", "py"):
            return "python"
        if clean in ("java17", "java21", "java8"):
            return "java"
        return clean

    def post(self, request):
        candidate = get_authorized_candidate(request)
        if not candidate:
            return Response({"detail": "Valid candidate authentication required."}, status=status.HTTP_401_UNAUTHORIZED)

        attempt_id = request.data.get("attempt_id")
        raw_question_id = request.data.get("question_id")
        language = self._normalize_lang(request.data.get("language") or "python")
        source_code = request.data.get("source_code", "")
        raw_browser_meta = request.data.get("browser_execution_metadata") or request.data.get("browser_metadata")
        raw_eval_summary = request.data.get("evaluation_summary")
        raw_tc_results = request.data.get("test_case_results")
        engine_version = str(request.data.get("engine_version") or "").strip()[:80]

        if not attempt_id:
            return Response({"detail": "attempt_id is required."}, status=status.HTTP_400_BAD_REQUEST)
        if raw_question_id is None or str(raw_question_id).strip() == "":
            return Response({"detail": "Authoritative database question_id is required."}, status=status.HTTP_400_BAD_REQUEST)
        try:
            question_id = int(raw_question_id)
        except (TypeError, ValueError):
            return Response({"detail": f"Invalid question_id '{raw_question_id}'. Expected database integer question ID."}, status=status.HTTP_400_BAD_REQUEST)

        if not isinstance(source_code, str) or not source_code.strip():
            return Response({"detail": "Source code cannot be empty."}, status=status.HTTP_400_BAD_REQUEST)
        if len(source_code.encode("utf-8", errors="ignore")) > 200_000:
            return Response({"detail": "Source code exceeds the 200KB maximum payload limit."}, status=status.HTTP_400_BAD_REQUEST)
        if isinstance(raw_tc_results, list) and len(raw_tc_results) > 500:
            return Response({"detail": "Test case result payload exceeds maximum allowed entries."}, status=status.HTTP_400_BAD_REQUEST)

        from django.db import transaction
        from django.db.models import Max
        from django.utils import timezone
        from .models import ProgrammingQuestion, CodeSubmission, CodeTestResult, QuestionBank
        from .services import recalculate_attempt_coding_scores

        with transaction.atomic():
            attempt = (
                AssessmentAttempt.objects.select_for_update(of=("self",))
                .select_related("assessment", "config")
                .filter(id=attempt_id)
                .first()
            )
            if not attempt:
                return Response({"detail": "Assessment attempt not found."}, status=status.HTTP_404_NOT_FOUND)
            if not verify_attempt_ownership(request, attempt):
                return Response({"detail": "Access forbidden: you do not own this assessment attempt."}, status=status.HTTP_403_FORBIDDEN)
            if attempt.state in AssessmentAttempt.TERMINAL_STATES:
                return Response({"detail": f"Attempt is {attempt.state}; code submission is no longer permitted."}, status=status.HTTP_403_FORBIDDEN)
            if attempt.is_expired():
                return Response({"detail": "Assessment time has expired. Submission is no longer permitted."}, status=status.HTTP_403_FORBIDDEN)

            # Validate question belongs to this attempt and preload snapshots for score recalculation
            all_snapshots = list(
                attempt.question_snapshots.select_related("question__programming_details").all()
            )
            snapshot = next((s for s in all_snapshots if s.question_id == question_id), None)
            has_legacy_question = bool(
                not all_snapshots
                and attempt.assessment_id
                and attempt.assessment.questions.filter(id=question_id).exists()
            )
            if not snapshot and not has_legacy_question:
                return Response(
                    {"detail": f"Question ID {question_id} does not belong to attempt {attempt.id}."},
                    status=status.HTTP_400_BAD_REQUEST,
                )

            prog_q = (
                ProgrammingQuestion.objects.select_related("question")
                .prefetch_related("test_cases")
                .filter(question_id=question_id)
                .first()
            )
            is_coding_snapshot = bool(
                snapshot
                and (
                    (snapshot.section_type or "").strip().upper() == "CODING"
                    or bool(snapshot.programming_data)
                )
            )
            is_coding_question_bank = bool(
                prog_q
                or (snapshot and snapshot.question and snapshot.question.section_type == QuestionBank.SectionType.CODING)
                or QuestionBank.objects.filter(id=question_id, section_type=QuestionBank.SectionType.CODING).exists()
            )
            if not (is_coding_snapshot or is_coding_question_bank) or not prog_q:
                return Response(
                    {"detail": "The specified question is not a coding problem or lacks programming configuration."},
                    status=status.HTTP_400_BAD_REQUEST,
                )

            allowed_languages = (
                snapshot.programming_data.get("allowed_languages")
                if (snapshot and snapshot.programming_data)
                else (prog_q.allowed_languages if prog_q else ["python", "java"])
            )
            normalized_allowed = [self._normalize_lang(l) for l in (allowed_languages or [])]
            if normalized_allowed and language not in normalized_allowed:
                return Response(
                    {"detail": f"Language '{language}' is not permitted for this problem. Allowed languages: {', '.join(allowed_languages)}."},
                    status=status.HTTP_400_BAD_REQUEST,
                )

            # Determine question max marks from frozen allocation or QuestionBank (reusing allocations for recalculation)
            max_marks = float(getattr(prog_q.question, "marks", 1) or 1)
            marks_map = {}
            if attempt.assessment_id:
                sec_code = ((snapshot.section_type if snapshot else "CODING") or "CODING").strip().upper()
                for alloc in attempt.assessment.section_allocations.select_related("section").all():
                    marks_map[alloc.section.code.upper()] = alloc.marks_per_question
                    marks_map[alloc.section.name.upper()] = alloc.marks_per_question
                if marks_map.get(sec_code):
                    max_marks = float(marks_map[sec_code])

            # Sanitize optional browser execution metadata and explicitly mark untrusted
            sanitized_meta = {}
            if isinstance(raw_browser_meta, dict):
                for key in (
                    "runtime_name",
                    "runtime_version",
                    "browser_status",
                    "public_samples_attempted",
                    "public_samples_passed",
                    "execution_time_ms",
                ):
                    if key in raw_browser_meta:
                        sanitized_meta[key] = raw_browser_meta[key]
            if sanitized_meta or isinstance(raw_browser_meta, dict):
                sanitized_meta["is_authoritative"] = False
                sanitized_meta["is_verified"] = False
                sanitized_meta["untrusted_telemetry"] = True
                sanitized_meta["recorded_at"] = timezone.now().isoformat()

            # Determine whether client supplied a browser-side automatic evaluation summary
            has_browser_evaluation = isinstance(raw_eval_summary, dict) or isinstance(raw_tc_results, list)
            eval_dict = raw_eval_summary if isinstance(raw_eval_summary, dict) else {}
            tc_items = raw_tc_results if isinstance(raw_tc_results, list) else []

            valid_verdicts = set(CodeSubmission.Verdict.values)
            raw_verdict = str(eval_dict.get("verdict") or eval_dict.get("overall_status") or "").strip().upper()
            pipeline_failed_verdicts = {
                "INTERNAL_ERROR",
                "RUNTIME_LOAD_ERROR",
                "BROWSER_RUNTIME_UNSUPPORTED",
                "EVALUATION_FAILED",
                "CANCELLED",
            }
            eval_failed_flag = bool(eval_dict.get("evaluation_failed")) or (raw_verdict in pipeline_failed_verdicts)

            try:
                total_cases = max(0, min(500, int(eval_dict.get("total_test_cases", len(tc_items)) or 0)))
            except (TypeError, ValueError):
                total_cases = len(tc_items)

            if has_browser_evaluation and eval_failed_flag:
                verdict = raw_verdict if raw_verdict in valid_verdicts else CodeSubmission.Verdict.INTERNAL_ERROR
                review_status = CodeSubmission.ReviewStatus.EVALUATION_FAILED
                client_raw_score = 0.0
                validated_score = 0.0
                score_clamped = False
                passed_cases = 0
                try:
                    exec_ms = max(0.0, float(eval_dict.get("execution_time_ms", 0.0) or 0.0))
                except (TypeError, ValueError):
                    exec_ms = 0.0
                compile_out = str(
                    eval_dict.get("compilation_errors")
                    or eval_dict.get("runtime_errors")
                    or eval_dict.get("error_message")
                    or ""
                )[:4000]
                sanitized_eval_summary = {
                    "total_test_cases": total_cases,
                    "passed_count": 0,
                    "failed_count": total_cases,
                    "score_awarded": 0.0,
                    "client_submitted_score_raw": 0.0,
                    "score_clamped": False,
                    "max_marks": max_marks,
                    "comparison_mode": str(eval_dict.get("comparison_mode") or "TRIMMED")[:32],
                    "verdict": verdict,
                    "evaluation_failed": True,
                    "execution_time_ms": exec_ms,
                    "engine_version": engine_version or str(eval_dict.get("engine_version") or "browser-wasm-v1")[:80],
                    "untrusted_browser_evaluation": True,
                    "is_authoritative": False,
                    "security_note": "Candidate-controlled browsers can manipulate local execution and evaluation results.",
                    "recorded_at": timezone.now().isoformat(),
                }
                if not engine_version:
                    engine_version = sanitized_eval_summary["engine_version"]
            elif has_browser_evaluation and (total_cases > 0 or (raw_verdict and raw_verdict != CodeSubmission.Verdict.PENDING)):
                verdict = raw_verdict if raw_verdict in valid_verdicts else CodeSubmission.Verdict.PENDING
                review_status = CodeSubmission.ReviewStatus.AUTO_BROWSER_EVALUATED

                # Strict server-side score bound enforcement: never allow client-submitted score to exceed max_marks or go < 0
                try:
                    client_raw_score = float(eval_dict.get("score_awarded", 0.0) or 0.0)
                except (TypeError, ValueError):
                    client_raw_score = 0.0
                if client_raw_score != client_raw_score:  # NaN guard
                    client_raw_score = 0.0
                validated_score = round(min(max(0.0, client_raw_score), max_marks), 2)
                score_clamped = client_raw_score > max_marks or client_raw_score < 0.0

                try:
                    passed_cases = max(0, min(total_cases or len(tc_items), int(eval_dict.get("passed_count", 0) or 0)))
                except (TypeError, ValueError):
                    passed_cases = 0
                try:
                    exec_ms = max(0.0, float(eval_dict.get("execution_time_ms", 0.0) or 0.0))
                except (TypeError, ValueError):
                    exec_ms = 0.0

                compile_out = str(eval_dict.get("compilation_errors") or "")[:4000]
                sanitized_eval_summary = {
                    "total_test_cases": total_cases,
                    "passed_count": passed_cases,
                    "failed_count": max(0, total_cases - passed_cases),
                    "score_awarded": validated_score,
                    "client_submitted_score_raw": client_raw_score,
                    "score_clamped": score_clamped,
                    "max_marks": max_marks,
                    "comparison_mode": str(eval_dict.get("comparison_mode") or "TRIMMED")[:32],
                    "verdict": verdict,
                    "execution_time_ms": exec_ms,
                    "engine_version": engine_version or str(eval_dict.get("engine_version") or "browser-wasm-v1")[:80],
                    "untrusted_browser_evaluation": True,
                    "is_authoritative": False,
                    "security_note": "Candidate-controlled browsers can manipulate local execution and evaluation results.",
                    "recorded_at": timezone.now().isoformat(),
                }
                if not engine_version:
                    engine_version = sanitized_eval_summary["engine_version"]
            else:
                verdict = CodeSubmission.Verdict.PENDING
                review_status = CodeSubmission.ReviewStatus.PENDING_REVIEW
                validated_score = 0.0
                total_cases = 0
                passed_cases = 0
                exec_ms = 0.0
                compile_out = ""
                sanitized_eval_summary = {}

            # Use prefetched test_cases for relational linking without re-querying DB
            prefetched_tcs = list(prog_q.test_cases.all())
            tc_by_id = {str(tc.id): tc for tc in prefetched_tcs}
            public_ids = {
                str(tc.get("id"))
                for tc in ((snapshot.programming_data or {}).get("test_cases", []) if snapshot else [])
                if tc.get("is_public") or tc.get("visibility_scope") == "SAMPLE"
            } or {str(tc.id) for tc in prefetched_tcs if tc.is_public}

            max_seq = (
                CodeSubmission.objects.filter(attempt=attempt, programming_question=prog_q)
                .aggregate(max_seq=Max("submission_sequence"))
                .get("max_seq")
                or 0
            )
            seq_num = max_seq + 1
            submission = CodeSubmission.objects.create(
                attempt=attempt,
                candidate=candidate,
                programming_question=prog_q,
                language=language,
                source_code=source_code,
                submission_sequence=seq_num,
                engine_version=engine_version,
                verdict=verdict,
                review_status=review_status,
                score_awarded=validated_score,
                max_marks=max_marks,
                total_test_cases=total_cases,
                passed_test_cases=passed_cases,
                execution_time_ms=exec_ms,
                compile_output=compile_out,
                evaluation_summary=sanitized_eval_summary,
                browser_execution_metadata=sanitized_meta,
            )

            created_results = []
            if has_browser_evaluation and tc_items:
                result_objs = []
                for idx, item in enumerate(tc_items[:200]):
                    if not isinstance(item, dict):
                        continue
                    tc_id_str = str(item.get("test_case_id") or "").strip()
                    tc_obj = tc_by_id.get(tc_id_str)
                    item_status = str(item.get("status") or "PENDING").strip().upper()
                    if item_status not in valid_verdicts:
                        item_status = CodeSubmission.Verdict.WRONG_ANSWER if not item.get("passed") else CodeSubmission.Verdict.ACCEPTED
                    try:
                        case_ms = max(0.0, float(item.get("execution_time_ms", 0.0) or 0.0))
                    except (TypeError, ValueError):
                        case_ms = 0.0
                    passed_flag = bool(item.get("passed", False))
                    result_objs.append(
                        CodeTestResult(
                            submission=submission,
                            test_case=tc_obj,
                            snapshot_test_case_id=tc_id_str[:100],
                            status=item_status,
                            actual_output=str(item.get("actual_output") or "")[:8000],
                            error_message=str(item.get("error_message") or "")[:4000],
                            execution_time_ms=case_ms,
                            passed=passed_flag,
                        )
                    )
                if result_objs:
                    CodeTestResult.objects.bulk_create(result_objs)
                    for idx, tr in enumerate(result_objs):
                        is_pub = (tr.snapshot_test_case_id in public_ids) or bool(tr.test_case and tr.test_case.is_public)
                        created_results.append(
                            {
                                "index": idx + 1,
                                "test_case_id": tr.snapshot_test_case_id or None,
                                "is_public": is_pub,
                                "status": tr.status,
                                "passed": tr.passed,
                                "execution_time_ms": tr.execution_time_ms,
                                "actual_output": tr.actual_output if is_pub else None,
                                "error_message": tr.error_message if is_pub else (tr.status if not tr.passed else ""),
                            }
                        )

            if snapshot:
                snapshot.answered_at = timezone.now()
                snapshot.save(update_fields=["answered_at", "updated_at"])

            recalculate_attempt_coding_scores(
                attempt,
                locked_attempt=attempt,
                preloaded_snapshots=all_snapshots,
                preloaded_marks_map=marks_map if attempt.assessment_id else None,
            )

        if submission.review_status == CodeSubmission.ReviewStatus.AUTO_BROWSER_EVALUATED:
            eval_state = "AUTO_EVALUATED"
            resp_msg = (
                f"Solution automatically evaluated ({submission.passed_test_cases}/{submission.total_test_cases} cases passed) and stored."
            )
        elif submission.review_status == CodeSubmission.ReviewStatus.EVALUATION_FAILED:
            eval_state = "EVALUATION_FAILED"
            resp_msg = (
                "Automatic code evaluation failed to complete cleanly. Your code was stored; please retry or contact an administrator."
            )
        elif submission.review_status == CodeSubmission.ReviewStatus.EVALUATION_IN_PROGRESS:
            eval_state = "IN_PROGRESS"
            resp_msg = "Code evaluation is currently in progress."
        else:
            eval_state = "MANUAL_REVIEW_REQUIRED"
            resp_msg = "Solution submitted successfully and requires manual evaluation."

        return Response(
            {
                "submission_id": str(submission.id),
                "submission_sequence": submission.submission_sequence,
                "question_id": question_id,
                "language": submission.language,
                "engine_version": submission.engine_version,
                "status": submission.review_status,
                "review_status": submission.review_status,
                "evaluation_state": eval_state,
                "verdict": submission.verdict,
                "score_awarded": submission.score_awarded,
                "score": submission.score_awarded,
                "max_marks": max_marks,
                "total_test_cases": submission.total_test_cases,
                "passed_test_cases": submission.passed_test_cases,
                "is_authoritative_score": False,
                "requires_manual_evaluation": submission.review_status in (
                    CodeSubmission.ReviewStatus.PENDING_REVIEW,
                    CodeSubmission.ReviewStatus.UNDER_REVIEW,
                    CodeSubmission.ReviewStatus.EVALUATION_FAILED,
                ),
                "evaluation_summary": submission.evaluation_summary,
                "results": created_results,
                "browser_execution_metadata": submission.browser_execution_metadata,
                "created_at": submission.created_at.isoformat() if submission.created_at else None,
                "message": resp_msg,
            },
            status=status.HTTP_201_CREATED,
        )




# ==============================================================================
# PHASE INFINITY EXTENSIONS: STUDENT RE-LOGIN, SEB CONFIG, CAMERA BYPASS & CALIBRATION
# ==============================================================================

class CandidateLoginView(APIView):
    """
    Enables returning students to re-login using Register Number or Email
    without creating duplicate records. Verifies eligibility and returns active
    or previous attempt state with a valid assessment token.
    """
    permission_classes = [AllowAny]
    throttle_classes = [CandidateLoginThrottle, CandidateLoginIdentityThrottle]

    def post(self, request):
        raw_reg = (request.data.get("register_number") or "").strip()
        raw_email = (request.data.get("email") or "").strip().lower()
        assessment_id = request.data.get("assessment_id")
        drive_code = (request.data.get("drive_code") or "").strip()

        if not raw_reg or not raw_email:
            return Response(
                {"detail": "Both Registration Number and Registered Email Address are required to sign in."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        cand_qs = Candidate.objects.select_related("college_ref", "department_ref", "section_ref")
        cand_by_reg = (
            cand_qs.filter(register_number=raw_reg.upper()).first()
            or cand_qs.filter(register_number__iexact=raw_reg).first()
        )
        if not cand_by_reg:
            return Response(
                {"detail": "The Register / Roll Number and Registered Email Address do not match our records."},
                status=status.HTTP_401_UNAUTHORIZED,
            )
        if cand_by_reg.is_simulation:
            return Response(
                {"detail": "Simulation accounts cannot be accessed via student login."},
                status=status.HTTP_403_FORBIDDEN,
            )
        if not cand_by_reg.is_active:
            return Response(
                {"detail": "Your candidate profile has been deactivated. Please contact your administrator."},
                status=status.HTTP_403_FORBIDDEN,
            )
        if (cand_by_reg.email or "").strip().lower() != raw_email:
            return Response(
                {"detail": "The Register / Roll Number and Registered Email Address do not match our records."},
                status=status.HTTP_401_UNAUTHORIZED,
            )
        cand = cand_by_reg

        # Check drive if provided
        target_drive = None
        if drive_code:
            target_drive = Drive.objects.filter(Q(drive_code=drive_code) | Q(code__iexact=drive_code)).first()
            if not target_drive:
                return Response({"detail": f"Drive with code '{drive_code}' not found."}, status=status.HTTP_404_NOT_FOUND)

        # Query candidate attempts
        attempt_qs = AssessmentAttempt.objects.filter(candidate=cand)
        if assessment_id:
            attempt_qs = attempt_qs.filter(assessment_id=assessment_id)

        active_attempt = attempt_qs.filter(
            state__in=[AssessmentAttempt.State.IN_PROGRESS, AssessmentAttempt.State.CREATED]
        ).order_by("-created_at").first()
        if active_attempt and active_attempt.is_expired():
            finalize_assessment_attempt(active_attempt, final_state=AssessmentAttempt.State.TIMED_OUT)
            active_attempt = None

        last_attempt = attempt_qs.order_by("-created_at").first()

        attempt_for_token = active_attempt or last_attempt
        token = generate_candidate_token(str(cand.id), str(attempt_for_token.id) if attempt_for_token else None)

        return Response({
            "candidate_id": str(cand.id),
            "full_name": cand.full_name,
            "register_number": cand.register_number,
            "email": cand.email,
            "college": (cand.college_ref.name if cand.college_ref else cand.college) or "",
            "college_id": cand.college_ref_id,
            "department": (cand.department_ref.name if cand.department_ref else cand.department) or "",
            "department_id": cand.department_ref_id,
            "section": cand.section_ref.name if cand.section_ref else "",
            "section_id": cand.section_ref_id,
            "assessment_token": token,
            "active_attempt_id": str(active_attempt.id) if active_attempt else None,
            "last_attempt_state": last_attempt.state if last_attempt else None,
            "is_active_attempt": bool(active_attempt),
            "message": "Sign-in successful. Welcome back!",
        }, status=status.HTTP_200_OK)


class CandidateAssessmentSebConfigView(APIView):
    """
    Candidate / public download endpoint for Safe Exam Browser (.seb) XML configuration.
    """
    permission_classes = [AllowAny]

    def get(self, request, pk):
        assessment = get_object_or_404(Assessment, pk=pk)
        start_url = request.build_absolute_uri(f"/assessment/register?assessment={assessment.id}")
        bek = assessment.seb_browser_exam_key or ""

        seb_xml = f"""<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>originatorVersion</key>
    <string>SEB_Win_3.5.0</string>
    <key>startURL</key>
    <string>{start_url}</string>
    <key>sendBrowserExamKey</key>
    <true/>
    <key>browserExamKey</key>
    <string>{bek}</string>
    <key>browserViewMode</key>
    <integer>0</integer>
    <key>allowQuit</key>
    <true/>
    <key>allowPreferencesWindow</key>
    <false/>
    <key>browserWindowAllowReload</key>
    <false/>
    <key>enableAltEsc</key>
    <false/>
    <key>enableAltF4</key>
    <false/>
    <key>enableAltTab</key>
    <false/>
    <key>enableCtrlEsc</key>
    <false/>
    <key>enableEsc</key>
    <false/>
    <key>enableF1</key>
    <false/>
    <key>enableF2</key>
    <false/>
    <key>enableF3</key>
    <false/>
    <key>enableF4</key>
    <false/>
    <key>enableF5</key>
    <false/>
    <key>enableF6</key>
    <false/>
    <key>enableF7</key>
    <false/>
    <key>enableF8</key>
    <false/>
    <key>enableF9</key>
    <false/>
    <key>enableF10</key>
    <false/>
    <key>enableF11</key>
    <false/>
    <key>enableF12</key>
    <false/>
    <key>enableRightMouse</key>
    <false/>
    <key>kioskMode</key>
    <true/>
</dict>
</plist>"""

        response = HttpResponse(seb_xml, content_type="application/seb")
        response["Content-Disposition"] = f'attachment; filename="assessment_{assessment.code.lower()}.seb"'
        return response


class CandidateCameraBypassStatusView(APIView):
    """
    Check whether an administrator has granted a camera calibration bypass
    for the authenticated candidate and assessment.
    """
    authentication_classes = [CandidateAssessmentAuthentication]
    permission_classes = [AllowAny]

    def get(self, request):
        candidate = get_authorized_candidate(request)
        if not candidate:
            return Response(
                {"detail": "Authentication required. Valid candidate assessment token must be provided."},
                status=status.HTTP_401_UNAUTHORIZED,
            )

        candidate_id = (request.query_params.get("candidate_id") or "").strip()
        assessment_id = (request.query_params.get("assessment_id") or "").strip()
        reg_no = (request.query_params.get("register_number") or "").strip()

        if candidate_id and str(candidate.id) != candidate_id:
            return Response(
                {"detail": "Access forbidden: cannot query camera bypass status for another candidate."},
                status=status.HTTP_403_FORBIDDEN,
            )
        if reg_no and (candidate.register_number or "").strip().upper() != reg_no.upper():
            return Response(
                {"detail": "Access forbidden: cannot query camera bypass status for another candidate."},
                status=status.HTTP_403_FORBIDDEN,
            )

        qs = AdminAccessGrant.objects.filter(
            grant_type="CAMERA_BYPASS",
            is_used=False,
            candidate=candidate,
        )

        if assessment_id:
            qs = qs.filter(assessment_id=assessment_id)

        bypass = qs.order_by("-created_at").first()
        if bypass:
            return Response({
                "bypass_granted": True,
                "reason": bypass.reason,
                "grant_id": str(bypass.id),
            })
        return Response({"bypass_granted": False})


def _authorize_proctoring_attempt(request, attempt: AssessmentAttempt):
    """
    Shared security gate for all Sentinel & camera calibration endpoints:
    1. Enforces strict candidate attempt ownership (never staff bypass).
    2. Rejects admin sessions and Test Run simulations from candidate Sentinel recording.
    """
    if is_simulation_or_admin_subject(request, attempt):
        return Response(
            {
                "detail": "Access forbidden: CSL Sentinel proctoring only records verified real candidate attempts (excluded for administrators and simulation runs)."
            },
            status=status.HTTP_403_FORBIDDEN,
        )
    if not verify_attempt_ownership(request, attempt, allow_staff=False):
        return Response({"detail": "Access forbidden: you do not own this attempt."}, status=status.HTTP_403_FORBIDDEN)
    return None


class CandidateAttemptCalibrationView(APIView):
    """
    Save camera calibration data (head movement verification results) to an attempt.
    """
    authentication_classes = [CandidateAssessmentAuthentication]
    permission_classes = [AllowAny]

    def post(self, request, attempt_id):
        attempt = get_object_or_404(AssessmentAttempt, id=attempt_id)
        auth_error = _authorize_proctoring_attempt(request, attempt)
        if auth_error is not None:
            return auth_error

        calibrated = request.data.get("camera_calibrated", True)
        calibration_data = request.data.get("calibration_data", {})

        attempt.camera_calibrated = bool(calibrated)
        attempt.camera_calibration_data = calibration_data
        attempt.save(update_fields=["camera_calibrated", "camera_calibration_data"])

        return Response({
            "success": True,
            "attempt_id": str(attempt.id),
            "camera_calibrated": attempt.camera_calibrated,
        })


# =============================================================================
# CSL SENTINEL PROCTORING CANDIDATE VIEWS
# =============================================================================

class ProctoringSessionInitView(APIView):
    """
    Initializes or retrieves the CSL Sentinel proctoring session for an attempt.
    Enforces candidate attempt ownership and checks for admin bypass grants.
    """
    authentication_classes = [CandidateAssessmentAuthentication]
    permission_classes = [AllowAny]

    def post(self, request):
        attempt_id = request.data.get("attempt_id")
        if not attempt_id:
            return Response({"detail": "attempt_id is required."}, status=status.HTTP_400_BAD_REQUEST)

        attempt = get_object_or_404(
            AssessmentAttempt.objects.select_related("candidate", "assessment", "config"),
            id=attempt_id,
        )
        auth_error = _authorize_proctoring_attempt(request, attempt)
        if auth_error is not None:
            return auth_error

        with transaction.atomic():
            session, created = ProctoringSession.objects.select_for_update(of=("self",)).select_related("calibration").get_or_create(
                assessment_session=attempt,
                defaults={
                    "student": attempt.candidate,
                    "assessment": attempt.assessment,
                    "status": ProctoringSession.SessionStatus.INITIALIZING,
                    "browser_monitoring_status": ProctoringSession.BrowserMonitoringStatus.ACTIVE,
                    "is_simulation": False,
                },
            )

            # Check for administrative camera bypass
            bypass_qs = AdminAccessGrant.objects.filter(
                grant_type=AdminAccessGrant.GrantType.CAMERA_BYPASS,
                candidate=attempt.candidate,
                is_used=False,
            )
            if attempt.assessment_id:
                from django.db.models import Q
                bypass_qs = bypass_qs.filter(
                    Q(assessment__isnull=True) | Q(assessment_id=attempt.assessment_id)
                )
            if bypass_qs.exists() and session.face_calibration_status == ProctoringSession.FaceCalibrationStatus.PENDING:
                session.face_calibration_status = ProctoringSession.FaceCalibrationStatus.SKIPPED_BY_ADMIN
                session.save(update_fields=["face_calibration_status", "updated_at"])

            if created:
                init_ev = ProctoringEvent.objects.create(
                    proctoring_session=session,
                    event_type=ProctoringEvent.EventType.SESSION_INITIALIZED,
                    severity=ProctoringEvent.Severity.INFO,
                    metadata={"client_agent": request.headers.get("User-Agent", "")[:150]},
                )
                session._prefetched_objects_cache = getattr(session, "_prefetched_objects_cache", {})
                session._prefetched_objects_cache["events"] = [init_ev]

        session.assessment_session = attempt
        serializer = ProctoringSessionSerializer(session)
        return Response(serializer.data, status=status.HTTP_201_CREATED if created else status.HTTP_200_OK)


class ProctoringCameraStatusView(APIView):
    """
    Updates camera stream connection status and logs disconnect/reconnect events.
    """
    authentication_classes = [CandidateAssessmentAuthentication]
    permission_classes = [AllowAny]

    def post(self, request, session_id):
        session = get_object_or_404(ProctoringSession, id=session_id)
        auth_error = _authorize_proctoring_attempt(request, session.assessment_session)
        if auth_error is not None:
            return auth_error

        new_status = request.data.get("status")
        valid_statuses = [c[0] for c in ProctoringSession.CameraStatus.choices]
        if new_status not in valid_statuses:
            return Response({"detail": f"Invalid camera status. Valid: {valid_statuses}"}, status=status.HTTP_400_BAD_REQUEST)

        old_status = session.camera_status
        session.camera_status = new_status

        enforcement = {"auto_submitted": False, "attempt_state": session.assessment_session.state, "auto_submitted_reason": ""}
        if new_status == ProctoringSession.CameraStatus.DISCONNECTED and old_status == ProctoringSession.CameraStatus.ACTIVE:
            ev = ProctoringEvent.objects.create(
                proctoring_session=session,
                event_type=ProctoringEvent.EventType.CAMERA_DISCONNECTED,
                severity=ProctoringEvent.Severity.WARNING,
                metadata=request.data.get("metadata", {}),
            )
            session.recalculate_risk_score()
            from .services import evaluate_and_enforce_proctoring_policy
            enforcement = evaluate_and_enforce_proctoring_policy(session, ev, session.assessment_session)
        elif new_status == ProctoringSession.CameraStatus.ACTIVE and old_status in (
            ProctoringSession.CameraStatus.DISCONNECTED,
            ProctoringSession.CameraStatus.ERROR,
            ProctoringSession.CameraStatus.PENDING,
        ):
            ProctoringEvent.objects.create(
                proctoring_session=session,
                event_type=ProctoringEvent.EventType.CAMERA_RECONNECTED,
                severity=ProctoringEvent.Severity.INFO,
            )

        session.save(update_fields=["camera_status", "updated_at"])
        return Response({
            "success": True,
            "camera_status": session.camera_status,
            "risk_score": session.risk_score,
            "auto_submitted": enforcement.get("auto_submitted", False),
            "attempt_state": enforcement.get("attempt_state"),
            "auto_submitted_reason": enforcement.get("auto_submitted_reason", ""),
        })


class ProctoringCalibrationView(APIView):
    """
    Submits 6-pose MediaPipe face landmarker calibration results and stores baseline pose.
    """
    authentication_classes = [CandidateAssessmentAuthentication]
    permission_classes = [AllowAny]

    def post(self, request, session_id):
        session = get_object_or_404(ProctoringSession, id=session_id)
        auth_error = _authorize_proctoring_attempt(request, session.assessment_session)
        if auth_error is not None:
            return auth_error

        if session.status not in [ProctoringSession.SessionStatus.INITIALIZING, ProctoringSession.SessionStatus.ACTIVE]:
            return Response({"detail": f"Proctoring session is {session.status.lower()} and cannot be calibrated."}, status=status.HTTP_400_BAD_REQUEST)

        baseline = request.data.get("baseline_orientation", {})
        results = request.data.get("calibration_results", [])
        completed = request.data.get("calibration_completed", True)

        if completed:
            if not isinstance(baseline, dict) or "yaw" not in baseline or "pitch" not in baseline:
                return Response(
                    {"detail": "Invalid calibration payload: numeric baseline orientation (yaw, pitch, roll) is required."},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            try:
                yaw_val = float(baseline.get("yaw", 0))
                pitch_val = float(baseline.get("pitch", 0))
                if abs(yaw_val) > 90 or abs(pitch_val) > 90:
                    return Response(
                        {"detail": "Invalid baseline angles: yaw and pitch must be within physiological range (-90 to +90 degrees)."},
                        status=status.HTTP_400_BAD_REQUEST,
                    )
            except (ValueError, TypeError):
                return Response({"detail": "Baseline yaw and pitch must be valid floating point numbers."}, status=status.HTTP_400_BAD_REQUEST)

            if not isinstance(results, list) or len(results) == 0:
                return Response(
                    {"detail": "Invalid calibration payload: at least one verified head-pose calibration record is required."},
                    status=status.HTTP_400_BAD_REQUEST,
                )

        with transaction.atomic():
            cal, _ = ProctoringCalibration.objects.update_or_create(
                proctoring_session=session,
                defaults={
                    "baseline_orientation": baseline,
                    "calibration_results": results,
                    "calibration_completed": bool(completed),
                    "calibrated_at": timezone.now(),
                },
            )
            session.face_calibration_status = (
                ProctoringSession.FaceCalibrationStatus.COMPLETED
                if completed
                else ProctoringSession.FaceCalibrationStatus.FAILED
            )
            session.save(update_fields=["face_calibration_status", "updated_at"])

            # Sync attempt level flag for backward compatibility
            session.assessment_session.camera_calibrated = bool(completed)
            session.assessment_session.camera_calibration_data = {
                "baseline": baseline,
                "completed": bool(completed),
                "timestamp": str(timezone.now()),
            }
            session.assessment_session.save(update_fields=["camera_calibrated", "camera_calibration_data"])

        return Response({
            "success": True,
            "face_calibration_status": session.face_calibration_status,
            "calibration_id": str(cal.id),
            "calibration_completed": bool(completed),
        })


class ProctoringScreenShareStatusView(APIView):
    """
    Updates display capture stream status and logs screen-share lifecycle events.
    """
    authentication_classes = [CandidateAssessmentAuthentication]
    permission_classes = [AllowAny]

    def post(self, request, session_id):
        session = get_object_or_404(ProctoringSession, id=session_id)
        auth_error = _authorize_proctoring_attempt(request, session.assessment_session)
        if auth_error is not None:
            return auth_error

        new_status = request.data.get("status")
        valid_statuses = [s[0] for s in ProctoringSession.ScreenShareStatus.choices]
        if new_status not in valid_statuses:
            return Response({"detail": f"Invalid screen share status. Valid: {valid_statuses}"}, status=status.HTTP_400_BAD_REQUEST)

        old_status = session.screen_share_status
        session.screen_share_status = new_status

        if new_status == ProctoringSession.ScreenShareStatus.ACTIVE and old_status != ProctoringSession.ScreenShareStatus.ACTIVE:
            ProctoringEvent.objects.create(
                proctoring_session=session,
                event_type=ProctoringEvent.EventType.SCREEN_SHARE_STARTED,
                severity=ProctoringEvent.Severity.INFO,
            )
        elif new_status == ProctoringSession.ScreenShareStatus.INTERRUPTED:
            ProctoringEvent.objects.create(
                proctoring_session=session,
                event_type=ProctoringEvent.EventType.SCREEN_SHARE_INTERRUPTED,
                severity=ProctoringEvent.Severity.WARNING,
                metadata=request.data.get("metadata", {}),
            )
            session.recalculate_risk_score()
        enforcement = {"auto_submitted": False, "attempt_state": session.assessment_session.state, "auto_submitted_reason": ""}
        if new_status == ProctoringSession.ScreenShareStatus.STOPPED:
            ev = ProctoringEvent.objects.create(
                proctoring_session=session,
                event_type=ProctoringEvent.EventType.SCREEN_SHARE_STOPPED,
                severity=ProctoringEvent.Severity.CRITICAL,
                metadata=request.data.get("metadata", {}),
            )
            session.recalculate_risk_score()
            from .services import evaluate_and_enforce_proctoring_policy
            enforcement = evaluate_and_enforce_proctoring_policy(session, ev, session.assessment_session)

        session.save(update_fields=["screen_share_status", "updated_at"])
        return Response({
            "success": True,
            "screen_share_status": session.screen_share_status,
            "risk_score": session.risk_score,
            "auto_submitted": enforcement.get("auto_submitted", False),
            "attempt_state": enforcement.get("attempt_state"),
            "auto_submitted_reason": enforcement.get("auto_submitted_reason", ""),
        })


class ProctoringEventIngestView(APIView):
    """
    In-exam telemetry ingestion endpoint for browser integrity, facial presence,
    pose deviations, and clipboard restriction events.
    Enforces deduplication and per-minute rate limiting.
    """
    authentication_classes = [CandidateAssessmentAuthentication]
    permission_classes = [AllowAny]

    _POLICY_OR_RISK_EVENTS = {
        ProctoringEvent.EventType.FACE_NOT_DETECTED,
        ProctoringEvent.EventType.MULTIPLE_FACES_DETECTED,
        ProctoringEvent.EventType.HEAD_ORIENTATION_DEVIATION,
        ProctoringEvent.EventType.CAMERA_DISCONNECTED,
        ProctoringEvent.EventType.SCREEN_SHARE_STOPPED,
        ProctoringEvent.EventType.SCREEN_SHARE_INTERRUPTED,
        ProctoringEvent.EventType.TAB_SWITCHED,
        ProctoringEvent.EventType.FULLSCREEN_EXITED,
        ProctoringEvent.EventType.CLIPBOARD_PASTE_ATTEMPT,
        ProctoringEvent.EventType.PAGE_UNLOAD_ATTEMPT,
        ProctoringEvent.EventType.DEVTOOLS_DETECTED,
    }

    def post(self, request, session_id):
        session = get_object_or_404(
            ProctoringSession.objects.select_related(
                "assessment_session__assessment",
                "assessment_session__config",
                "assessment_session__candidate",
            ),
            id=session_id,
        )
        auth_error = _authorize_proctoring_attempt(request, session.assessment_session)
        if auth_error is not None:
            return auth_error

        serializer = ProctoringEventInputSerializer(data=request.data)
        if not serializer.is_valid():
            return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)

        ev_type = serializer.validated_data["event_type"]
        severity = serializer.validated_data.get("severity", ProctoringEvent.Severity.INFO)
        event_id = serializer.validated_data.get("event_id", "").strip()
        ts = serializer.validated_data.get("timestamp", timezone.now())
        metadata = serializer.validated_data.get("metadata", {})

        # Rate limiting: max 40 events per minute
        from datetime import timedelta
        one_min_ago = timezone.now() - timedelta(seconds=60)
        recent_count = session.events.filter(created_at__gte=one_min_ago).count()
        if recent_count >= 40:
            return Response(
                {"status": "rate_limited", "detail": "Telemetry ingestion rate limit exceeded."},
                status=status.HTTP_429_TOO_MANY_REQUESTS,
            )

        # Deduplication
        if event_id and session.events.filter(event_id=event_id).exists():
            return Response({
                "status": "duplicate_ignored",
                "risk_score": session.risk_score,
                "risk_level": session.risk_level,
            }, status=status.HTTP_200_OK)

        if ev_type not in self._POLICY_OR_RISK_EVENTS:
            ev = ProctoringEvent.objects.create(
                proctoring_session=session,
                event_type=ev_type,
                severity=severity,
                timestamp=ts,
                event_id=event_id,
                metadata=metadata,
            )
            occurrence_count = session.events.filter(event_type=ev_type).count()
            att_state = session.assessment_session.state
            return Response({
                "status": "recorded",
                "event_id": ev.id,
                "event_type": ev.event_type,
                "risk_score": session.risk_score,
                "risk_level": session.risk_level,
                "occurrence_count": occurrence_count,
                "auto_submitted": att_state == AssessmentAttempt.State.AUTO_SUBMITTED,
                "attempt_state": att_state,
                "auto_submitted_reason": "",
            }, status=status.HTTP_201_CREATED)

        with transaction.atomic():
            locked_attempt = (
                AssessmentAttempt.objects.select_for_update(of=("self",))
                .select_related("assessment", "config")
                .get(id=session.assessment_session_id)
            )
            ev = ProctoringEvent.objects.create(
                proctoring_session=session,
                event_type=ev_type,
                severity=severity,
                timestamp=ts,
                event_id=event_id,
                metadata=metadata,
            )
            session.recalculate_risk_score()

            from .services import evaluate_and_enforce_proctoring_policy
            enforcement = evaluate_and_enforce_proctoring_policy(session, ev, locked_attempt)

        occurrence_count = session.events.filter(event_type=ev_type).count()
        return Response({
            "status": "recorded",
            "event_id": ev.id,
            "event_type": ev.event_type,
            "risk_score": session.risk_score,
            "risk_level": session.risk_level,
            "occurrence_count": occurrence_count,
            "auto_submitted": enforcement.get("auto_submitted", False),
            "attempt_state": enforcement.get("attempt_state"),
            "auto_submitted_reason": enforcement.get("auto_submitted_reason", ""),
        }, status=status.HTTP_201_CREATED)


class ProctoringEvidenceUploadView(APIView):
    """
    Receives frame snapshot (JPEG) and uploads it securely to Neon/S3 or local storage.
    """
    authentication_classes = [CandidateAssessmentAuthentication]
    permission_classes = [AllowAny]

    def post(self, request, session_id):
        import base64
        import io
        import json
        from PIL import Image, UnidentifiedImageError

        session = get_object_or_404(ProctoringSession, id=session_id)
        auth_error = _authorize_proctoring_attempt(request, session.assessment_session)
        if auth_error is not None:
            return auth_error

        MAX_EVIDENCE_BYTES = 2 * 1024 * 1024  # 2 MB
        MAX_BASE64_CHARS = 3 * 1024 * 1024    # ~3 MB base64 cap before decoding
        ALLOWED_IMAGE_FORMATS = {
            "JPEG": ("jpg", "image/jpeg"),
            "PNG": ("png", "image/png"),
            "WEBP": ("webp", "image/webp"),
        }

        raw_bytes = None
        if "frame" in request.FILES:
            upload_obj = request.FILES["frame"]
            if getattr(upload_obj, "size", 0) and upload_obj.size > MAX_EVIDENCE_BYTES:
                return Response(
                    {"detail": "Image frame exceeds the 2MB maximum evidence size limit."},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            raw_bytes = upload_obj.read(MAX_EVIDENCE_BYTES + 1)
        elif "frame_base64" in request.data:
            b64_str = request.data.get("frame_base64")
            if not isinstance(b64_str, str):
                return Response({"detail": "Invalid base64 frame format."}, status=status.HTTP_400_BAD_REQUEST)
            if "," in b64_str:
                b64_str = b64_str.split(",", 1)[1]
            if len(b64_str) > MAX_BASE64_CHARS:
                return Response(
                    {"detail": "Encoded image frame exceeds the 2MB maximum evidence size limit."},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            try:
                raw_bytes = base64.b64decode(b64_str, validate=True)
            except Exception:
                return Response({"detail": "Invalid base64 frame encoding."}, status=status.HTTP_400_BAD_REQUEST)

        if not raw_bytes:
            return Response({"detail": "No image frame provided."}, status=status.HTTP_400_BAD_REQUEST)

        if len(raw_bytes) > MAX_EVIDENCE_BYTES:
            return Response(
                {"detail": "Decoded image frame exceeds the 2MB maximum evidence size limit."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        # Decode and validate real raster image (prevents arbitrary binary / SVG / XSS / bomb uploads)
        try:
            with Image.open(io.BytesIO(raw_bytes)) as img:
                img_format = (img.format or "").upper()
                width, height = img.size
                img.verify()
        except (UnidentifiedImageError, Exception):
            return Response(
                {"detail": "Uploaded frame is not a valid supported image (JPEG, PNG, or WEBP required)."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        if img_format not in ALLOWED_IMAGE_FORMATS:
            return Response(
                {"detail": f"Unsupported image format '{img_format}'. Allowed formats: JPEG, PNG, WEBP."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        if width < 1 or height < 1 or width > 3840 or height > 2160:
            return Response(
                {"detail": f"Image dimensions {width}x{height} exceed allowed bounds (max 3840x2160)."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        file_ext, mime_type = ALLOWED_IMAGE_FORMATS[img_format]

        evidence_type = str(
            request.data.get("evidence_type") or ProctoringEvidence.EvidenceType.WEBCAM_SNAPSHOT
        ).strip().upper()
        if evidence_type not in set(ProctoringEvidence.EvidenceType.values):
            return Response(
                {"detail": f"Invalid evidence_type '{evidence_type}'."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        related_event_id = request.data.get("related_event_id")
        related_event = None
        if related_event_id:
            try:
                related_event = session.events.filter(id=related_event_id).first()
            except Exception:
                related_event = None

        raw_meta = request.data.get("metadata", {})
        if isinstance(raw_meta, str):
            try:
                raw_meta = json.loads(raw_meta)
            except Exception:
                raw_meta = {}
        if not isinstance(raw_meta, dict):
            raw_meta = {}
        if len(json.dumps(raw_meta)) > 16_384:
            return Response(
                {"detail": "Evidence metadata exceeds maximum 16KB size limit."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        saved = ProctoringEvidenceStorageService.save_snapshot(
            session_id=session.id,
            raw_bytes=raw_bytes,
            filename_prefix=evidence_type.lower(),
            file_extension=file_ext,
            content_type=mime_type,
        )

        evidence = ProctoringEvidence.objects.create(
            proctoring_session=session,
            related_event=related_event,
            evidence_type=evidence_type,
            storage_path=saved["storage_path"],
            storage_type=saved["storage_type"],
            metadata={
                **raw_meta,
                "validated_format": img_format,
                "width": width,
                "height": height,
                "size_bytes": len(raw_bytes),
            },
        )

        return Response({
            "success": True,
            "evidence_id": str(evidence.id),
            "evidence_type": evidence.evidence_type,
            "storage_type": evidence.storage_type,
            "captured_at": evidence.captured_at,
        }, status=status.HTTP_201_CREATED)


class ProctoringSessionStatusView(APIView):
    """
    Returns current proctoring session state, active warnings, and risk score.
    """
    authentication_classes = [CandidateAssessmentAuthentication]
    permission_classes = [AllowAny]

    def get(self, request, session_id):
        session = get_object_or_404(ProctoringSession, id=session_id)
        auth_error = _authorize_proctoring_attempt(request, session.assessment_session)
        if auth_error is not None:
            return auth_error

        serializer = ProctoringSessionSerializer(session)
        return Response(serializer.data, status=status.HTTP_200_OK)


class ProctoringSessionEndView(APIView):
    """
    Finalizes the proctoring session upon assessment submission.
    """
    authentication_classes = [CandidateAssessmentAuthentication]
    permission_classes = [AllowAny]

    def post(self, request, session_id):
        session = get_object_or_404(ProctoringSession, id=session_id)
        auth_error = _authorize_proctoring_attempt(request, session.assessment_session)
        if auth_error is not None:
            return auth_error

        session.status = ProctoringSession.SessionStatus.COMPLETED
        session.ended_at = timezone.now()
        session.save(update_fields=["status", "ended_at", "updated_at"])

        ProctoringEvent.objects.create(
            proctoring_session=session,
            event_type=ProctoringEvent.EventType.SESSION_TERMINATED,
            severity=ProctoringEvent.Severity.INFO,
        )

        return Response({
            "success": True,
            "status": session.status,
            "ended_at": session.ended_at,
        }, status=status.HTTP_200_OK)


class PublicAppearanceConfigView(APIView):
    """
    Exposes global non-sensitive UI appearance flags (e.g. enable_advanced_animations)
    so student, login, and admin routes synchronize animation preferences cleanly.
    """
    permission_classes = [AllowAny]

    def get(self, request):
        from .signals import PUBLIC_APPEARANCE_CACHE_KEY
        cached = _safe_cache_get(PUBLIC_APPEARANCE_CACHE_KEY)
        if cached is not None:
            resp = Response(cached, status=status.HTTP_200_OK)
            resp["Cache-Control"] = "public, max-age=60"
            return resp
        config = AssessmentConfig.objects.filter(is_active=True).order_by("-updated_at").first()
        enabled = bool(getattr(config, "enable_advanced_animations", True)) if config else True
        payload = {"enable_advanced_animations": enabled}
        _safe_cache_set(PUBLIC_APPEARANCE_CACHE_KEY, payload, timeout=60)
        resp = Response(payload, status=status.HTTP_200_OK)
        resp["Cache-Control"] = "public, max-age=60"
        return resp

