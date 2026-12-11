from collections import defaultdict
import csv
import io
import json
import re
import uuid
from rest_framework.views import APIView
from rest_framework.response import Response
from rest_framework import status
from rest_framework.parsers import MultiPartParser, FormParser, JSONParser
from django.db import transaction
from django.db.models import Q, Count, Avg, Prefetch, Exists, OuterRef, Case, When, IntegerField
from django.shortcuts import get_object_or_404
from django.utils import timezone

from .models import (
    Candidate,
    College,
    Department,
    CollegeSection,
    Assessment,
    AssessmentAttempt,
    AssessmentPdfDocument,
    AttemptQuestionSnapshot,
    QuestionBank,
    ProgrammingQuestion,
    ProgrammingTestCase,
    CodeSubmission,
    AssessmentConfig,
    IntegrityEvent,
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
)
from .storage_service import ProctoringEvidenceStorageService
from .admin_permissions import IsCSLAdminUser
from .csv_importer import decode_csv_bytes, parse_and_validate_csv, SUPPORTED_ENCODINGS
from .tokens import generate_candidate_token
from .services import start_assessment_for_candidate, recalculate_attempt_coding_scores
import openpyxl
from openpyxl.styles import Font, PatternFill, Alignment, Border, Side
from openpyxl.utils import get_column_letter
from .admin_serializers import (
    AdminCollegeListSerializer,
    AdminCollegeDetailSerializer,
    AdminCollegeCreateUpdateSerializer,
    AdminDepartmentSerializer,
    AdminDepartmentCreateUpdateSerializer,
    AdminCollegeSectionSerializer,
    AdminCollegeSectionCreateUpdateSerializer,
    AdminAssessmentListSerializer,
    AdminAssessmentDetailSerializer,
    AdminAssessmentCreateUpdateSerializer,
    AdminAssessmentAuditLogSerializer,
    AdminCandidateSerializer,
    AdminCandidateDetailSerializer,
    AdminQuestionSerializer,
    AdminQuestionBulkUpdateSerializer,
    AdminAssessmentConfigSerializer,
    AdminLiveAttemptSerializer,
    AdminAttemptReviewSerializer,
    AdminResultSerializer,
    AdminIntegrityEventSerializer,
    AdminAssessmentSectionSerializer,
    AdminAssessmentSectionAllocationSerializer,
    AdminQuestionPoolSerializer,
    AdminQuestionPoolDetailSerializer,
    AdminQuestionPoolItemSerializer,
    AdminAssessmentPoolSourceSerializer,
    AdminAccessGrantSerializer,
    AdminRecoveryEventSerializer,
    AdminDriveListSerializer,
    AdminDriveDetailSerializer,
    AdminDriveCreateUpdateSerializer,
    AdminDriveAssessmentSerializer,
    AdminDriveRegistrationSerializer,
    AdminDriveInvitationSerializer,
    AdminProctoringSessionListSerializer,
    AdminProctoringSessionDetailSerializer,
    AdminProctoringEventSerializer,
    AdminProctoringEvidenceSerializer,
    AdminProctoringReviewActionSerializer,
)
from .question_type_utils import (
    POOL_QUESTION_TYPES,
    get_question_canonical_type,
    get_payload_canonical_type,
    get_pool_type_breakdown,
    ensure_pool_accepts_type,
    ensure_pool_accepts_questions,
)
from .section_resolution_service import (
    SectionDirectoryLookup,
    inspect_sections_against_directory,
    parse_section_mapping,
    resolve_section_for_import_item,
    validate_section_resolution_decisions,
)
from .section_inheritance_service import inherit_sections_from_pool_source
from django.http import HttpResponse
from .services import (
    prepare_assessment,
    open_assessment,
    close_assessment,
    archive_assessment,
    assign_colleges_to_assessment,
    assign_questions_to_assessment,
    remove_questions_from_assessment,
    release_assessment_results,
    unrelease_assessment_results,
    import_candidates_from_csv,
    log_assessment_audit,
    undo_administrative_action,
)


class AdminMeView(APIView):
    permission_classes = [IsCSLAdminUser]

    def get(self, request):
        user = request.user
        return Response({
            "email": user.email,
            "name": user.first_name or user.username or "Administrator",
            "role": getattr(user, "role", "ADMIN"),
            "is_staff": user.is_staff,
            "is_superuser": user.is_superuser,
        })


class AdminStatsView(APIView):
    permission_classes = [IsCSLAdminUser]

    def get(self, request):
        from django.core.cache import cache
        bypass_cache = request.query_params.get("fresh") == "true"
        cache_key = "csl:admin:stats:v2"
        if not bypass_cache:
            cached = cache.get(cache_key)
            if cached is not None:
                return Response(cached)

        colleges_count = College.objects.count()
        drive_agg = Drive.objects.aggregate(
            total=Count("id"),
            active=Count("id", filter=Q(status=Drive.Status.ACTIVE)),
        )
        drives_count = drive_agg["total"] or 0
        active_drives_count = drive_agg["active"] or 0

        ass_agg = Assessment.objects.aggregate(
            total=Count("id"),
            open_cnt=Count("id", filter=Q(status=Assessment.Status.OPEN)),
        )
        assessments_count = ass_agg["total"] or 0
        open_assessments_count = ass_agg["open_cnt"] or 0

        candidates_count = Candidate.objects.count()

        attempt_agg = AssessmentAttempt.objects.filter(is_simulation=False).aggregate(
            total=Count("id"),
            in_progress=Count("id", filter=Q(state=AssessmentAttempt.State.IN_PROGRESS)),
            submitted=Count(
                "id",
                filter=Q(
                    state__in=[
                        AssessmentAttempt.State.SUBMITTED,
                        AssessmentAttempt.State.COMPLETED_PENDING_MANUAL_EVALUATION,
                        AssessmentAttempt.State.AUTO_SUBMITTED,
                    ]
                ),
            ),
            timed_out=Count("id", filter=Q(state=AssessmentAttempt.State.TIMED_OUT)),
            flagged=Count("id", filter=Q(Q(state=AssessmentAttempt.State.FLAGGED_FOR_REVIEW) | Q(is_flagged=True))),
        )
        attempts_count = attempt_agg["total"] or 0
        in_progress_count = attempt_agg["in_progress"] or 0
        submitted_count = attempt_agg["submitted"] or 0
        timed_out_count = attempt_agg["timed_out"] or 0
        flagged_count = attempt_agg["flagged"] or 0

        q_agg = QuestionBank.objects.aggregate(
            total_global=Count("id", filter=Q(is_global=True), distinct=True),
            active_global=Count("id", filter=Q(is_global=True, is_active=True), distinct=True),
            aptitude_global=Count(
                "id",
                filter=Q(is_global=True, is_active=True)
                & (Q(section_type__iexact=QuestionBank.SectionType.APTITUDE) | Q(section__code__iexact="APTITUDE")),
                distinct=True,
            ),
            coding_global=Count(
                "id",
                filter=Q(is_global=True, is_active=True)
                & (
                    Q(assessment_type__iexact="CODING")
                    | Q(section_type__iexact=QuestionBank.SectionType.CODING)
                    | Q(section__code__iexact="CODING")
                    | Q(programming_details__isnull=False)
                ),
                distinct=True,
            ),
            unassigned_global=Count("id", filter=Q(is_global=True, is_active=True, pool_items__isnull=True), distinct=True),
            pool_only_active=Count("id", filter=Q(is_global=False, is_active=True), distinct=True),
        )
        total_questions = q_agg["total_global"] or 0
        active_questions = q_agg["active_global"] or 0
        aptitude_questions_count = q_agg["aptitude_global"] or 0
        coding_questions_count = q_agg["coding_global"] or 0
        unassigned_questions_count = q_agg["unassigned_global"] or 0
        pool_only_questions_count = q_agg["pool_only_active"] or 0

        pool_agg = QuestionPool.objects.annotate(q_count=Count("items")).aggregate(
            total=Count("id"),
            active=Count("id", filter=Q(is_active=True)),
            empty=Count("id", filter=Q(q_count=0)),
            low=Count("id", filter=Q(q_count__lt=10, is_active=True)),
        )
        pools_count = pool_agg["total"] or 0
        active_pools_count = pool_agg["active"] or 0
        action_required_pools_count = pool_agg["empty"] or 0
        pools_requiring_questions = pool_agg["low"] or 0

        ie_agg = IntegrityEvent.objects.filter(
            attempt__is_simulation=False,
            attempt__candidate__is_simulation=False,
        ).aggregate(
            total=Count("id"),
            unreviewed=Count("id", filter=Q(is_reviewed=False)),
            reviewed=Count("id", filter=Q(is_reviewed=True)),
        )
        integrity_events_count = ie_agg["total"] or 0
        unreviewed_integrity_count = ie_agg["unreviewed"] or 0
        reviewed_integrity_count = ie_agg["reviewed"] or 0

        recent_activities = []
        for log in AssessmentAuditLog.objects.select_related("performed_by").order_by("-timestamp")[:15]:
            recent_activities.append({
                "id": log.id,
                "action": log.action,
                "action_display": log.get_action_display(),
                "entity_type": log.entity_type,
                "entity_id": str(log.entity_id),
                "performed_by_name": log.performed_by_name or (log.performed_by.email if log.performed_by else "System"),
                "created_at": log.timestamp.isoformat(),
                "is_reversible": log.is_reversible,
                "reversal_status": log.reversal_status,
                "can_undo": log.is_reversible and log.reversal_status == AssessmentAuditLog.ReversalStatus.REVERSIBLE,
            })

        payload = {
            "colleges_count": colleges_count,
            "drives_count": drives_count,
            "active_drives_count": active_drives_count,
            "assessments_count": assessments_count,
            "open_assessments_count": open_assessments_count,
            "active_assessments_count": open_assessments_count,
            "candidates_count": candidates_count,
            "attempts_count": attempts_count,
            "in_progress_count": in_progress_count,
            "submitted_count": submitted_count,
            "timed_out_count": timed_out_count,
            "flagged_count": flagged_count,
            "aptitude_questions_count": aptitude_questions_count,
            "coding_questions_count": coding_questions_count,
            "total_questions_count": total_questions,
            "pools_count": pools_count,
            "active_pools_count": active_pools_count,
            "action_required_pools_count": action_required_pools_count,
            "unassigned_questions_count": unassigned_questions_count,
            "integrity_events_count": integrity_events_count,
            "unreviewed_integrity_count": unreviewed_integrity_count,
            "question_bank_health": {
                "total_questions": total_questions,
                "active_questions": active_questions,
                "pool_only_questions": pool_only_questions_count,
                "total_pools": pools_count,
                "active_pools": active_pools_count,
                "unassigned_questions": unassigned_questions_count,
                "pools_requiring_questions": pools_requiring_questions,
                "status": "OK" if unassigned_questions_count == 0 else "Action Required",
                "overall_status": "OK" if unassigned_questions_count == 0 else "Action Required",
            },
            "integrity_summary": {
                "total_events": integrity_events_count,
                "pending_review": unreviewed_integrity_count,
                "reviewed": reviewed_integrity_count,
                "flagged_attempts": flagged_count,
                "status": "Action Required!" if unreviewed_integrity_count > 0 or flagged_count > 0 else "OK",
            },
            "recent_activities": recent_activities,
        }
        cache.set(cache_key, payload, timeout=30)
        return Response(payload)


# ==============================================================================
# COLLEGES MODULE
# ==============================================================================

class AdminCollegeListView(APIView):
    permission_classes = [IsCSLAdminUser]

    def get(self, request):
        from django.db.models import Count
        queryset = College.objects.annotate(
            annotated_candidates_count=Count("candidates", distinct=True),
            annotated_assessments_count=Count("assigned_assessments", distinct=True),
            annotated_active_departments_count=Count(
                "departments",
                filter=Q(departments__is_active=True),
                distinct=True,
            ),
            annotated_active_attempts_count=Count(
                "candidates__attempts",
                filter=Q(
                    candidates__attempts__state__in=[
                        AssessmentAttempt.State.CREATED,
                        AssessmentAttempt.State.IN_PROGRESS,
                    ]
                ),
                distinct=True,
            ),
        ).order_by("name")

        search = request.query_params.get("search", "").strip()
        if search:
            queryset = queryset.filter(
                Q(name__icontains=search)
                | Q(code__icontains=search)
                | Q(location__icontains=search)
                | Q(district__icontains=search)
                | Q(city__icontains=search)
                | Q(contact_email__icontains=search)
            )

        district = request.query_params.get("district", "").strip()
        if district:
            queryset = queryset.filter(district__iexact=district)

        is_active = request.query_params.get("is_active", "").strip()
        if is_active.lower() in ["true", "1"]:
            queryset = queryset.filter(is_active=True)
        elif is_active.lower() in ["false", "0"]:
            queryset = queryset.filter(is_active=False)

        is_verified = request.query_params.get("is_verified", "").strip()
        if is_verified.lower() in ["true", "1"]:
            queryset = queryset.filter(is_verified=True)
        elif is_verified.lower() in ["false", "0"]:
            queryset = queryset.filter(is_verified=False)

        page = request.query_params.get("page")
        if page:
            from django.core.paginator import Paginator
            try:
                page_size = max(1, min(100, int(request.query_params.get("page_size", 20))))
            except (ValueError, TypeError):
                page_size = 20
            paginator = Paginator(queryset, page_size)
            page_obj = paginator.get_page(page)
            serializer = AdminCollegeListSerializer(page_obj.object_list, many=True)
            return Response({
                "count": paginator.count,
                "num_pages": paginator.num_pages,
                "current_page": page_obj.number,
                "has_next": page_obj.has_next(),
                "has_previous": page_obj.has_previous(),
                "results": serializer.data,
            })

        serializer = AdminCollegeListSerializer(queryset, many=True)
        return Response(serializer.data)

    def post(self, request):
        serializer = AdminCollegeCreateUpdateSerializer(data=request.data)
        if not serializer.is_valid():
            return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)

        college = serializer.save()
        log_assessment_audit(
            action=AssessmentAuditLog.Action.COLLEGE_CREATED,
            entity_type="COLLEGE",
            entity_id=str(college.id),
            user=request.user,
            details={"name": college.name, "code": college.code},
        )
        return Response(AdminCollegeListSerializer(college).data, status=status.HTTP_201_CREATED)


class AdminCollegeDetailView(APIView):
    permission_classes = [IsCSLAdminUser]

    def get(self, request, pk):
        college = get_object_or_404(College, pk=pk)
        return Response(AdminCollegeDetailSerializer(college).data)

    def patch(self, request, pk):
        college = get_object_or_404(College, pk=pk)
        serializer = AdminCollegeCreateUpdateSerializer(college, data=request.data, partial=True)
        if not serializer.is_valid():
            return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)

        updated_college = serializer.save()
        log_assessment_audit(
            action=AssessmentAuditLog.Action.COLLEGE_UPDATED,
            entity_type="COLLEGE",
            entity_id=str(college.id),
            user=request.user,
            details={"updated_fields": list(request.data.keys())},
        )
        return Response(AdminCollegeDetailSerializer(updated_college).data)

    def delete(self, request, pk):
        college = get_object_or_404(College, pk=pk)
        name = college.name
        code = college.code
        with transaction.atomic():
            # Check for existing attempts under this college
            active_attempts = AssessmentAttempt.objects.filter(candidate__college_ref=college).count()
            if active_attempts > 0:
                return Response(
                    {"detail": f"Cannot delete college '{name}' because {active_attempts} candidate assessment attempt(s) are associated with it. Please deactivate the college instead."},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            
            # Remove associated candidates if no attempts exist
            Candidate.objects.filter(college_ref=college).delete()
            college.delete()

            log_assessment_audit(
                action=AssessmentAuditLog.Action.COLLEGE_STATUS_TOGGLED,
                entity_type="COLLEGE",
                entity_id=str(pk),
                user=request.user,
                details={"deleted": True, "name": name, "code": code},
            )

        return Response({"message": f"College '{name}' ({code}) deleted successfully."}, status=status.HTTP_200_OK)


class AdminCollegeDepartmentsView(APIView):
    """
    Lists and creates academic Departments under a specific College.
    Prevents duplicate department names within the same college.
    """
    permission_classes = [IsCSLAdminUser]

    def get(self, request, college_id):
        college = get_object_or_404(College, pk=college_id)
        depts = (
            Department.objects.filter(college=college)
            .prefetch_related("sections")
            .annotate(
                annotated_sections_count=Count("sections", distinct=True),
                annotated_candidates_count=Count(
                    "candidates",
                    filter=Q(candidates__is_simulation=False),
                    distinct=True,
                ),
            )
            .order_by("name")
        )
        return Response(AdminDepartmentSerializer(depts, many=True).data)

    def post(self, request, college_id):
        college = get_object_or_404(College, pk=college_id)
        serializer = AdminDepartmentCreateUpdateSerializer(
            data=request.data,
            context={"college": college},
        )
        if not serializer.is_valid():
            return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)

        dept = serializer.save(college=college)
        log_assessment_audit(
            action=AssessmentAuditLog.Action.DEPARTMENT_CREATED,
            entity_type="COLLEGE",
            entity_id=str(college.id),
            user=request.user,
            details={"department_id": dept.id, "department_name": dept.name},
        )
        return Response(AdminDepartmentSerializer(dept).data, status=status.HTTP_201_CREATED)


class AdminDepartmentDetailView(APIView):
    """
    Retrieve, rename, or activate/deactivate an academic Department safely.
    """
    permission_classes = [IsCSLAdminUser]

    def get(self, request, pk):
        dept = get_object_or_404(Department.objects.prefetch_related("sections"), pk=pk)
        return Response(AdminDepartmentSerializer(dept).data)

    def patch(self, request, pk):
        dept = get_object_or_404(Department, pk=pk)
        old_name = dept.name
        serializer = AdminDepartmentCreateUpdateSerializer(
            dept,
            data=request.data,
            partial=True,
            context={"college": dept.college},
        )
        if not serializer.is_valid():
            return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)

        with transaction.atomic():
            updated = serializer.save()
            if updated.name != old_name:
                Candidate.objects.filter(department_ref=updated).update(department=updated.name)
            log_assessment_audit(
                action=AssessmentAuditLog.Action.DEPARTMENT_UPDATED,
                entity_type="COLLEGE",
                entity_id=str(updated.college_id),
                user=request.user,
                details={
                    "department_id": updated.id,
                    "old_name": old_name,
                    "new_name": updated.name,
                    "is_active": updated.is_active,
                },
            )
        return Response(AdminDepartmentSerializer(updated).data)


class AdminDepartmentToggleStatusView(APIView):
    permission_classes = [IsCSLAdminUser]

    def post(self, request, pk):
        dept = get_object_or_404(Department, pk=pk)
        dept.is_active = not dept.is_active
        dept.save(update_fields=["is_active", "updated_at"])
        log_assessment_audit(
            action=AssessmentAuditLog.Action.DEPARTMENT_UPDATED,
            entity_type="COLLEGE",
            entity_id=str(dept.college_id),
            user=request.user,
            details={"department_id": dept.id, "department_name": dept.name, "is_active": dept.is_active},
        )
        return Response(AdminDepartmentSerializer(dept).data)


class AdminDepartmentSectionsView(APIView):
    """
    Lists and creates Sections under a specific Department.
    Prevents duplicate section names within the same department.
    """
    permission_classes = [IsCSLAdminUser]

    def get(self, request, department_id):
        dept = get_object_or_404(Department, pk=department_id)
        sections = (
            CollegeSection.objects.filter(department=dept)
            .annotate(
                annotated_candidates_count=Count(
                    "candidates",
                    filter=Q(candidates__is_simulation=False),
                    distinct=True,
                ),
            )
            .order_by("name")
        )
        return Response(AdminCollegeSectionSerializer(sections, many=True).data)

    def post(self, request, department_id):
        dept = get_object_or_404(Department, pk=department_id)
        serializer = AdminCollegeSectionCreateUpdateSerializer(
            data=request.data,
            context={"department": dept},
        )
        if not serializer.is_valid():
            return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)

        section = serializer.save(department=dept)
        log_assessment_audit(
            action=AssessmentAuditLog.Action.SECTION_CREATED,
            entity_type="COLLEGE",
            entity_id=str(dept.college_id),
            user=request.user,
            details={"department_id": dept.id, "section_id": section.id, "section_name": section.name},
        )
        return Response(AdminCollegeSectionSerializer(section).data, status=status.HTTP_201_CREATED)


class AdminCollegeSectionDetailView(APIView):
    """
    Retrieve, rename, or activate/deactivate a CollegeSection safely.
    """
    permission_classes = [IsCSLAdminUser]

    def get(self, request, pk):
        section = get_object_or_404(CollegeSection, pk=pk)
        return Response(AdminCollegeSectionSerializer(section).data)

    def patch(self, request, pk):
        section = get_object_or_404(CollegeSection.objects.select_related("department"), pk=pk)
        old_name = section.name
        serializer = AdminCollegeSectionCreateUpdateSerializer(
            section,
            data=request.data,
            partial=True,
            context={"department": section.department},
        )
        if not serializer.is_valid():
            return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)

        updated = serializer.save()
        log_assessment_audit(
            action=AssessmentAuditLog.Action.SECTION_UPDATED,
            entity_type="COLLEGE",
            entity_id=str(updated.department.college_id),
            user=request.user,
            details={
                "section_id": updated.id,
                "old_name": old_name,
                "new_name": updated.name,
                "is_active": updated.is_active,
            },
        )
        return Response(AdminCollegeSectionSerializer(updated).data)


class AdminCollegeSectionToggleStatusView(APIView):
    permission_classes = [IsCSLAdminUser]

    def post(self, request, pk):
        section = get_object_or_404(CollegeSection.objects.select_related("department"), pk=pk)
        section.is_active = not section.is_active
        section.save(update_fields=["is_active", "updated_at"])
        log_assessment_audit(
            action=AssessmentAuditLog.Action.SECTION_UPDATED,
            entity_type="COLLEGE",
            entity_id=str(section.department.college_id),
            user=request.user,
            details={"section_id": section.id, "section_name": section.name, "is_active": section.is_active},
        )
        return Response(AdminCollegeSectionSerializer(section).data)


class AdminCollegeBulkDeleteView(APIView):
    """
    Bulk deletion for college institutions.
    Deletes colleges with 0 candidate attempts; blocks colleges with existing candidate attempts.
    """
    permission_classes = [IsCSLAdminUser]

    def post(self, request):
        ids = request.data.get("ids", [])
        if not ids or not isinstance(ids, list):
            return Response({"detail": "A non-empty list of college IDs is required."}, status=status.HTTP_400_BAD_REQUEST)

        valid_ids = []
        for raw_id in ids:
            try:
                valid_ids.append(int(raw_id))
            except (ValueError, TypeError):
                continue

        if not valid_ids:
            return Response({"detail": "No valid college IDs provided."}, status=status.HTTP_400_BAD_REQUEST)

        deleted_ids = []
        blocked_colleges = []

        with transaction.atomic():
            colleges = College.objects.filter(id__in=valid_ids)
            for c in colleges:
                active_attempts = AssessmentAttempt.objects.filter(candidate__college_ref=c).count()
                if active_attempts > 0:
                    blocked_colleges.append({
                        "id": c.id,
                        "name": c.name,
                        "attempts_count": active_attempts,
                    })
                else:
                    Candidate.objects.filter(college_ref=c).delete()
                    c.delete()
                    deleted_ids.append(c.id)

        log_assessment_audit(
            action=AssessmentAuditLog.Action.COLLEGES_BULK_DELETED,
            entity_type="COLLEGE",
            entity_id="BULK",
            user=request.user,
            details={"deleted_ids": deleted_ids, "blocked_count": len(blocked_colleges)},
        )

        msg = f"Deleted {len(deleted_ids)} institution(s)."
        if blocked_colleges:
            msg += f" {len(blocked_colleges)} institution(s) could not be deleted because candidate attempts exist. Please deactivate them instead."

        return Response({
            "message": msg,
            "deleted_count": len(deleted_ids),
            "blocked_count": len(blocked_colleges),
            "deleted_ids": deleted_ids,
            "blocked_colleges": blocked_colleges,
        }, status=status.HTTP_200_OK)


class AdminCollegeToggleStatusView(APIView):
    permission_classes = [IsCSLAdminUser]

    def post(self, request, pk):
        college = get_object_or_404(College, pk=pk)

        if not college.departments.filter(is_active=True).exists():
            return Response(
                {"detail": "Setup required — Create at least one active department before importing candidates for this college."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        college.is_active = not college.is_active
        college.save(update_fields=["is_active", "updated_at"])

        log_assessment_audit(
            action=AssessmentAuditLog.Action.COLLEGE_STATUS_TOGGLED,
            entity_type="COLLEGE",
            entity_id=str(college.id),
            user=request.user,
            details={"is_active": college.is_active},
        )
        return Response({
            "id": college.id,
            "is_active": college.is_active,
            "message": f"College '{college.name}' is now {'active' if college.is_active else 'inactive'}.",
        })


class AdminCollegeImportCandidatesView(APIView):
    permission_classes = [IsCSLAdminUser]

    def post(self, request, pk):
        college = get_object_or_404(College, pk=pk)

        if not college.departments.filter(is_active=True).exists():
            return Response(
                {"detail": "Setup required — Create at least one active department before importing candidates for this college."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        file_obj = request.FILES.get("file")
        csv_text = request.data.get("csv_content", "")

        if file_obj:
            try:
                decoded = file_obj.read().decode("utf-8")
                csv_data = decoded
            except Exception as e:
                return Response({"detail": f"Failed to read CSV file: {str(e)}"}, status=status.HTTP_400_BAD_REQUEST)
        elif csv_text:
            csv_data = csv_text
        else:
            return Response({"detail": "Please provide a CSV file or csv_content string."}, status=status.HTTP_400_BAD_REQUEST)

        try:
            result = import_candidates_from_csv(college, csv_data, user=request.user)
            return Response(result, status=status.HTTP_200_OK)
        except Exception as e:
            detail = getattr(e, "detail", str(e))
            return Response({"detail": detail}, status=status.HTTP_400_BAD_REQUEST)


# ==============================================================================
# ASSESSMENTS MODULE
# ==============================================================================

def _build_admin_assessment_queryset():
    return (
        Assessment.objects.select_related("pdf_document")
        .annotate(
            annotated_eligible_candidates_count=Count("eligible_candidates", distinct=True),
            annotated_attempts_count=Count("attempts", distinct=True),
            annotated_in_progress_count=Count(
                "attempts",
                filter=Q(attempts__state__in=[AssessmentAttempt.State.CREATED, AssessmentAttempt.State.IN_PROGRESS]),
                distinct=True,
            ),
            annotated_submitted_count=Count(
                "attempts",
                filter=Q(
                    attempts__state__in=[
                        AssessmentAttempt.State.SUBMITTED,
                        AssessmentAttempt.State.COMPLETED_PENDING_MANUAL_EVALUATION,
                    ]
                ),
                distinct=True,
            ),
            annotated_started_attempts_count=Count(
                "attempts",
                filter=Q(attempts__started_at__isnull=False, attempts__is_simulation=False),
                distinct=True,
            ),
        )
        .prefetch_related(
            "eligible_colleges",
            Prefetch("assessment_drives", queryset=DriveAssessment.objects.select_related("drive")),
            "section_allocations__section",
            Prefetch(
                "questions",
                queryset=QuestionBank.objects.filter(is_active=True)
                .select_related("section")
                .only("id", "section_id", "section_type", "is_active"),
            ),
            Prefetch(
                "pool_sources",
                queryset=AssessmentPoolSource.objects.filter(pool__is_active=True)
                .select_related("pool", "section")
                .prefetch_related(
                    Prefetch(
                        "pool__items",
                        queryset=QuestionPoolItem.objects.filter(question__is_active=True)
                        .select_related("question__section")
                        .only(
                            "id",
                            "pool_id",
                            "question_id",
                            "question__id",
                            "question__section_id",
                            "question__section_type",
                            "question__is_active",
                        ),
                    )
                ),
            ),
            "pool_section_mappings__source_section",
            "pool_section_mappings__target_section",
            "pool_section_mappings__pool_source",
        )
    )


class AdminAssessmentListView(APIView):
    permission_classes = [IsCSLAdminUser]
    parser_classes = [MultiPartParser, FormParser, JSONParser]

    def get(self, request):
        queryset = _build_admin_assessment_queryset().order_by("-created_at")
        status_param = request.query_params.get("status", "").strip().upper()
        if status_param in Assessment.Status.values:
            queryset = queryset.filter(status=status_param)

        search = request.query_params.get("search", "").strip()
        if search:
            queryset = queryset.filter(
                Q(code__icontains=search) | Q(title__icontains=search) | Q(description__icontains=search)
            )

        serializer = AdminAssessmentListSerializer(queryset, many=True)
        return Response(serializer.data)

    def post(self, request):
        serializer = AdminAssessmentCreateUpdateSerializer(data=request.data, context={"request": request})
        if not serializer.is_valid():
            return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)

        drive_ids = serializer.validated_data.pop("drive_ids", None)
        if drive_ids is None and "drive_ids" in request.data:
            if hasattr(request.data, "getlist"):
                raw_drives = request.data.getlist("drive_ids")
                if len(raw_drives) == 1 and isinstance(raw_drives[0], str) and "," in raw_drives[0]:
                    drive_ids = [x.strip() for x in raw_drives[0].split(",") if x.strip()]
                else:
                    drive_ids = raw_drives
            else:
                drive_ids = request.data.get("drive_ids", [])
        if isinstance(drive_ids, str):
            drive_ids = [x.strip() for x in drive_ids.split(",") if x.strip()]

        with transaction.atomic():
            assessment = serializer.save(
                status=Assessment.Status.DRAFT,
                created_by=request.user,
            )

            if drive_ids:
                has_drives = False
                for d_id in drive_ids:
                    drive_obj = Drive.objects.filter(id=d_id).first()
                    if drive_obj:
                        DriveAssessment.objects.get_or_create(
                            drive=drive_obj,
                            assessment=assessment,
                            defaults={"created_by": request.user},
                        )
                        has_drives = True
                if has_drives:
                    assessment.is_standalone = False
                    assessment.save(update_fields=["is_standalone"])

            log_assessment_audit(
                action=AssessmentAuditLog.Action.ASSESSMENT_CREATED,
                entity_type="ASSESSMENT",
                entity_id=str(assessment.id),
                user=request.user,
                details={"code": assessment.code, "title": assessment.title},
            )

        created_prefetched = _build_admin_assessment_queryset().get(pk=assessment.pk)
        return Response(AdminAssessmentDetailSerializer(created_prefetched).data, status=status.HTTP_201_CREATED)


class AdminAssessmentDetailView(APIView):
    permission_classes = [IsCSLAdminUser]
    parser_classes = [MultiPartParser, FormParser, JSONParser]

    def get(self, request, pk):
        assessment = get_object_or_404(
            _build_admin_assessment_queryset(),
            pk=pk,
        )
        return Response(AdminAssessmentDetailSerializer(assessment).data)

    def patch(self, request, pk):
        assessment = get_object_or_404(Assessment, pk=pk)

        # Section 3.3: Backend lock when attempts exist
        has_started_attempts = assessment.attempts.filter(started_at__isnull=False, is_simulation=False).exists()
        if has_started_attempts:
            critical_fields = {
                "total_marks",
                "duration_minutes",
                "delivery_mode",
                "aptitude_count",
                "coding_count",
                "passing_marks",
                "passing_percentage",
                "sections",
            }
            attempted_critical = set(request.data.keys()) & critical_fields
            if attempted_critical:
                return Response(
                    {
                        "detail": f"Assessment configuration cannot be modified because candidate attempts have already started for this assessment. Locked settings: {', '.join(sorted(attempted_critical))}."
                    },
                    status=status.HTTP_400_BAD_REQUEST,
                )

        serializer = AdminAssessmentCreateUpdateSerializer(assessment, data=request.data, partial=True, context={"request": request})
        if not serializer.is_valid():
            return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)

        college_ids = serializer.validated_data.pop("eligible_college_ids", None)
        drive_ids = serializer.validated_data.pop("drive_ids", None)
        if drive_ids is None and "drive_ids" in request.data:
            if hasattr(request.data, "getlist"):
                raw_drives = request.data.getlist("drive_ids")
                if len(raw_drives) == 1 and isinstance(raw_drives[0], str) and "," in raw_drives[0]:
                    drive_ids = [x.strip() for x in raw_drives[0].split(",") if x.strip()]
                else:
                    drive_ids = raw_drives
            else:
                drive_ids = request.data.get("drive_ids", [])
        if isinstance(drive_ids, str):
            drive_ids = [x.strip() for x in drive_ids.split(",") if x.strip()]

        with transaction.atomic():
            updated = serializer.save()
            if college_ids is not None:
                colleges = College.objects.filter(id__in=college_ids)
                updated.eligible_colleges.set(colleges)

            if drive_ids is not None:
                DriveAssessment.objects.filter(assessment=updated).exclude(drive_id__in=drive_ids).delete()
                has_drives = False
                for d_id in drive_ids:
                    drive_obj = Drive.objects.filter(id=d_id).first()
                    if drive_obj:
                        DriveAssessment.objects.get_or_create(
                            drive=drive_obj,
                            assessment=updated,
                            defaults={"created_by": request.user},
                        )
                        has_drives = True
                updated.is_standalone = not has_drives
                updated.save(update_fields=["is_standalone"])
                updated.refresh_from_db()

            log_assessment_audit(
                action=AssessmentAuditLog.Action.ASSESSMENT_UPDATED,
                entity_type="ASSESSMENT",
                entity_id=str(assessment.id),
                user=request.user,
                details={"updated_fields": list(request.data.keys())},
            )

        updated_prefetched = _build_admin_assessment_queryset().get(pk=updated.pk)
        return Response(AdminAssessmentDetailSerializer(updated_prefetched).data)

    def delete(self, request, pk):
        assessment = get_object_or_404(Assessment, pk=pk)
        title = assessment.title
        code = assessment.code

        with transaction.atomic():
            attempts_count = assessment.attempts.count()
            if attempts_count > 0:
                return Response(
                    {"detail": f"Cannot delete assessment '{title}' ({code}) because {attempts_count} candidate attempt(s) are recorded. Please archive the assessment instead."},
                    status=status.HTTP_400_BAD_REQUEST,
                )

            # Clear M2M associations before deletion
            assessment.eligible_colleges.clear()
            assessment.questions.clear()
            assessment.delete()

            log_assessment_audit(
                action=AssessmentAuditLog.Action.ASSESSMENT_ARCHIVED,
                entity_type="ASSESSMENT",
                entity_id=str(pk),
                user=request.user,
                details={"deleted": True, "title": title, "code": code},
            )

        return Response({"message": f"Assessment '{title}' ({code}) deleted successfully."}, status=status.HTTP_200_OK)


class AdminAssessmentBulkDeleteView(APIView):
    """
    Bulk deletion / auto-archival for assessments.
    Assessments with 0 candidate attempts are physically deleted.
    Assessments with existing candidate attempts are safely archived to protect assessment analytics and candidate results.
    """
    permission_classes = [IsCSLAdminUser]

    def post(self, request):
        ids = request.data.get("ids", [])
        if not ids or not isinstance(ids, list):
            return Response({"detail": "A non-empty list of assessment IDs is required."}, status=status.HTTP_400_BAD_REQUEST)

        valid_uuids = []
        for raw_id in ids:
            try:
                valid_uuids.append(uuid.UUID(str(raw_id)))
            except (ValueError, TypeError):
                continue

        if not valid_uuids:
            return Response({"detail": "No valid assessment UUIDs provided."}, status=status.HTTP_400_BAD_REQUEST)

        deleted_ids = []
        archived_ids = []

        with transaction.atomic():
            assessments = Assessment.objects.filter(id__in=valid_uuids)
            for a in assessments:
                if a.attempts.exists():
                    archive_assessment(a, user=request.user)
                    archived_ids.append(str(a.id))
                else:
                    a.eligible_colleges.clear()
                    a.questions.clear()
                    a_id_str = str(a.id)
                    a.delete()
                    deleted_ids.append(a_id_str)

        log_assessment_audit(
            action=AssessmentAuditLog.Action.ASSESSMENTS_BULK_DELETED,
            entity_type="ASSESSMENT",
            entity_id="BULK",
            user=request.user,
            details={"deleted_count": len(deleted_ids), "archived_count": len(archived_ids)},
        )

        return Response({
            "message": f"Processed {len(deleted_ids) + len(archived_ids)} assessment(s): {len(deleted_ids)} deleted, {len(archived_ids)} archived due to attempt history.",
            "deleted_count": len(deleted_ids),
            "archived_count": len(archived_ids),
            "deleted_ids": deleted_ids,
            "archived_ids": archived_ids,
        }, status=status.HTTP_200_OK)


def format_validation_error_response(e: Exception) -> Response:
    """
    Constructs a consistent, structured, human-readable error response
    for administrative action failures without nesting raw object dicts inside 'detail'.
    """
    bank_error = None
    errors_dict = {}
    message = str(e)

    if hasattr(e, "detail"):
        raw_detail = e.detail
        if isinstance(raw_detail, dict):
            errors_dict = {k: str(v) for k, v in raw_detail.items()}
            if "bank_error" in raw_detail:
                bank_error = str(raw_detail["bank_error"])
                message = bank_error
            elif "detail" in raw_detail:
                message = str(raw_detail["detail"])
            else:
                first_val = next(iter(raw_detail.values()))
                message = str(first_val[0] if isinstance(first_val, list) and first_val else first_val)
        elif isinstance(raw_detail, list):
            message = "; ".join(str(item) for item in raw_detail)
            errors_dict = {"non_field_errors": message}
        else:
            message = str(raw_detail)
            errors_dict = {"detail": message}
    elif hasattr(e, "message_dict"):
        errors_dict = {k: "; ".join(v) if isinstance(v, list) else str(v) for k, v in e.message_dict.items()}
        if "bank_error" in errors_dict:
            bank_error = errors_dict["bank_error"]
            message = bank_error
        elif "detail" in errors_dict:
            message = errors_dict["detail"]
        else:
            message = "; ".join(f"{k}: {v}" for k, v in errors_dict.items())
    elif hasattr(e, "messages"):
        message = "; ".join(str(m) for m in e.messages)
        errors_dict = {"non_field_errors": message}

    payload = {
        "detail": message,
        "errors": errors_dict,
    }
    if bank_error:
        payload["bank_error"] = bank_error

    return Response(payload, status=status.HTTP_400_BAD_REQUEST)


class AdminAssessmentPrepareView(APIView):
    permission_classes = [IsCSLAdminUser]

    def post(self, request, pk):
        assessment = get_object_or_404(Assessment, pk=pk)
        try:
            assessment = prepare_assessment(assessment, user=request.user)
            return Response({
                "message": f"Assessment '{assessment.title}' verified and marked READY.",
                "status": assessment.status,
            })
        except Exception as e:
            return format_validation_error_response(e)


class AdminAssessmentOpenView(APIView):
    permission_classes = [IsCSLAdminUser]

    def post(self, request, pk):
        assessment = get_object_or_404(Assessment, pk=pk)
        try:
            assessment = open_assessment(assessment, user=request.user)
            return Response({
                "message": f"Assessment '{assessment.title}' is now OPEN and accepting candidate attempts.",
                "status": assessment.status,
                "opened_at": assessment.opened_at,
            })
        except Exception as e:
            return format_validation_error_response(e)


class AdminAssessmentCloseView(APIView):
    permission_classes = [IsCSLAdminUser]

    def post(self, request, pk):
        assessment = get_object_or_404(Assessment, pk=pk)
        close_policy = request.data.get("close_policy")
        try:
            assessment = close_assessment(assessment, user=request.user, close_policy=close_policy)
            return Response({
                "message": f"Assessment '{assessment.title}' is now CLOSED.",
                "status": assessment.status,
                "closed_at": assessment.closed_at,
                "close_policy": assessment.close_policy,
            })
        except Exception as e:
            return format_validation_error_response(e)


class AdminAssessmentArchiveView(APIView):
    permission_classes = [IsCSLAdminUser]

    def post(self, request, pk):
        assessment = get_object_or_404(Assessment, pk=pk)
        try:
            assessment = archive_assessment(assessment, user=request.user)
            return Response({
                "message": f"Assessment '{assessment.title}' is now ARCHIVED.",
                "status": assessment.status,
            })
        except Exception as e:
            return format_validation_error_response(e)


class AdminAssessmentAssignCollegesView(APIView):
    permission_classes = [IsCSLAdminUser]

    def get(self, request, pk):
        from django.db.models import Count
        assessment = get_object_or_404(Assessment, pk=pk)
        colleges = (
            College.objects.filter(is_active=True)
            .annotate(active_departments_count=Count("departments", filter=Q(departments__is_active=True), distinct=True))
            .order_by("name")
        )
        assigned_ids = list(assessment.eligible_colleges.values_list("id", flat=True))
        return Response({
            "assessment_id": str(assessment.id),
            "assessment_title": assessment.title,
            "assessment_status": assessment.status,
            "assigned_college_ids": assigned_ids,
            "colleges": [
                {
                    "id": c.id,
                    "name": c.name,
                    "code": c.code,
                    "is_assigned": c.id in assigned_ids,
                    "active_departments_count": c.active_departments_count,
                    "is_ready": c.active_departments_count > 0,
                }
                for c in colleges
            ],
        })

    def post(self, request, pk):
        assessment = get_object_or_404(Assessment, pk=pk)
        college_ids = request.data.get("college_ids", [])
        if not isinstance(college_ids, list):
            return Response({"detail": "college_ids must be a list of IDs."}, status=status.HTTP_400_BAD_REQUEST)

        try:
            updated = assign_colleges_to_assessment(assessment, college_ids, user=request.user)
            updated_prefetched = _build_admin_assessment_queryset().get(pk=updated.pk)
            return Response({
                "message": f"Successfully updated college assignments for '{updated_prefetched.title}' ({len(updated_prefetched.eligible_colleges.all())} institution(s) enrolled).",
                "eligible_colleges": [{"id": c.id, "name": c.name, "code": c.code} for c in updated_prefetched.eligible_colleges.all()],
                "assessment": AdminAssessmentDetailSerializer(updated_prefetched).data,
            })
        except Exception as e:
            return format_validation_error_response(e)


class AdminAssessmentAuditLogsView(APIView):
    permission_classes = [IsCSLAdminUser]

    def get(self, request, pk):
        logs = AssessmentAuditLog.objects.filter(
            entity_type="ASSESSMENT", entity_id=str(pk)
        ).order_by("-timestamp")[:100]
        return Response(AdminAssessmentAuditLogSerializer(logs, many=True).data)



class AdminAssessmentAssignCandidatesView(APIView):
    """
    Manage candidate eligibility directly on the assessment entity.
    """
    permission_classes = [IsCSLAdminUser]

    def get(self, request, pk):
        assessment = get_object_or_404(Assessment, pk=pk)
        search = request.query_params.get("search", "").strip()
        candidates_qs = Candidate.objects.filter(is_active=True).select_related("college_ref").order_by("full_name")
        if search:
            candidates_qs = candidates_qs.filter(
                Q(full_name__icontains=search)
                | Q(register_number__icontains=search)
                | Q(email__icontains=search)
                | Q(college__icontains=search)
            )

        assigned_ids = set(str(cid) for cid in assessment.eligible_candidates.values_list("id", flat=True))
        return Response({
            "assessment_id": str(assessment.id),
            "assessment_title": assessment.title,
            "assigned_candidate_ids": list(assigned_ids),
            "candidates": [
                {
                    "id": str(c.id),
                    "full_name": c.full_name,
                    "register_number": c.register_number,
                    "email": c.email,
                    "college": c.college,
                    "is_assigned": str(c.id) in assigned_ids,
                }
                for c in candidates_qs[:200]
            ],
        })

    def post(self, request, pk):
        assessment = get_object_or_404(Assessment, pk=pk)
        candidate_ids = request.data.get("candidate_ids", [])
        if not isinstance(candidate_ids, list):
            return Response({"detail": "candidate_ids must be a list of candidate UUIDs."}, status=status.HTTP_400_BAD_REQUEST)

        with transaction.atomic():
            cands = Candidate.objects.filter(id__in=candidate_ids)
            assessment.eligible_candidates.set(cands)

            log_assessment_audit(
                action=AssessmentAuditLog.Action.CANDIDATE_ASSIGNED_ASSESSMENT,
                entity_type="ASSESSMENT",
                entity_id=str(assessment.id),
                user=request.user,
                details={
                    "assigned_count": cands.count(),
                    "total_eligible_candidates": assessment.eligible_candidates.count(),
                },
            )

        return Response({
            "message": f"Successfully updated directly assigned candidates for '{assessment.title}'.",
            "assigned_count": assessment.eligible_candidates.count(),
        })


class AdminAssessmentAssignQuestionsView(APIView):
    permission_classes = [IsCSLAdminUser]

    def post(self, request, pk):
        assessment = get_object_or_404(Assessment, pk=pk)
        if assessment.attempts.filter(started_at__isnull=False, is_simulation=False).exists():
            return Response(
                {"detail": "Cannot modify assigned questions because candidate attempts have already started for this assessment."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        action = request.data.get("action", "add")  # 'add', 'remove', 'set', 'add_all'
        question_ids = request.data.get("question_ids", [])

        if action == "add_all":
            section = request.data.get("section_type")
            category = request.data.get("category")
            assessment_type = request.data.get("assessment_type")
            qs = QuestionBank.objects.filter(is_active=True)
            if section:
                qs = qs.filter(section_type=section)
            if category:
                qs = qs.filter(category=category)
            if assessment_type:
                qs = qs.filter(assessment_type=assessment_type)
            assessment.questions.add(*qs)
        elif action == "remove":
            remove_questions_from_assessment(assessment, question_ids, user=request.user)
        elif action == "set":
            questions = list(QuestionBank.objects.filter(id__in=question_ids))
            assessment.questions.set(questions)
        else:  # add
            assign_questions_to_assessment(assessment, question_ids, user=request.user)

        apt_count = assessment.questions.filter(section_type=QuestionBank.SectionType.APTITUDE, is_active=True).distinct().count()
        cod_count = assessment.questions.filter(section_type=QuestionBank.SectionType.CODING, is_active=True).distinct().count()

        is_sufficient = True
        if assessment.section_allocations.exists():
            for alloc in assessment.section_allocations.select_related("section").all():
                sec = alloc.section
                sec_count = assessment.questions.filter(
                    Q(section=sec) | Q(section_type__iexact=sec.code) | Q(section__code__iexact=sec.code),
                    is_active=True,
                ).distinct().count()
                if sec_count < alloc.question_count:
                    is_sufficient = False
                    break
        else:
            is_sufficient = (apt_count >= assessment.aptitude_count and cod_count >= assessment.coding_count)

        return Response({
            "message": f"Updated question pool for '{assessment.title}'.",
            "total_questions": assessment.questions.count(),
            "aptitude_count": apt_count,
            "coding_count": cod_count,
            "is_sufficient": is_sufficient,
        })


class AdminAssessmentReleaseResultsView(APIView):
    permission_classes = [IsCSLAdminUser]

    def post(self, request, pk):
        assessment = get_object_or_404(Assessment, pk=pk)
        release = request.data.get("release", True)
        if release:
            assessment = release_assessment_results(assessment, user=request.user)
            msg = f"Results for '{assessment.title}' are now officially RELEASED to candidates."
        else:
            assessment = unrelease_assessment_results(assessment, user=request.user)
            msg = f"Results for '{assessment.title}' are now WITHHELD from candidates."

        return Response({
            "message": msg,
            "is_results_released": assessment.is_results_released,
            "results_released_at": assessment.results_released_at,
        })


def _paginate_queryset(request, queryset, default_page_size=25):
    """Shared DRF-compatible page/page_size paginator helper for admin list endpoints."""
    from django.core.paginator import Paginator
    try:
        page_size = max(1, min(100, int(request.query_params.get("page_size", default_page_size))))
    except (ValueError, TypeError):
        page_size = default_page_size
    paginator = Paginator(queryset, page_size)
    page_obj = paginator.get_page(request.query_params.get("page", 1))

    def _page_url(target_page):
        q = request.query_params.copy()
        q["page"] = str(target_page)
        q["page_size"] = str(page_size)
        return f"{request.build_absolute_uri(request.path)}?{q.urlencode()}"

    meta = {
        "count": paginator.count,
        "next": _page_url(page_obj.next_page_number()) if page_obj.has_next() else None,
        "previous": _page_url(page_obj.previous_page_number()) if page_obj.has_previous() else None,
        "num_pages": paginator.num_pages,
        "current_page": page_obj.number,
        "page_size": page_size,
        "has_next": page_obj.has_next(),
        "has_previous": page_obj.has_previous(),
    }
    return page_obj, meta


# ==============================================================================
# CANDIDATES MODULE
# ==============================================================================

class AdminCandidateListView(APIView):
    permission_classes = [IsCSLAdminUser]

    def get(self, request):
        from django.db.models import Prefetch
        queryset = (
            Candidate.objects.filter(is_simulation=False)
            .select_related("college_ref", "department_ref", "section_ref")
            .prefetch_related(
                Prefetch(
                    "attempts",
                    queryset=AssessmentAttempt.objects.select_related("assessment", "config")
                    .only(
                        "id",
                        "candidate_id",
                        "state",
                        "total_score",
                        "snapshot_total_marks",
                        "assessment_id",
                        "assessment__total_marks",
                        "config_id",
                        "config__total_marks",
                        "created_at",
                    )
                    .order_by("-created_at"),
                    to_attr="_prefetched_attempts",
                )
            )
            .all()
            .order_by("-created_at")
        )

        college_id = request.query_params.get("college_id", "").strip()
        if college_id:
            queryset = queryset.filter(college_ref_id=college_id)

        department_id = request.query_params.get("department_id", "").strip()
        if department_id:
            queryset = queryset.filter(department_ref_id=department_id)

        section_id = request.query_params.get("section_id", "").strip()
        if section_id:
            queryset = queryset.filter(section_ref_id=section_id)

        is_active = request.query_params.get("is_active", "").strip()
        if is_active.lower() in ["true", "1"]:
            queryset = queryset.filter(is_active=True)
        elif is_active.lower() in ["false", "0"]:
            queryset = queryset.filter(is_active=False)

        search = request.query_params.get("search", "").strip()
        if search:
            queryset = queryset.filter(
                Q(full_name__icontains=search)
                | Q(register_number__icontains=search)
                | Q(college__icontains=search)
                | Q(email__icontains=search)
            )

        page = request.query_params.get("page")
        if page:
            from django.core.paginator import Paginator
            try:
                page_size = max(1, min(100, int(request.query_params.get("page_size", 20))))
            except (ValueError, TypeError):
                page_size = 20
            paginator = Paginator(queryset, page_size)
            page_obj = paginator.get_page(page)
            serializer = AdminCandidateSerializer(page_obj.object_list, many=True)

            def _page_url(target_page):
                q = request.query_params.copy()
                q["page"] = str(target_page)
                q["page_size"] = str(page_size)
                return f"{request.build_absolute_uri(request.path)}?{q.urlencode()}"

            return Response({
                "count": paginator.count,
                "next": _page_url(page_obj.next_page_number()) if page_obj.has_next() else None,
                "previous": _page_url(page_obj.previous_page_number()) if page_obj.has_previous() else None,
                "num_pages": paginator.num_pages,
                "current_page": page_obj.number,
                "page_size": page_size,
                "has_next": page_obj.has_next(),
                "has_previous": page_obj.has_previous(),
                "results": serializer.data,
            })

        serializer = AdminCandidateSerializer(queryset[:200], many=True)
        return Response(serializer.data)


class AdminCandidateExportCSVView(APIView):
    """
    Exports filtered candidate records to CSV with formula injection sanitization.
    """
    permission_classes = [IsCSLAdminUser]

    def get(self, request):
        queryset = (
            Candidate.objects.filter(is_simulation=False)
            .select_related("college_ref", "department_ref", "section_ref")
            .prefetch_related("college_ref__assigned_assessments", "attempts__assessment")
            .all()
            .order_by("-created_at")
        )

        college_id = request.query_params.get("college_id", "").strip()
        if college_id:
            queryset = queryset.filter(college_ref_id=college_id)

        department_id = request.query_params.get("department_id", "").strip()
        if department_id:
            queryset = queryset.filter(department_ref_id=department_id)

        section_id = request.query_params.get("section_id", "").strip()
        if section_id:
            queryset = queryset.filter(section_ref_id=section_id)

        is_active = request.query_params.get("is_active", "").strip()
        if is_active.lower() in ["true", "1"]:
            queryset = queryset.filter(is_active=True)
        elif is_active.lower() in ["false", "0"]:
            queryset = queryset.filter(is_active=False)

        department = request.query_params.get("department", "").strip()
        if department:
            queryset = queryset.filter(department__icontains=department)

        year_of_study = request.query_params.get("year_of_study", "").strip()
        if year_of_study:
            queryset = queryset.filter(year_of_study__iexact=year_of_study)

        search = request.query_params.get("search", "").strip()
        if search:
            queryset = queryset.filter(
                Q(full_name__icontains=search)
                | Q(register_number__icontains=search)
                | Q(college__icontains=search)
                | Q(email__icontains=search)
            )

        timestamp_str = timezone.now().strftime("%Y%m%d_%H%M%S")
        response = HttpResponse(content_type="text/csv; charset=utf-8")
        response["Content-Disposition"] = f'attachment; filename="csl_candidates_{timestamp_str}.csv"'
        # Write UTF-8 BOM so Excel and spreadsheet viewers open Unicode text cleanly
        response.write('\ufeff')

        def sanitize_cell(val):
            """Protect against spreadsheet formula injection."""
            if val is None:
                return ""
            s = str(val).strip()
            if s and s[0] in ("=", "+", "-", "@", "\t", "\r"):
                return f"'{s}"
            return s

        writer = csv.writer(response)
        writer.writerow([
            "Candidate Name",
            "Register Number",
            "College Name",
            "College Code",
            "Email Address",
            "Mobile Phone Number",
            "Department / Course",
            "Section",
            "Year of Study",
            "Status",
            "Registered Timestamp",
            "Assigned Assessments",
            "Latest Assessment",
            "Attempt Status",
            "Total Score",
            "Percentage (%)",
            "Submitted Timestamp",
        ])

        for cand in queryset.iterator(chunk_size=500):
            college_code = cand.college_ref.code if cand.college_ref else ""
            college_name = cand.college_ref.name if cand.college_ref else cand.college
            dept_name = cand.department_ref.name if cand.department_ref else (cand.department or "")
            section_name = cand.section_ref.name if cand.section_ref else ""
            assigned_codes = []
            if cand.college_ref:
                assigned_codes = [a.code for a in cand.college_ref.assigned_assessments.all()]

            latest_attempt = cand.attempts.all().first()
            assessment_name = ""
            attempt_status = "NOT_STARTED"
            score_display = ""
            percentage_display = ""
            submitted_str = ""

            if latest_attempt:
                attempt_status = latest_attempt.state
                if latest_attempt.assessment:
                    assessment_name = f"{latest_attempt.assessment.title} ({latest_attempt.assessment.code})"
                elif latest_attempt.config:
                    assessment_name = latest_attempt.config.title

                if latest_attempt.state == AssessmentAttempt.State.COMPLETED_PENDING_MANUAL_EVALUATION:
                    score_display = "Pending Manual Evaluation"
                    percentage_display = "—"
                elif latest_attempt.state in [
                    AssessmentAttempt.State.SUBMITTED,
                    AssessmentAttempt.State.TIMED_OUT,
                    AssessmentAttempt.State.FLAGGED_FOR_REVIEW,
                ]:
                    max_m = (
                        latest_attempt.assessment.total_marks
                        if latest_attempt.assessment
                        else (latest_attempt.config.total_marks if latest_attempt.config else 50)
                    )
                    score_display = f"{latest_attempt.total_score} / {max_m}"
                    percentage_display = f"{latest_attempt.percentage:.2f}%"

                if latest_attempt.submitted_at:
                    submitted_str = latest_attempt.submitted_at.strftime("%Y-%m-%d %H:%M:%S")

            writer.writerow([
                sanitize_cell(cand.full_name),
                sanitize_cell(cand.register_number),
                sanitize_cell(college_name),
                sanitize_cell(college_code),
                sanitize_cell(cand.email),
                sanitize_cell(cand.phone_number),
                sanitize_cell(dept_name),
                sanitize_cell(section_name),
                sanitize_cell(cand.year_of_study),
                "Active" if cand.is_active else "Deactivated",
                cand.created_at.strftime("%Y-%m-%d %H:%M:%S") if cand.created_at else "",
                sanitize_cell(", ".join(assigned_codes)),
                sanitize_cell(assessment_name),
                sanitize_cell(attempt_status),
                sanitize_cell(score_display),
                sanitize_cell(percentage_display),
                sanitize_cell(submitted_str),
            ])

        return response


class AdminCandidateDetailView(APIView):
    permission_classes = [IsCSLAdminUser]

    def get(self, request, candidate_id):
        candidate = get_object_or_404(Candidate.objects.select_related("college_ref"), id=candidate_id)
        serializer = AdminCandidateDetailSerializer(candidate)
        return Response(serializer.data)

    def delete(self, request, candidate_id):
        candidate = get_object_or_404(Candidate, id=candidate_id)
        name = candidate.full_name
        reg_no = candidate.register_number
        has_attempts = candidate.attempts.exists()

        with transaction.atomic():
            if has_attempts:
                # Anonymize PII and deactivate to preserve historical audit / analytics integrity
                anon_id = candidate.id.hex[:8]
                candidate.full_name = f"[Deleted Candidate {anon_id}]"
                candidate.email = f"deleted_{anon_id}@anonymized.csl"
                candidate.phone_number = ""
                candidate.is_active = False
                candidate.save(update_fields=["full_name", "email", "phone_number", "is_active", "updated_at"])

                log_assessment_audit(
                    action=AssessmentAuditLog.Action.CANDIDATE_ANONYMIZED,
                    entity_type="CANDIDATE",
                    entity_id=str(candidate_id),
                    user=request.user,
                    details={"action": "ANONYMIZED", "original_reg_no": reg_no},
                )

                return Response({
                    "message": f"Candidate '{name}' ({reg_no}) has existing attempt records. To preserve assessment audit integrity, candidate PII was anonymized and the account deactivated.",
                    "action": "ANONYMIZED",
                    "id": str(candidate_id),
                }, status=status.HTTP_200_OK)
            else:
                candidate.delete()
                log_assessment_audit(
                    action=AssessmentAuditLog.Action.CANDIDATE_DELETED,
                    entity_type="CANDIDATE",
                    entity_id=str(candidate_id),
                    user=request.user,
                    details={"action": "DELETED", "name": name, "reg_no": reg_no},
                )
                return Response({
                    "message": f"Candidate '{name}' ({reg_no}) was permanently deleted.",
                    "action": "DELETED",
                    "id": str(candidate_id),
                }, status=status.HTTP_200_OK)


class AdminCandidateBulkDeleteView(APIView):
    """
    Bulk deletion / safe anonymization for candidate records.
    Permanently deletes candidates with 0 attempts; anonymizes PII and deactivates candidates with attempt history.
    """
    permission_classes = [IsCSLAdminUser]

    def post(self, request):
        ids = request.data.get("ids", [])
        if not ids or not isinstance(ids, list):
            return Response({"detail": "A non-empty list of candidate IDs is required."}, status=status.HTTP_400_BAD_REQUEST)

        valid_uuids = []
        for raw_id in ids:
            try:
                valid_uuids.append(uuid.UUID(str(raw_id)))
            except (ValueError, TypeError):
                continue

        if not valid_uuids:
            return Response({"detail": "No valid candidate UUIDs provided."}, status=status.HTTP_400_BAD_REQUEST)

        deleted_count = 0
        anonymized_count = 0

        with transaction.atomic():
            candidates = Candidate.objects.filter(id__in=valid_uuids)
            for cand in candidates:
                if cand.attempts.exists():
                    anon_id = cand.id.hex[:8]
                    cand.full_name = f"[Deleted Candidate {anon_id}]"
                    cand.email = f"deleted_{anon_id}@anonymized.csl"
                    cand.phone_number = ""
                    cand.is_active = False
                    cand.save(update_fields=["full_name", "email", "phone_number", "is_active", "updated_at"])
                    anonymized_count += 1
                else:
                    cand.delete()
                    deleted_count += 1

        log_assessment_audit(
            action=AssessmentAuditLog.Action.CANDIDATES_BULK_DELETED,
            entity_type="CANDIDATE",
            entity_id="BULK",
            user=request.user,
            details={"deleted_count": deleted_count, "anonymized_count": anonymized_count},
        )

        return Response({
            "message": f"Processed {deleted_count + anonymized_count} candidate(s): {deleted_count} deleted, {anonymized_count} anonymized due to attempt history.",
            "deleted_count": deleted_count,
            "anonymized_count": anonymized_count,
            "total_processed": deleted_count + anonymized_count,
        }, status=status.HTTP_200_OK)


class AdminCandidateToggleStatusView(APIView):
    permission_classes = [IsCSLAdminUser]

    def post(self, request, candidate_id):
        candidate = get_object_or_404(Candidate, id=candidate_id)
        candidate.is_active = not candidate.is_active
        candidate.save(update_fields=["is_active", "updated_at"])

        return Response({
            "id": str(candidate.id),
            "is_active": candidate.is_active,
            "message": f"Candidate '{candidate.full_name}' is now {'active' if candidate.is_active else 'deactivated'}.",
        })


# ==============================================================================
# QUESTION BANK MODULE
# ==============================================================================

def _upsert_coding_details_for_question(question: QuestionBank, coding_details: dict, replace_test_cases: bool = False):
    """
    Shared helper to create or update ProgrammingQuestion and ProgrammingTestCase records
    for a CODING QuestionBank entry cleanly without duplicating logic across views.
    """
    if not isinstance(coding_details, dict):
        return None

    valid_comp_modes = set(ProgrammingQuestion.ComparisonMode.values)
    comp_mode = str(coding_details.get("comparison_mode") or ProgrammingQuestion.ComparisonMode.TRIMMED).strip().upper()
    if comp_mode not in valid_comp_modes:
        comp_mode = ProgrammingQuestion.ComparisonMode.TRIMMED

    prog, _ = ProgrammingQuestion.objects.update_or_create(
        question=question,
        defaults={
            "problem_statement": coding_details.get("problem_statement") or question.prompt,
            "constraints": coding_details.get("constraints", ""),
            "input_format": coding_details.get("input_format", ""),
            "output_format": coding_details.get("output_format", ""),
            "comparison_mode": comp_mode,
            "allowed_languages": coding_details.get("allowed_languages") or ["python", "java"],
            "boilerplate_code": coding_details.get("boilerplate_code") or {},
            "time_limit_seconds": float(coding_details.get("time_limit_seconds") or 2.0),
            "memory_limit_mb": int(coding_details.get("memory_limit_mb") or 256),
        },
    )

    test_cases = coding_details.get("test_cases")
    if isinstance(test_cases, list):
        if replace_test_cases:
            kept_ids = []
            for tc_data in test_cases:
                if isinstance(tc_data, dict) and tc_data.get("id"):
                    kept_ids.append(str(tc_data["id"]))
            for existing_tc in prog.test_cases.filter(is_active=True):
                if str(existing_tc.id) not in kept_ids:
                    if existing_tc.results.exists():
                        existing_tc.is_active = False
                        existing_tc.save(update_fields=["is_active"])
                    else:
                        existing_tc.delete()

        for tc_idx, tc in enumerate(test_cases):
            if not isinstance(tc, dict):
                continue
            raw_scope = str(tc.get("visibility_scope") or "").strip().upper()
            if raw_scope not in ProgrammingTestCase.VisibilityScope.values:
                raw_scope = (
                    ProgrammingTestCase.VisibilityScope.SAMPLE
                    if bool(tc.get("is_public", False))
                    else ProgrammingTestCase.VisibilityScope.HIDDEN
                )
            tc_is_public = raw_scope == ProgrammingTestCase.VisibilityScope.SAMPLE
            tc_comp = str(tc.get("comparison_mode") or "INHERIT").strip().upper()
            tc_id = tc.get("id")
            if tc_id and replace_test_cases:
                existing = prog.test_cases.filter(id=tc_id).first()
                if existing:
                    existing.input_text = tc.get("input_text", "")
                    existing.expected_output = tc.get("expected_output", "")
                    existing.visibility_scope = raw_scope
                    existing.is_public = tc_is_public
                    existing.comparison_mode = tc_comp
                    existing.marks_weightage = float(tc.get("marks_weightage") or 1.0)
                    existing.explanation = tc.get("explanation", "")
                    existing.order = int(tc.get("order") or (tc_idx + 1))
                    existing.is_active = True
                    existing.save()
                    continue
            ProgrammingTestCase.objects.create(
                programming_question=prog,
                input_text=tc.get("input_text", ""),
                expected_output=tc.get("expected_output", ""),
                visibility_scope=raw_scope,
                is_public=tc_is_public,
                comparison_mode=tc_comp,
                marks_weightage=float(tc.get("marks_weightage") or 1.0),
                explanation=tc.get("explanation", ""),
                order=int(tc.get("order") or (tc_idx + 1)),
                is_active=True,
            )
    return prog


class AdminQuestionListView(APIView):
    permission_classes = [IsCSLAdminUser]

    def get(self, request):
        queryset = (
            QuestionBank.objects.all()
            .order_by("-id")
            .select_related("section", "programming_details")
            .prefetch_related(
                "assigned_assessments",
                Prefetch("pool_items", queryset=QuestionPoolItem.objects.select_related("pool")),
                "attempt_snapshots",
                "programming_details__test_cases",
            )
        )
        section = request.query_params.get("section_type", "").strip()
        if section:
            sec_obj = (
                AssessmentSection.objects.filter(code__iexact=section).first()
                or AssessmentSection.objects.filter(name__iexact=section).first()
            )
            if sec_obj:
                queryset = queryset.filter(Q(section=sec_obj) | Q(section_type__iexact=sec_obj.code))
            else:
                queryset = queryset.filter(section_type__iexact=section)

        category = request.query_params.get("category", "").strip()
        if category:
            queryset = queryset.filter(category__icontains=category)

        difficulty = request.query_params.get("difficulty", "").strip().upper()
        if difficulty in ["EASY", "MEDIUM", "HARD"]:
            queryset = queryset.filter(difficulty=difficulty)

        is_active = request.query_params.get("is_active", "").strip()
        if is_active.lower() in ["true", "1"]:
            queryset = queryset.filter(is_active=True)
        elif is_active.lower() in ["false", "0"]:
            queryset = queryset.filter(is_active=False)

        search = request.query_params.get("search", "").strip()
        if search:
            queryset = queryset.filter(
                Q(prompt__icontains=search) | Q(category__icontains=search)
            )

        assessment_id = request.query_params.get("assessment_id", "").strip()
        if assessment_id:
            try:
                uuid.UUID(str(assessment_id))
                queryset = queryset.filter(assigned_assessments__id=assessment_id)
            except (ValueError, TypeError):
                queryset = queryset.none()

        section_id = request.query_params.get("section_id", "").strip()
        if section_id:
            try:
                queryset = queryset.filter(section_id=int(section_id))
            except (ValueError, TypeError):
                pass

        is_archived = request.query_params.get("is_archived", "").strip()
        if is_archived.lower() in ["true", "1"]:
            queryset = queryset.filter(is_archived=True)
        elif is_archived.lower() in ["false", "0"]:
            queryset = queryset.filter(is_archived=False)

        assessment_type = request.query_params.get("assessment_type", "").strip()
        question_type = request.query_params.get("question_type", "").strip().upper()
        if question_type == "CODING":
            queryset = queryset.filter(
                Q(assessment_type__iexact="CODING")
                | Q(section_type__iexact="CODING")
                | Q(programming_details__isnull=False)
            ).distinct()
        elif question_type == "MCQ":
            queryset = queryset.exclude(
                Q(assessment_type__iexact="CODING")
                | Q(section_type__iexact="CODING")
                | Q(programming_details__isnull=False)
            )
        elif assessment_type:
            queryset = queryset.filter(assessment_type__iexact=assessment_type)

        pool_id = request.query_params.get("pool_id", "").strip()
        if pool_id:
            try:
                uuid.UUID(str(pool_id))
                queryset = queryset.filter(pool_items__pool_id=pool_id)
            except (ValueError, TypeError):
                queryset = queryset.none()
        else:
            include_pool_only = request.query_params.get("include_pool_only", "").strip().lower() in ["true", "1"]
            is_global_param = request.query_params.get("is_global", "").strip().lower()
            if is_global_param in ["false", "0"]:
                queryset = queryset.filter(is_global=False)
            elif not include_pool_only:
                queryset = queryset.filter(is_global=True)

        unassigned = request.query_params.get("unassigned", "").strip().lower()
        if unassigned in ["true", "1"]:
            queryset = queryset.filter(pool_items__isnull=True)
        elif unassigned in ["false", "0"]:
            queryset = queryset.filter(pool_items__isnull=False).distinct()

        page = request.query_params.get("page")
        if page:
            from django.core.paginator import Paginator
            try:
                page_size = max(1, min(100, int(request.query_params.get("page_size", 20))))
            except (ValueError, TypeError):
                page_size = 20
            paginator = Paginator(queryset, page_size)
            page_obj = paginator.get_page(page)
            serializer = AdminQuestionSerializer(page_obj.object_list, many=True)
            return Response({
                "count": paginator.count,
                "num_pages": paginator.num_pages,
                "current_page": page_obj.number,
                "has_next": page_obj.has_next(),
                "has_previous": page_obj.has_previous(),
                "results": serializer.data,
            })

        serializer = AdminQuestionSerializer(queryset[:500], many=True)
        return Response(serializer.data)

    def post(self, request):
        assessment_id = request.data.get("assessment_id")
        target_assessment = None
        if assessment_id:
            try:
                target_assessment = Assessment.objects.get(id=assessment_id)
            except (Assessment.DoesNotExist, ValueError):
                return Response(
                    {"assessment_id": [f"Selected assessment '{assessment_id}' does not exist or is invalid."]},
                    status=status.HTTP_400_BAD_REQUEST,
                )
        elif "assessment_id" in request.data:
            return Response(
                {"assessment_id": ["Target assessment pool is required. Please select an assessment."]},
                status=status.HTTP_400_BAD_REQUEST,
            )

        pool_id = request.data.get("pool_id")
        target_pool = None
        if pool_id:
            try:
                target_pool = QuestionPool.objects.get(id=pool_id)
            except (QuestionPool.DoesNotExist, ValueError):
                return Response(
                    {"pool_id": [f"Selected question pool '{pool_id}' does not exist or is invalid."]},
                    status=status.HTTP_400_BAD_REQUEST,
                )

        serializer = AdminQuestionSerializer(data=request.data)
        if serializer.is_valid():
            with transaction.atomic():
                question = serializer.save()
                if target_assessment:
                    target_assessment.questions.add(question)
                    log_assessment_audit(
                        action=AssessmentAuditLog.Action.QUESTIONS_ASSIGNED,
                        entity_type="ASSESSMENT",
                        entity_id=str(target_assessment.id),
                        user=request.user,
                        details={
                            "question_id": question.id,
                            "prompt": question.prompt[:80],
                            "source": "MANUAL_CREATE",
                            "total_pool_count": target_assessment.questions.count(),
                        },
                    )
                if target_pool:
                    ensure_pool_accepts_type(
                        target_pool,
                        get_payload_canonical_type(request.data),
                        context="direct bank creation",
                    )
                    order_idx = target_pool.items.count() + 1
                    QuestionPoolItem.objects.get_or_create(
                        pool=target_pool,
                        question=question,
                        defaults={"order": order_idx},
                    )

                coding_details = request.data.get("coding_details")
                is_coding_req = (
                    str(request.data.get("question_type") or "").upper() == "CODING"
                    or question.assessment_type == "CODING"
                    or question.section_type == "CODING"
                )
                if coding_details and is_coding_req:
                    _upsert_coding_details_for_question(question, coding_details, replace_test_cases=False)
            question.refresh_from_db()
            return Response(AdminQuestionSerializer(question).data, status=status.HTTP_201_CREATED)
        return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)


class AdminQuestionDetailView(APIView):
    permission_classes = [IsCSLAdminUser]

    def get(self, request, pk):
        question = get_object_or_404(
            QuestionBank.objects.select_related("section", "programming_details").prefetch_related(
                "assigned_assessments",
                "pool_items__pool",
                "programming_details__test_cases",
            ),
            pk=pk,
        )
        return Response(AdminQuestionSerializer(question).data)

    def put(self, request, pk):
        question = get_object_or_404(
            QuestionBank.objects.select_related("section", "programming_details").prefetch_related("assigned_assessments"),
            pk=pk,
        )
        target_assessment = None
        update_assessment = False

        if "assessment_id" in request.data:
            assessment_id = request.data.get("assessment_id")
            if assessment_id:
                try:
                    target_assessment = Assessment.objects.get(id=assessment_id)
                    update_assessment = True
                except (Assessment.DoesNotExist, ValueError):
                    return Response(
                        {"assessment_id": [f"Selected assessment '{assessment_id}' does not exist or is invalid."]},
                        status=status.HTTP_400_BAD_REQUEST,
                    )
            else:
                return Response(
                    {"assessment_id": ["Target assessment pool cannot be empty."]},
                    status=status.HTTP_400_BAD_REQUEST,
                )

        serializer = AdminQuestionSerializer(question, data=request.data, partial=True)
        if serializer.is_valid():
            with transaction.atomic():
                question = serializer.save()
                if update_assessment and target_assessment:
                    question.assigned_assessments.set([target_assessment])
                    log_assessment_audit(
                        action=AssessmentAuditLog.Action.QUESTIONS_ASSIGNED,
                        entity_type="ASSESSMENT",
                        entity_id=str(target_assessment.id),
                        user=request.user,
                        details={
                            "question_id": question.id,
                            "prompt": question.prompt[:80],
                            "source": "POOL_REASSIGNMENT",
                            "total_pool_count": target_assessment.questions.count(),
                        },
                    )
                coding_details = request.data.get("coding_details")
                is_coding_req = (
                    str(request.data.get("question_type") or "").upper() == "CODING"
                    or question.assessment_type == "CODING"
                    or question.section_type == "CODING"
                    or hasattr(question, "programming_details")
                )
                if coding_details and is_coding_req:
                    _upsert_coding_details_for_question(question, coding_details, replace_test_cases=True)
                for pool_item in question.pool_items.select_related("pool").all():
                    ensure_pool_accepts_questions(pool_item.pool, [question])
            question.refresh_from_db()
            return Response(AdminQuestionSerializer(question).data)
        return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)

    def patch(self, request, pk):
        return self.put(request, pk)

    def delete(self, request, pk):
        question = get_object_or_404(QuestionBank, pk=pk)
        has_attempts = question.attempt_snapshots.exists()

        if has_attempts:
            question.is_active = False
            question.is_archived = True
            question.save(update_fields=["is_active", "is_archived"])
            question.assigned_assessments.clear()
            return Response({
                "message": f"Question #{pk} is referenced by candidate attempts and was safely deactivated and detached from active assessment pools.",
                "action": "DEACTIVATED",
                "deleted": False,
                "archived": True,
                "id": pk,
            }, status=status.HTTP_200_OK)
        else:
            question.assigned_assessments.clear()
            question.delete()
            return Response({
                "message": f"Question #{pk} deleted successfully.",
                "action": "DELETED",
                "deleted": True,
                "archived": False,
                "id": pk,
            }, status=status.HTTP_200_OK)


class AdminQuestionBulkDeleteView(APIView):
    """
    Bulk deletion / safe archival for question pool management.
    Checks references to historical attempts; permanently deletes unreferenced questions
    and safely deactivates referenced questions within a single atomic transaction.
    """
    permission_classes = [IsCSLAdminUser]

    def post(self, request):
        ids = request.data.get("ids", [])
        if not ids or not isinstance(ids, list):
            return Response({"detail": "A non-empty list of question IDs is required."}, status=status.HTTP_400_BAD_REQUEST)

        valid_ids = []
        for raw_id in ids:
            try:
                valid_ids.append(int(raw_id))
            except (ValueError, TypeError):
                continue

        if not valid_ids:
            return Response({"detail": "No valid question IDs provided."}, status=status.HTTP_400_BAD_REQUEST)

        deleted_ids = []
        deactivated_ids = []

        with transaction.atomic():
            questions = QuestionBank.objects.filter(id__in=valid_ids)
            for q in questions:
                if q.attempt_snapshots.exists():
                    q.is_active = False
                    q.is_archived = True
                    q.save(update_fields=["is_active", "is_archived"])
                    q.assigned_assessments.clear()
                    deactivated_ids.append(q.id)
                else:
                    q.assigned_assessments.clear()
                    q.delete()
                    deleted_ids.append(q.id)

        return Response({
            "message": f"Processed {len(deleted_ids) + len(deactivated_ids)} question(s): {len(deleted_ids)} deleted, {len(deactivated_ids)} safely archived.",
            "deleted_count": len(deleted_ids),
            "deactivated_count": len(deactivated_ids),
            "deleted_ids": deleted_ids,
            "deactivated_ids": deactivated_ids,
        }, status=status.HTTP_200_OK)


class AdminQuestionToggleView(APIView):
    permission_classes = [IsCSLAdminUser]

    def post(self, request, pk):
        question = get_object_or_404(QuestionBank, pk=pk)
        question.is_active = not question.is_active
        question.save(update_fields=["is_active"])
        return Response({
            "id": question.id,
            "is_active": question.is_active,
            "message": f"Question {'activated' if question.is_active else 'deactivated'}."
        })



class AdminQuestionArchiveView(APIView):
    """
    Toggles question soft-archived status (is_archived).
    """
    permission_classes = [IsCSLAdminUser]

    def post(self, request, pk):
        question = get_object_or_404(QuestionBank, pk=pk)
        question.is_archived = not question.is_archived
        question.save(update_fields=["is_archived", "updated_at"])

        log_assessment_audit(
            action=AssessmentAuditLog.Action.QUESTION_ARCHIVED if question.is_archived else AssessmentAuditLog.Action.QUESTION_UNARCHIVED,
            entity_type="QUESTION",
            entity_id=str(question.id),
            user=request.user,
            details={"is_archived": question.is_archived, "prompt": question.prompt[:80]},
        )

        return Response({
            "id": question.id,
            "is_archived": question.is_archived,
            "message": f"Question {'archived' if question.is_archived else 'unarchived'} successfully."
        })


def _parse_bool_flag(val, default: bool = False) -> bool:
    if val is None or val == "":
        return default
    if isinstance(val, bool):
        return val
    return str(val).strip().lower() in ["true", "1", "yes", "on"]


def _extract_csv_from_request(request):
    file_obj = request.FILES.get("file")
    csv_text = request.data.get("csv_content", "")
    encoding_override = request.data.get("encoding")

    if file_obj:
        file_bytes = file_obj.read()
        decoded_text, detected_enc = decode_csv_bytes(file_bytes, preferred_encoding=encoding_override)
        return decoded_text, detected_enc, None
    if csv_text:
        return csv_text, "text/string", None
    return None, None, Response(
        {"detail": "Please supply a CSV file or csv_content string."},
        status=status.HTTP_400_BAD_REQUEST,
    )


def _build_csv_preview_response(decoded_text: str, detected_enc: str, target_pool: QuestionPool = None) -> Response:
    result = parse_and_validate_csv(
        decoded_text,
        target_pools=[target_pool] if target_pool is not None else None,
        commit=False,
    )
    result["detected_encoding"] = detected_enc
    result["supported_encodings"] = SUPPORTED_ENCODINGS
    if target_pool is not None:
        result["target_pool"] = {
            "id": str(target_pool.id),
            "name": target_pool.name,
            "code": target_pool.code,
            "question_type": target_pool.question_type,
        }

    section_inspection = result.pop("section_inspection", None)
    raw_sections_list = result.pop("raw_sections_list", None)
    if section_inspection is None:
        if raw_sections_list is None:
            raw_sections_list = []
            section_counts = result.get("section_counts") or {}
            for sec_name, cnt in section_counts.items():
                raw_sections_list.extend([sec_name] * int(cnt or 1))
        section_inspection = inspect_sections_against_directory(
            raw_sections_list,
            default_code="CODING" if result.get("detected_type") == "CODING" else "APTITUDE",
        )

    result["detected_sections"] = section_inspection["detected_sections"]
    result["unmatched_sections_count"] = section_inspection["unmatched_sections_count"]
    result["duplicate_section_variants"] = section_inspection["duplicate_section_variants"]
    result["requires_section_resolution"] = section_inspection["unmatched_sections_count"] > 0
    result["sample_rows"] = [
        {
            "row_idx": s.get("row_number", 0),
            "prompt": s.get("prompt", "")[:120],
            "section_type": s.get("section_type") or ("CODING" if s.get("type") == "CODING" else "APTITUDE"),
            "correct_option": s.get("correct_option", "N/A"),
            "difficulty": s.get("difficulty", "MEDIUM"),
        }
        for s in result.get("preview_samples", [])
    ]
    result["available_sections"] = section_inspection["available_sections"]
    result["valid_rows"] = result.get("valid_count", 0)

    return Response(result, status=status.HTTP_200_OK if result.get("success") else status.HTTP_400_BAD_REQUEST)


def _execute_csv_import_commit(
    request,
    decoded_text: str,
    detected_enc: str,
    target_assessment=None,
    target_pools=None,
    destination_mode: str = "GLOBAL_ONLY",
    is_global: bool = True,
) -> Response:
    section_mapping = request.data.get("section_mapping", {})
    if isinstance(section_mapping, str):
        try:
            section_mapping = json.loads(section_mapping)
        except Exception:
            section_mapping = {}

    require_section_resolution = _parse_bool_flag(
        request.data.get("require_section_resolution"),
        default=False,
    )

    target_pools = list(target_pools or [])
    result = parse_and_validate_csv(
        decoded_text,
        target_assessment=target_assessment,
        target_pools=target_pools,
        section_mapping=section_mapping,
        commit=True,
        is_global=is_global,
        require_section_resolution=require_section_resolution,
    )
    result["detected_encoding"] = detected_enc
    result["destination_mode"] = destination_mode
    result["add_to_global_bank"] = bool(is_global)
    result["assigned_pools"] = [
        {"id": str(p.id), "name": p.name, "questions_count": p.items.count()}
        for p in target_pools
    ]
    result["assessment_id"] = str(target_assessment.id) if target_assessment else None
    result["assessment_title"] = target_assessment.title if target_assessment else None
    result["total_pool_count"] = target_assessment.questions.count() if target_assessment else None
    result["imported_to"] = "QUESTION_POOLS" if target_pools else ("ASSESSMENT_POOL" if target_assessment else "QUESTION_BANK")
    result["skipped_count"] = 0

    if result.get("success"):
        log_assessment_audit(
            action=AssessmentAuditLog.Action.QUESTIONS_IMPORTED,
            entity_type="QUESTION_POOL" if (target_pools and not is_global) else "QUESTION_BANK",
            entity_id=str(target_assessment.id) if target_assessment else (str(target_pools[0].id) if target_pools else "GLOBAL"),
            user=request.user,
            details={
                "imported_count": result.get("imported_count", 0),
                "detected_type": result.get("detected_type"),
                "detected_encoding": detected_enc,
                "is_global": bool(is_global),
                "pool_ids": [str(p.id) for p in target_pools],
            },
        )
        return Response(result, status=status.HTTP_200_OK)
    return Response(result, status=status.HTTP_400_BAD_REQUEST)


class AdminQuestionImportPreviewView(APIView):
    """
    Robust CSV question import preview supporting multiple encodings,
    smart header aliasing, delimiter detection, and coding questions.
    """
    permission_classes = [IsCSLAdminUser]

    def post(self, request):
        decoded_text, detected_enc, err_resp = _extract_csv_from_request(request)
        if err_resp is not None:
            return err_resp

        target_pool = None
        pool_id = request.data.get("pool_id") or request.query_params.get("pool_id")
        if pool_id:
            target_pool = QuestionPool.objects.filter(id=pool_id).first()

        return _build_csv_preview_response(decoded_text, detected_enc, target_pool=target_pool)


class AdminQuestionImportCSVView(APIView):
    """
    Explicit, safe CSV Question Bank import.
    Supports Global Bank, Existing Pools, New Pool, or Pool-Only scoping.
    """
    permission_classes = [IsCSLAdminUser]

    def post(self, request):
        destination_mode = (request.data.get("destination_mode") or "GLOBAL_ONLY").upper()
        pool_ids = request.data.get("pool_ids", [])
        if isinstance(pool_ids, str):
            try:
                pool_ids = json.loads(pool_ids)
            except Exception:
                pool_ids = [pool_ids]
        single_pool_id = request.data.get("pool_id")
        if single_pool_id and single_pool_id not in pool_ids:
            pool_ids = list(pool_ids) + [single_pool_id]

        new_pool_name = (request.data.get("new_pool_name") or "").strip()

        target_pools = []
        if destination_mode in ["EXISTING_POOLS", "GLOBAL_AND_POOLS", "POOL_ONLY"] and pool_ids:
            target_pools = list(QuestionPool.objects.filter(id__in=pool_ids, is_active=True))

        assessment_id = request.data.get("assessment_id")
        assessment = None
        if assessment_id:
            try:
                assessment = Assessment.objects.get(id=assessment_id)
            except (Assessment.DoesNotExist, ValueError):
                return Response(
                    {"assessment_id": [f"Selected assessment '{assessment_id}' does not exist or is invalid."]},
                    status=status.HTTP_404_NOT_FOUND,
                )

        decoded_text, detected_enc, err_resp = _extract_csv_from_request(request)
        if err_resp is not None:
            return err_resp

        if destination_mode in ["NEW_POOL", "GLOBAL_AND_NEW_POOL"] and new_pool_name:
            preview_probe = parse_and_validate_csv(decoded_text, commit=False)
            inferred_pool_type = preview_probe.get("detected_type") or "MCQ"
            import re as _re
            clean_code = _re.sub(r"[^A-Z0-9]", "", new_pool_name.upper())[:12] or "POOL"
            new_code = clean_code
            counter = 1
            while QuestionPool.objects.filter(code=new_code).exists():
                new_code = f"{clean_code[:8]}_{counter}"
                counter += 1
            created_pool = QuestionPool.objects.create(
                name=new_pool_name,
                code=new_code,
                question_type=inferred_pool_type if inferred_pool_type in POOL_QUESTION_TYPES else "MCQ",
                description=f"Created during CSV import on {timezone.now().strftime('%Y-%m-%d')}",
                is_active=True,
            )
            target_pools.append(created_pool)

        default_is_global = destination_mode != "POOL_ONLY"
        is_global = _parse_bool_flag(request.data.get("add_to_global_bank"), default=default_is_global)

        return _execute_csv_import_commit(
            request=request,
            decoded_text=decoded_text,
            detected_enc=detected_enc,
            target_assessment=assessment,
            target_pools=target_pools,
            destination_mode=destination_mode,
            is_global=is_global,
        )


class AdminQuestionPoolImportPreviewView(APIView):
    """Direct CSV preview endpoint scoped to a specific QuestionPool (MCQ pools only)."""
    permission_classes = [IsCSLAdminUser]

    def post(self, request, pk):
        pool = get_object_or_404(QuestionPool, pk=pk)
        if pool.question_type != QuestionPool.QuestionType.MCQ:
            return Response(
                {
                    "detail": (
                        f"CSV import is only permitted for MCQ Question Pools. "
                        f"Pool '{pool.name}' is classified as '{pool.question_type or 'UNCLASSIFIED'}'."
                    )
                },
                status=status.HTTP_400_BAD_REQUEST,
            )
        decoded_text, detected_enc, err_resp = _extract_csv_from_request(request)
        if err_resp is not None:
            return err_resp
        return _build_csv_preview_response(decoded_text, detected_enc, target_pool=pool)


class AdminQuestionPoolImportCSVView(APIView):
    """
    Direct CSV import endpoint scoped to a specific QuestionPool (MCQ pools only).
    Pool-scoped by default (is_global=False); only adds to Global Question Bank when
    add_to_global_bank=true is explicitly selected.
    """
    permission_classes = [IsCSLAdminUser]

    def post(self, request, pk):
        pool = get_object_or_404(QuestionPool, pk=pk)
        if pool.question_type != QuestionPool.QuestionType.MCQ:
            return Response(
                {
                    "detail": (
                        f"CSV import is only permitted for MCQ Question Pools. "
                        f"Pool '{pool.name}' is classified as '{pool.question_type or 'UNCLASSIFIED'}'."
                    )
                },
                status=status.HTTP_400_BAD_REQUEST,
            )
        decoded_text, detected_enc, err_resp = _extract_csv_from_request(request)
        if err_resp is not None:
            return err_resp

        add_to_global = _parse_bool_flag(request.data.get("add_to_global_bank"), default=False)
        return _execute_csv_import_commit(
            request=request,
            decoded_text=decoded_text,
            detected_enc=detected_enc,
            target_assessment=None,
            target_pools=[pool],
            destination_mode="GLOBAL_AND_POOLS" if add_to_global else "POOL_ONLY",
            is_global=add_to_global,
        )


class AdminQuestionBulkAssignPoolView(APIView):
    """
    Bulk assigns questions to one or more Question Pools, enforcing pool question_type compatibility.
    """
    permission_classes = [IsCSLAdminUser]

    def post(self, request):
        question_ids = request.data.get("question_ids", [])
        if isinstance(question_ids, str):
            try:
                question_ids = json.loads(question_ids)
            except Exception:
                question_ids = [question_ids]

        pool_ids = request.data.get("pool_ids", [])
        if isinstance(pool_ids, str):
            try:
                pool_ids = json.loads(pool_ids)
            except Exception:
                pool_ids = [pool_ids]

        new_pool_name = (request.data.get("new_pool_name") or "").strip()

        if not question_ids:
            return Response({"detail": "No questions selected."}, status=status.HTTP_400_BAD_REQUEST)

        questions = list(
            QuestionBank.objects.select_related("programming_details").filter(id__in=question_ids)
        )
        if not questions:
            return Response({"detail": "Selected questions not found."}, status=status.HTTP_404_NOT_FOUND)

        target_pools = []
        if pool_ids:
            valid_pool_uuids = []
            for pid in pool_ids:
                try:
                    valid_pool_uuids.append(uuid.UUID(str(pid)))
                except (ValueError, TypeError):
                    pass
            if valid_pool_uuids:
                target_pools.extend(list(QuestionPool.objects.filter(id__in=valid_pool_uuids, is_active=True)))

        created_new_pool = None
        if new_pool_name:
            distinct_types = {get_question_canonical_type(q) for q in questions}
            if len(distinct_types) > 1:
                return Response(
                    {"detail": "Cannot create a single Question Pool from a mixed selection of MCQ and Coding questions."},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            requested_new_type = str(request.data.get("new_pool_type") or next(iter(distinct_types))).strip().upper()
            if requested_new_type not in POOL_QUESTION_TYPES:
                return Response(
                    {"detail": f"Invalid new_pool_type '{requested_new_type}'."},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            import re as _re
            clean_code = _re.sub(r"[^A-Z0-9]", "", new_pool_name.upper())[:12] or "POOL"
            new_code = clean_code
            counter = 1
            while QuestionPool.objects.filter(code=new_code).exists():
                new_code = f"{clean_code[:8]}_{counter}"
                counter += 1
            created_new_pool = QuestionPool(
                name=new_pool_name,
                code=new_code,
                question_type=requested_new_type,
                description=f"Created for bulk assignment on {timezone.now().strftime('%Y-%m-%d')}",
                is_active=True,
            )

        if not target_pools and created_new_pool is None:
            return Response(
                {"detail": "Please select an existing pool or specify a new pool name."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        for pool in target_pools:
            ensure_pool_accepts_questions(pool, questions)

        if created_new_pool is not None:
            ensure_pool_accepts_questions(created_new_pool, questions)

        with transaction.atomic():
            if created_new_pool is not None:
                created_new_pool.save()
                target_pools.append(created_new_pool)
            for pool in target_pools:
                for q in questions:
                    QuestionPoolItem.objects.get_or_create(pool=pool, question=q)
                log_assessment_audit(
                    action=AssessmentAuditLog.Action.QUESTION_POOL_UPDATED,
                    entity_type="QUESTION_POOL",
                    entity_id=str(pool.id),
                    user=request.user,
                    details={
                        "action": "BULK_ASSIGN",
                        "assigned_count": len(questions),
                        "pool_name": pool.name,
                    },
                )

        return Response({
            "success": True,
            "assigned_count": len(questions),
            "target_pools": [{"id": str(p.id), "name": p.name} for p in target_pools],
            "message": f"Successfully assigned {len(questions)} question(s) to {len(target_pools)} pool(s).",
        })


class AdminQuestionBulkUpdateView(APIView):
    permission_classes = [IsCSLAdminUser]

    def post(self, request):
        serializer = AdminQuestionBulkUpdateSerializer(data=request.data)
        if not serializer.is_valid():
            return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)

        ids = serializer.validated_data["ids"]
        updates = {}
        for field in ["section_type", "category", "difficulty", "is_active"]:
            if field in serializer.validated_data:
                updates[field] = serializer.validated_data[field]

        if not updates:
            return Response({"detail": "No valid fields provided for bulk update."}, status=status.HTTP_400_BAD_REQUEST)

        with transaction.atomic():
            matched_qs = QuestionBank.objects.filter(id__in=ids)
            if "section_type" in updates:
                sec_type = updates["section_type"]
                sec_obj = AssessmentSection.objects.filter(code__iexact=sec_type).first() or AssessmentSection.objects.filter(name__iexact=sec_type).first()
                if sec_obj:
                    updates["section"] = sec_obj
                    updates["section_type"] = sec_obj.code
            updated_count = matched_qs.update(**updates)

        return Response({
            "updated_count": updated_count,
            "message": f"Successfully updated {updated_count} question(s).",
        })


class AdminSectionListCreateView(APIView):
    """
    CRUD API for reusable assessment sections library.
    Sections are persistent across the platform and selectable across multiple assessments.
    """
    permission_classes = [IsCSLAdminUser]

    def get(self, request):
        sections = AssessmentSection.objects.all().order_by("order", "name")
        serializer = AdminAssessmentSectionSerializer(sections, many=True)
        return Response(serializer.data)

    def post(self, request):
        serializer = AdminAssessmentSectionSerializer(data=request.data)
        if serializer.is_valid():
            section = serializer.save()
            return Response(AdminAssessmentSectionSerializer(section).data, status=status.HTTP_201_CREATED)
        return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)


class AdminSectionDetailView(APIView):
    """
    Detailed management for an individual reusable section: get, update, safe delete.
    Safe deletion enforces integrity: prevents deleting sections in use by questions or assessments.
    """
    permission_classes = [IsCSLAdminUser]

    def get_object(self, pk):
        return get_object_or_404(AssessmentSection, pk=pk)

    def get(self, request, pk):
        section = self.get_object(pk)
        return Response(AdminAssessmentSectionSerializer(section).data)

    def put(self, request, pk):
        section = self.get_object(pk)
        old_code = section.code
        serializer = AdminAssessmentSectionSerializer(section, data=request.data, partial=True)
        if serializer.is_valid():
            with transaction.atomic():
                section = serializer.save()
                if old_code != section.code:
                    QuestionBank.objects.filter(
                        Q(section=section) | Q(section_type__iexact=old_code)
                    ).update(section=section, section_type=section.code)
            return Response(AdminAssessmentSectionSerializer(section).data)
        return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)

    def delete(self, request, pk):
        section = self.get_object(pk)
        q_count = QuestionBank.objects.filter(Q(section=section) | Q(section_type=section.code)).count()
        a_count = section.assessment_allocations.count()

        if q_count > 0 or a_count > 0:
            return Response(
                {
                    "detail": f"Cannot delete section '{section.name}' because {q_count} question(s) and {a_count} assessment(s) depend on it. Please deactivate the section instead."
                },
                status=status.HTTP_400_BAD_REQUEST,
            )

        section_name = section.name
        section.delete()
        return Response(
            {"message": f"Section '{section_name}' deleted successfully."},
            status=status.HTTP_200_OK,
        )


class AdminSectionBulkDeleteView(APIView):
    """
    Bulk deletion for reusable assessment sections.
    Safely enforces referential integrity: blocks deletion of sections referenced by questions or assessments.
    """
    permission_classes = [IsCSLAdminUser]

    def post(self, request):
        ids = request.data.get("ids", [])
        if not ids or not isinstance(ids, list):
            return Response({"detail": "A non-empty list of section IDs is required."}, status=status.HTTP_400_BAD_REQUEST)

        valid_ids = []
        for raw_id in ids:
            try:
                valid_ids.append(int(raw_id))
            except (ValueError, TypeError):
                continue

        if not valid_ids:
            return Response({"detail": "No valid section IDs provided."}, status=status.HTTP_400_BAD_REQUEST)

        deleted_ids = []
        blocked_sections = []

        with transaction.atomic():
            sections = AssessmentSection.objects.filter(id__in=valid_ids)
            for s in sections:
                q_count = QuestionBank.objects.filter(Q(section=s) | Q(section_type=s.code)).count()
                a_count = s.assessment_allocations.count()
                if q_count > 0 or a_count > 0:
                    blocked_sections.append({
                        "id": s.id,
                        "name": s.name,
                        "questions_count": q_count,
                        "assessments_count": a_count,
                    })
                else:
                    deleted_ids.append(s.id)
                    s.delete()

        log_assessment_audit(
            action=AssessmentAuditLog.Action.SECTIONS_BULK_DELETED,
            entity_type="SECTION",
            entity_id="BULK",
            user=request.user,
            details={"deleted_ids": deleted_ids, "blocked_count": len(blocked_sections)},
        )

        msg = f"Deleted {len(deleted_ids)} section(s)."
        if blocked_sections:
            msg += f" {len(blocked_sections)} section(s) could not be deleted because questions or assessments depend on them. Please deactivate them instead."

        return Response({
            "message": msg,
            "deleted_count": len(deleted_ids),
            "blocked_count": len(blocked_sections),
            "deleted_ids": deleted_ids,
            "blocked_sections": blocked_sections,
        }, status=status.HTTP_200_OK)


class AdminConfigView(APIView):
    permission_classes = [IsCSLAdminUser]

    def get(self, request):
        config = AssessmentConfig.objects.filter(is_active=True).first()
        if not config:
            config = AssessmentConfig.objects.create()
        return Response(AdminAssessmentConfigSerializer(config).data)

    def put(self, request):
        config = AssessmentConfig.objects.filter(is_active=True).first()
        if not config:
            config = AssessmentConfig.objects.create()

        serializer = AdminAssessmentConfigSerializer(config, data=request.data, partial=True)
        if serializer.is_valid():
            serializer.save()
            return Response(serializer.data)
        return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)


# ==============================================================================
# LIVE ATTEMPTS & SESSIONS
# ==============================================================================

class AdminLiveAttemptsView(APIView):
    permission_classes = [IsCSLAdminUser]

    def get(self, request):
        queryset = (
            AssessmentAttempt.objects.filter(is_simulation=False)
            .select_related("candidate__college_ref", "assessment", "config")
            .prefetch_related(
                "assessment__section_allocations",
                "code_submissions__programming_question",
            )
            .annotate(
                annotated_answered_count=Count(
                    "question_snapshots",
                    filter=(
                        ~Q(question_snapshots__selected_option="")
                        | (Q(question_snapshots__programming_data__isnull=False) & Q(question_snapshots__answered_at__isnull=False))
                    ),
                    distinct=True,
                ),
                annotated_total_questions=Count("question_snapshots", distinct=True),
                annotated_integrity_events_count=Count("integrity_events", distinct=True),
            )
            .order_by("-created_at")
        )

        assessment_id = request.query_params.get("assessment_id", "").strip()
        if assessment_id:
            queryset = queryset.filter(assessment_id=assessment_id)

        college_id = request.query_params.get("college_id", "").strip()
        if college_id:
            queryset = queryset.filter(candidate__college_ref_id=college_id)

        state = request.query_params.get("state", "").strip()
        if state:
            queryset = queryset.filter(state=state)

        search = request.query_params.get("search", "").strip()
        if search:
            queryset = queryset.filter(
                Q(candidate__full_name__icontains=search)
                | Q(candidate__register_number__icontains=search)
                | Q(candidate__college__icontains=search)
            )

        filter_preset = request.query_params.get("filter_preset", "").strip().lower()
        if filter_preset == "stale":
            from datetime import timedelta
            threshold = timezone.now() - timedelta(seconds=90)
            queryset = queryset.filter(
                state=AssessmentAttempt.State.IN_PROGRESS,
                last_heartbeat__lt=threshold,
            )
        elif filter_preset == "incomplete":
            queryset = queryset.filter(
                state__in=[AssessmentAttempt.State.CREATED, AssessmentAttempt.State.IN_PROGRESS]
            )
        elif filter_preset == "submitted":
            queryset = queryset.filter(
                state__in=[
                    AssessmentAttempt.State.SUBMITTED,
                    AssessmentAttempt.State.COMPLETED_PENDING_MANUAL_EVALUATION,
                ]
            )
        elif filter_preset == "flagged":
            queryset = queryset.filter(
                Q(is_flagged=True) | Q(state=AssessmentAttempt.State.FLAGGED_FOR_REVIEW)
            )
        elif filter_preset == "pending_manual_evaluation":
            queryset = queryset.filter(
                state=AssessmentAttempt.State.COMPLETED_PENDING_MANUAL_EVALUATION
            )
        elif filter_preset == "evaluation_failed":
            queryset = queryset.filter(
                code_submissions__review_status=CodeSubmission.ReviewStatus.EVALUATION_FAILED
            ).distinct()
        elif filter_preset == "auto_evaluated":
            queryset = queryset.filter(
                code_submissions__review_status=CodeSubmission.ReviewStatus.AUTO_BROWSER_EVALUATED
            ).distinct()

        coding_eval_status_filter = request.query_params.get("coding_eval_status", "").strip().upper()
        if coding_eval_status_filter in ("AUTO_EVALUATED", "EVALUATION_FAILED", "IN_PROGRESS", "MANUAL_REVIEW_REQUIRED", "FINALIZED", "NONE"):
            from .services import get_attempt_coding_evaluation_summary
            matching_ids = [
                att.id
                for att in queryset[:300]
                if get_attempt_coding_evaluation_summary(att)["coding_eval_status"] == coding_eval_status_filter
            ]
            queryset = queryset.filter(id__in=matching_ids)

        page = request.query_params.get("page")
        if page:
            page_obj, meta = _paginate_queryset(request, queryset, default_page_size=25)
            serializer = AdminLiveAttemptSerializer(page_obj.object_list, many=True)
            return Response({**meta, "results": serializer.data})

        serializer = AdminLiveAttemptSerializer(queryset[:150], many=True)
        return Response(serializer.data)


class AdminAttemptReviewView(APIView):
    permission_classes = [IsCSLAdminUser]

    def get(self, request, attempt_id):
        attempt = get_object_or_404(
            AssessmentAttempt.objects.select_related("candidate__college_ref", "assessment").prefetch_related(
                "question_snapshots__question__programming_details",
                "integrity_events",
                "code_submissions__programming_question__question",
                "code_submissions__test_results__test_case",
                "assessment__section_allocations__section",
            ),
            id=attempt_id,
        )
        serializer = AdminAttemptReviewSerializer(attempt)
        return Response(serializer.data)

    def post(self, request, attempt_id):
        attempt = get_object_or_404(AssessmentAttempt, id=attempt_id)
        action = request.data.get("action", "").strip().upper()
        notes = request.data.get("notes", "").strip()

        if action == "CLEAR_FLAG":
            attempt.is_flagged = False
            if notes:
                attempt.flag_reason = f"{attempt.flag_reason}\n[Admin Cleared]: {notes}".strip()
            attempt.save(update_fields=["is_flagged", "flag_reason"])
            return Response({"message": "Attempt flag cleared."})
        elif action == "FLAG":
            attempt.is_flagged = True
            if notes:
                attempt.flag_reason = f"{attempt.flag_reason}\n[Admin Flagged]: {notes}".strip()
            attempt.save(update_fields=["is_flagged", "flag_reason"])
            return Response({"message": "Attempt flagged for review."})

        return Response({"detail": "Invalid action. Use CLEAR_FLAG or FLAG."}, status=status.HTTP_400_BAD_REQUEST)

    def delete(self, request, attempt_id):
        attempt = get_object_or_404(AssessmentAttempt, id=attempt_id)
        cand_name = attempt.candidate.full_name
        with transaction.atomic():
            # Cascade deletion of snapshots and integrity events
            attempt.question_snapshots.all().delete()
            attempt.integrity_events.all().delete()
            attempt.delete()

            log_assessment_audit(
                action=AssessmentAuditLog.Action.ATTEMPT_DELETED,
                entity_type="ATTEMPT",
                entity_id=str(attempt_id),
                user=request.user,
                details={"candidate_name": cand_name},
            )

        return Response({
            "message": f"Assessment attempt for '{cand_name}' was deleted successfully.",
            "id": str(attempt_id),
        }, status=status.HTTP_200_OK)


class AdminAttemptBulkDeleteView(APIView):
    """
    Bulk deletion for test, invalid, or obsolete candidate assessment attempts.
    Cascades question snapshots and proctoring integrity events in a single transaction.
    """
    permission_classes = [IsCSLAdminUser]

    def post(self, request):
        ids = request.data.get("ids", [])
        if not ids or not isinstance(ids, list):
            return Response({"detail": "A non-empty list of attempt IDs is required."}, status=status.HTTP_400_BAD_REQUEST)

        valid_uuids = []
        for raw_id in ids:
            try:
                valid_uuids.append(uuid.UUID(str(raw_id)))
            except (ValueError, TypeError):
                continue

        if not valid_uuids:
            return Response({"detail": "No valid attempt UUIDs provided."}, status=status.HTTP_400_BAD_REQUEST)

        with transaction.atomic():
            attempts = AssessmentAttempt.objects.filter(id__in=valid_uuids)
            count = attempts.count()
            AttemptQuestionSnapshot.objects.filter(attempt__in=attempts).delete()
            IntegrityEvent.objects.filter(attempt__in=attempts).delete()
            attempts.delete()

        log_assessment_audit(
            action=AssessmentAuditLog.Action.ATTEMPTS_BULK_DELETED,
            entity_type="ATTEMPT",
            entity_id="BULK",
            user=request.user,
            details={"deleted_count": count},
        )

        return Response({
            "message": f"Successfully deleted {count} assessment attempt(s) and their associated snapshots and logs.",
            "deleted_count": count,
        }, status=status.HTTP_200_OK)


class AdminCodeSubmissionReviewView(APIView):
    """
    Authorized administrator evaluation endpoint for browser-first coding submissions.
    Validates manual score against question max_marks, preserves full submission
    history, and recalculates authoritative attempt coding scores and completion state.
    """
    permission_classes = [IsCSLAdminUser]

    def post(self, request, submission_id):
        submission = get_object_or_404(
            CodeSubmission.objects.select_related("attempt", "candidate", "programming_question__question"),
            id=submission_id,
        )

        raw_status = str(request.data.get("review_status") or "").strip().upper()
        if raw_status not in CodeSubmission.ReviewStatus.values:
            return Response(
                {
                    "detail": f"Invalid review_status '{raw_status}'. Valid statuses: {', '.join(CodeSubmission.ReviewStatus.values)}."
                },
                status=status.HTTP_400_BAD_REQUEST,
            )

        review_notes = str(request.data.get("review_notes") or "").strip()
        max_marks = float(submission.max_marks or getattr(submission.programming_question.question, "marks", 1) or 1)
        raw_score = request.data.get("score_awarded", None)

        if raw_status in (
            CodeSubmission.ReviewStatus.PENDING_REVIEW,
            CodeSubmission.ReviewStatus.UNDER_REVIEW,
            CodeSubmission.ReviewStatus.EVALUATION_IN_PROGRESS,
        ):
            final_score = 0.0
            final_verdict = CodeSubmission.Verdict.PENDING
        elif raw_status == CodeSubmission.ReviewStatus.EVALUATION_FAILED:
            final_score = 0.0
            final_verdict = CodeSubmission.Verdict.INTERNAL_ERROR
        elif raw_status == CodeSubmission.ReviewStatus.AUTO_BROWSER_EVALUATED:
            eval_summary = submission.evaluation_summary or {}
            summary_score = float(eval_summary.get("score_awarded", submission.score_awarded or 0.0) or 0.0)
            final_score = min(max(0.0, summary_score), max_marks)
            summary_verdict = str(eval_summary.get("verdict") or submission.verdict or "").strip().upper()
            final_verdict = (
                summary_verdict
                if summary_verdict in CodeSubmission.Verdict.values
                else (CodeSubmission.Verdict.ACCEPTED if final_score >= max_marks else CodeSubmission.Verdict.WRONG_ANSWER)
            )
        elif raw_status == CodeSubmission.ReviewStatus.MANUALLY_REJECTED:
            if raw_score is not None and str(raw_score).strip() != "":
                try:
                    parsed = float(raw_score)
                except (TypeError, ValueError):
                    return Response({"detail": "score_awarded must be numeric."}, status=status.HTTP_400_BAD_REQUEST)
                if parsed < 0 or parsed > 0:
                    return Response(
                        {"detail": "Rejected submissions cannot be awarded positive marks."},
                        status=status.HTTP_400_BAD_REQUEST,
                    )
            final_score = 0.0
            final_verdict = CodeSubmission.Verdict.WRONG_ANSWER
        elif raw_status == CodeSubmission.ReviewStatus.MANUALLY_ACCEPTED:
            if raw_score is None or str(raw_score).strip() == "":
                final_score = max_marks
            else:
                try:
                    final_score = float(raw_score)
                except (TypeError, ValueError):
                    return Response({"detail": "score_awarded must be numeric."}, status=status.HTTP_400_BAD_REQUEST)
                if final_score < 0 or final_score > max_marks:
                    return Response(
                        {"detail": f"score_awarded ({final_score}) must be between 0 and max_marks ({max_marks})."},
                        status=status.HTTP_400_BAD_REQUEST,
                    )
            final_verdict = CodeSubmission.Verdict.ACCEPTED
        else:  # MANUALLY_SCORED
            if raw_score is None or str(raw_score).strip() == "":
                return Response(
                    {"detail": "score_awarded is required when review_status is MANUALLY_SCORED."},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            try:
                final_score = float(raw_score)
            except (TypeError, ValueError):
                return Response({"detail": "score_awarded must be numeric."}, status=status.HTTP_400_BAD_REQUEST)
            if final_score < 0 or final_score > max_marks:
                return Response(
                    {"detail": f"score_awarded ({final_score}) must be between 0 and max_marks ({max_marks})."},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            final_verdict = CodeSubmission.Verdict.ACCEPTED if final_score > 0 else CodeSubmission.Verdict.WRONG_ANSWER

        with transaction.atomic():
            submission.review_status = raw_status
            submission.score_awarded = round(final_score, 2)
            submission.verdict = final_verdict
            submission.review_notes = review_notes
            submission.reviewed_by = request.user
            submission.reviewed_at = timezone.now()
            submission.save(
                update_fields=[
                    "review_status",
                    "score_awarded",
                    "verdict",
                    "review_notes",
                    "reviewed_by",
                    "reviewed_at",
                ]
            )

            updated_attempt = recalculate_attempt_coding_scores(submission.attempt_id)

            log_assessment_audit(
                action=AssessmentAuditLog.Action.CODE_SUBMISSION_REVIEWED,
                entity_type="CODE_SUBMISSION",
                entity_id=str(submission.id),
                user=request.user,
                details={
                    "attempt_id": str(submission.attempt_id),
                    "question_id": submission.programming_question.question_id if submission.programming_question else None,
                    "review_status": submission.review_status,
                    "score_awarded": submission.score_awarded,
                    "max_marks": max_marks,
                },
            )

        from .services import get_attempt_coding_evaluation_summary
        eval_summary = get_attempt_coding_evaluation_summary(updated_attempt)

        return Response(
            {
                "message": "Coding submission evaluation recorded.",
                "submission": {
                    "id": str(submission.id),
                    "review_status": submission.review_status,
                    "verdict": submission.verdict,
                    "score_awarded": submission.score_awarded,
                    "max_marks": submission.max_marks,
                    "review_notes": submission.review_notes,
                    "reviewed_at": submission.reviewed_at.isoformat() if submission.reviewed_at else None,
                },
                "attempt": {
                    "id": str(updated_attempt.id),
                    "state": updated_attempt.state,
                    "coding_score": updated_attempt.coding_score,
                    "total_score": updated_attempt.total_score,
                    "percentage": updated_attempt.percentage,
                    "is_manual_evaluation_pending": eval_summary["is_manual_evaluation_pending"],
                    "coding_eval_status": eval_summary["coding_eval_status"],
                },
            },
            status=status.HTTP_200_OK,
        )


# ==============================================================================
# RESULTS & INTEGRITY EVENTS
# ==============================================================================

class AdminResultsView(APIView):
    permission_classes = [IsCSLAdminUser]

    def get(self, request):
        queryset = AssessmentAttempt.objects.filter(
            state__in=[
                AssessmentAttempt.State.SUBMITTED,
                AssessmentAttempt.State.COMPLETED_PENDING_MANUAL_EVALUATION,
                AssessmentAttempt.State.TIMED_OUT,
                AssessmentAttempt.State.FLAGGED_FOR_REVIEW,
                AssessmentAttempt.State.AUTO_SUBMITTED,
            ],
            is_simulation=False
        ).select_related("candidate__college_ref", "assessment").order_by("-submitted_at", "-created_at")

        assessment_id = request.query_params.get("assessment_id", "").strip()
        if assessment_id:
            queryset = queryset.filter(assessment_id=assessment_id)

        college_id = request.query_params.get("college_id", "").strip()
        if college_id:
            queryset = queryset.filter(candidate__college_ref_id=college_id)

        search = request.query_params.get("search", "").strip()
        if search:
            queryset = queryset.filter(
                Q(candidate__full_name__icontains=search)
                | Q(candidate__register_number__icontains=search)
                | Q(candidate__college__icontains=search)
            )

        if request.query_params.get("page"):
            page_obj, meta = _paginate_queryset(request, queryset, default_page_size=25)
            serializer = AdminResultSerializer(page_obj.object_list, many=True)
            return Response({**meta, "results": serializer.data})

        serializer = AdminResultSerializer(queryset[:150], many=True)
        return Response(serializer.data)


class AdminIntegrityEventsView(APIView):
    permission_classes = [IsCSLAdminUser]

    def get(self, request):
        queryset = IntegrityEvent.objects.filter(
            attempt__is_simulation=False,
            attempt__candidate__is_simulation=False,
        ).select_related(
            "attempt__candidate__college_ref", "attempt__assessment", "reviewed_by"
        ).order_by("-server_timestamp")

        event_type = request.query_params.get("event_type", "").strip()
        if event_type:
            queryset = queryset.filter(event_type=event_type)

        is_reviewed = request.query_params.get("is_reviewed", "").strip()
        if is_reviewed.lower() in ["true", "1"]:
            queryset = queryset.filter(is_reviewed=True)
        elif is_reviewed.lower() in ["false", "0"]:
            queryset = queryset.filter(is_reviewed=False)

        attempt_id = request.query_params.get("attempt_id", "").strip()
        if attempt_id:
            queryset = queryset.filter(attempt_id=attempt_id)

        assessment_id = request.query_params.get("assessment_id", "").strip()
        if assessment_id:
            queryset = queryset.filter(attempt__assessment_id=assessment_id)

        college_id = request.query_params.get("college_id", "").strip()
        if college_id:
            queryset = queryset.filter(attempt__candidate__college_ref_id=college_id)

        search = request.query_params.get("search", "").strip()
        if search:
            queryset = queryset.filter(
                Q(attempt__candidate__full_name__icontains=search)
                | Q(attempt__candidate__register_number__icontains=search)
                | Q(attempt__candidate__college__icontains=search)
                | Q(event_id__icontains=search)
                | Q(review_notes__icontains=search)
            )

        if request.query_params.get("page"):
            page_obj, meta = _paginate_queryset(request, queryset, default_page_size=25)
            serializer = AdminIntegrityEventSerializer(page_obj.object_list, many=True)
            return Response({**meta, "results": serializer.data})

        serializer = AdminIntegrityEventSerializer(queryset[:200], many=True)
        return Response(serializer.data)


class AdminIntegrityEventReviewActionView(APIView):
    permission_classes = [IsCSLAdminUser]

    def post(self, request, pk):
        event = get_object_or_404(
            IntegrityEvent.objects.select_related("attempt__candidate", "reviewed_by"),
            pk=pk,
        )
        is_reviewed = request.data.get("is_reviewed", True)
        if isinstance(is_reviewed, str):
            is_reviewed = is_reviewed.lower() in ["true", "1", "yes"]
        review_notes = str(request.data.get("review_notes", "")).strip()

        event.is_reviewed = bool(is_reviewed)
        event.review_notes = review_notes
        event.reviewed_by = request.user
        event.reviewed_at = timezone.now() if event.is_reviewed else None
        event.save(update_fields=["is_reviewed", "review_notes", "reviewed_by", "reviewed_at"])

        serializer = AdminIntegrityEventSerializer(event)
        return Response({
            "event": serializer.data,
            "message": "Integrity event review status updated successfully.",
        })

    def delete(self, request, pk):
        event = get_object_or_404(IntegrityEvent, pk=pk)
        ev_type = event.event_type
        event.delete()

        log_assessment_audit(
            action=AssessmentAuditLog.Action.INTEGRITY_EVENT_DELETED,
            entity_type="INTEGRITY_EVENT",
            entity_id=str(pk),
            user=request.user,
            details={"event_type": ev_type},
        )

        return Response({
            "message": f"Integrity event #{pk} was deleted successfully.",
            "id": pk,
        }, status=status.HTTP_200_OK)


class AdminIntegrityEventBulkDeleteView(APIView):
    """
    Bulk deletion for proctoring integrity audit events.
    """
    permission_classes = [IsCSLAdminUser]

    def post(self, request):
        ids = request.data.get("ids", [])
        if not ids or not isinstance(ids, list):
            return Response({"detail": "A non-empty list of integrity event IDs is required."}, status=status.HTTP_400_BAD_REQUEST)

        valid_ids = []
        for raw_id in ids:
            try:
                valid_ids.append(int(raw_id))
            except (ValueError, TypeError):
                continue

        if not valid_ids:
            return Response({"detail": "No valid event IDs provided."}, status=status.HTTP_400_BAD_REQUEST)

        with transaction.atomic():
            events = IntegrityEvent.objects.filter(id__in=valid_ids)
            count = events.count()
            events.delete()

        log_assessment_audit(
            action=AssessmentAuditLog.Action.INTEGRITY_EVENTS_BULK_DELETED,
            entity_type="INTEGRITY_EVENT",
            entity_id="BULK",
            user=request.user,
            details={"deleted_count": count},
        )

        return Response({
            "message": f"Successfully deleted {count} integrity event(s).",
            "deleted_count": count,
        }, status=status.HTTP_200_OK)


class AdminGlobalAuditLogsView(APIView):
    permission_classes = [IsCSLAdminUser]

    def get(self, request):
        logs = AssessmentAuditLog.objects.all().order_by("-timestamp")[:100]
        return Response(AdminAssessmentAuditLogSerializer(logs, many=True).data)


class AdminUserManagementView(APIView):
    """
    Superuser administration endpoint.
    Only superusers can view and create new administrator accounts.
    """
    permission_classes = [IsCSLAdminUser]

    def get(self, request):
        from apps.users.models import User
        users = User.objects.filter(is_staff=True).order_by("-date_joined")
        data = [
            {
                "id": u.id,
                "email": u.email,
                "username": u.username,
                "name": u.first_name or u.username,
                "role": u.role,
                "status": u.status,
                "is_staff": u.is_staff,
                "is_superuser": u.is_superuser,
                "is_active": u.is_active,
                "date_joined": u.date_joined,
            }
            for u in users
        ]
        return Response(data)

    def post(self, request):
        from apps.users.models import User
        if not request.user.is_superuser:
            return Response(
                {"detail": "Only active superusers can create new administrative accounts."},
                status=status.HTTP_403_FORBIDDEN,
            )

        email = request.data.get("email", "").strip().lower()
        password = request.data.get("password", "").strip()
        name = request.data.get("name", "").strip()
        is_superuser = bool(request.data.get("is_superuser", True))

        if not email or "@" not in email:
            return Response({"detail": "A valid email address is required."}, status=status.HTTP_400_BAD_REQUEST)
        if not password or len(password) < 8:
            return Response({"detail": "Password must be at least 8 characters."}, status=status.HTTP_400_BAD_REQUEST)

        username = email.split("@")[0][:30]

        if User.objects.filter(email=email).exists():
            return Response({"detail": f"User with email '{email}' already exists."}, status=status.HTTP_400_BAD_REQUEST)

        # Ensure unique username
        base_username = username
        counter = 1
        while User.objects.filter(username=username).exists():
            username = f"{base_username}{counter}"
            counter += 1

        user = User.objects.create_user(
            email=email,
            username=username,
            password=password,
            first_name=name or username,
            role=User.Role.ADMIN,
            status=User.AccountStatus.ACTIVE,
            is_staff=True,
            is_superuser=is_superuser,
            is_active=True,
        )

        log_assessment_audit(
            action=AssessmentAuditLog.Action.ASSESSMENT_CREATED,
            entity_type="ADMIN_USER",
            entity_id=str(user.id),
            user=request.user,
            details={"email": user.email, "is_superuser": user.is_superuser},
        )

        return Response(
            {
                "id": user.id,
                "email": user.email,
                "username": user.username,
                "name": user.first_name,
                "role": user.role,
                "is_superuser": user.is_superuser,
                "message": f"Administrator account '{user.email}' created successfully.",
            },
            status=status.HTTP_201_CREATED,
        )


class AdminUserDetailView(APIView):
    """
    Administrator account actions: toggle active status and safe deletion.
    Enforces strict security rules:
    - Only superusers can delete or toggle admin users.
    - An admin cannot delete their own account.
    - The last remaining active superuser cannot be deleted or deactivated.
    """
    permission_classes = [IsCSLAdminUser]

    def post(self, request, user_id):
        """Toggle user account active status."""
        from apps.users.models import User
        if not request.user.is_superuser:
            return Response(
                {"detail": "Only active superusers can manage administrative account statuses."},
                status=status.HTTP_403_FORBIDDEN,
            )

        target_user = get_object_or_404(User, id=user_id)
        if target_user.id == request.user.id:
            return Response(
                {"detail": "You cannot change the active status of your own account."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        if target_user.is_superuser and target_user.is_active:
            active_superusers = User.objects.filter(is_superuser=True, is_active=True).exclude(id=target_user.id).count()
            if active_superusers == 0:
                return Response(
                    {"detail": "Cannot deactivate the last remaining active superuser."},
                    status=status.HTTP_400_BAD_REQUEST,
                )

        target_user.is_active = not target_user.is_active
        target_user.save(update_fields=["is_active"])

        log_assessment_audit(
            action=AssessmentAuditLog.Action.USER_STATUS_TOGGLED,
            entity_type="ADMIN_USER",
            entity_id=str(target_user.id),
            user=request.user,
            details={"is_active": target_user.is_active, "email": target_user.email},
        )

        return Response({
            "id": target_user.id,
            "is_active": target_user.is_active,
            "message": f"User '{target_user.email}' is now {'active' if target_user.is_active else 'inactive'}.",
        }, status=status.HTTP_200_OK)

    def delete(self, request, user_id):
        """Permanently delete an administrative account."""
        from apps.users.models import User
        if not request.user.is_superuser:
            return Response(
                {"detail": "Only active superusers can delete administrative accounts."},
                status=status.HTTP_403_FORBIDDEN,
            )

        target_user = get_object_or_404(User, id=user_id)
        if target_user.id == request.user.id:
            return Response(
                {"detail": "Security violation: You cannot delete your own administrative account."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        if target_user.is_superuser:
            remaining_superusers = User.objects.filter(is_superuser=True).exclude(id=target_user.id).count()
            if remaining_superusers == 0:
                return Response(
                    {"detail": "Security violation: Cannot delete the last remaining superuser account."},
                    status=status.HTTP_400_BAD_REQUEST,
                )

        email = target_user.email
        target_user.delete()

        log_assessment_audit(
            action=AssessmentAuditLog.Action.USER_DELETED,
            entity_type="ADMIN_USER",
            entity_id=str(user_id),
            user=request.user,
            details={"email": email},
        )

        return Response({
            "message": f"Administrator account '{email}' was deleted successfully.",
            "id": user_id,
        }, status=status.HTTP_200_OK)


class AdminAssessmentUploadPdfView(APIView):
    """
    Dedicated admin endpoint to upload or replace the PDF question paper for an assessment.
    """
    permission_classes = [IsCSLAdminUser]
    parser_classes = [MultiPartParser, FormParser]

    def post(self, request, pk):
        import uuid
        from django.core.files.base import ContentFile
        from .pdf_utils import validate_pdf_file
        from .services import log_assessment_audit

        assessment = get_object_or_404(Assessment, pk=pk)

        pdf_file = request.FILES.get("pdf_file") or request.FILES.get("file")
        if not pdf_file:
            return Response(
                {"detail": "No file uploaded. Please supply a 'pdf_file' in form-data."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        is_valid, err_msg, meta = validate_pdf_file(pdf_file)
        if not is_valid:
            return Response({"detail": err_msg}, status=status.HTTP_400_BAD_REQUEST)

        from .storage_service import AssessmentPdfStorageService

        storage_res = AssessmentPdfStorageService.save_pdf(
            assessment_id=assessment.id,
            raw_bytes=meta["raw_bytes"],
            original_filename=meta["original_filename"],
        )
        new_s3_key = storage_res.get("s3_key")
        new_s3_bucket = storage_res.get("s3_bucket")

        pdf_doc = getattr(assessment, "pdf_document", None)
        old_s3_key = pdf_doc.s3_key if pdf_doc else None
        old_s3_bucket = pdf_doc.s3_bucket if pdf_doc else None
        created = False

        try:
            with transaction.atomic():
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
                        uploaded_by=request.user if getattr(request.user, "is_authenticated", False) else None,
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
                    pdf_doc.uploaded_by = request.user if getattr(request.user, "is_authenticated", False) else None
                    pdf_doc.save()

                if not new_s3_key:
                    safe_fname = f"assessment_{assessment.id}_{uuid.uuid4().hex[:8]}.pdf"
                    pdf_doc.file.save(safe_fname, ContentFile(meta["raw_bytes"]), save=True)

                if old_s3_key and old_s3_key != new_s3_key:
                    transaction.on_commit(lambda: AssessmentPdfStorageService.delete_pdf_object(old_s3_key, old_s3_bucket))

                # Ensure assessment is flagged as PDF_CODING
                if assessment.delivery_mode != Assessment.DeliveryMode.PDF_CODING:
                    assessment.delivery_mode = Assessment.DeliveryMode.PDF_CODING
                    assessment.save(update_fields=["delivery_mode", "updated_at"])

                log_assessment_audit(
                    action=AssessmentAuditLog.Action.PDF_REPLACED if not created else AssessmentAuditLog.Action.PDF_UPLOADED,
                    entity_type="ASSESSMENT",
                    entity_id=str(assessment.id),
                    user=request.user,
                    details={
                        "filename": meta["original_filename"],
                        "file_size": meta["file_size"],
                        "sha256": meta["sha256"],
                        "storage_type": storage_res.get("storage_type"),
                    },
                )
        except Exception:
            if new_s3_key:
                AssessmentPdfStorageService.delete_pdf_object(new_s3_key, new_s3_bucket)
            raise

        return Response({
            "message": "PDF question paper attached successfully.",
            "delivery_mode": assessment.delivery_mode,
            "filename": pdf_doc.original_filename,
            "file_size": pdf_doc.file_size,
            "uploaded_at": pdf_doc.uploaded_at.isoformat(),
        }, status=status.HTTP_200_OK)


class AdminAssessmentPdfDownloadView(APIView):
    """
    Authenticated admin preview/download of the assessment question paper PDF.
    """
    permission_classes = [IsCSLAdminUser]

    def get(self, request, pk):
        assessment = get_object_or_404(Assessment, pk=pk)
        if not hasattr(assessment, "pdf_document") or not assessment.pdf_document:
            return Response(
                {"detail": f"Assessment '{assessment.code}' has no attached PDF question paper."},
                status=status.HTTP_404_NOT_FOUND,
            )

        pdf_doc = assessment.pdf_document
        pdf_bytes = pdf_doc.get_file_bytes()
        if not pdf_bytes:
            return Response(
                {"detail": "The question paper PDF content could not be read from storage."},
                status=status.HTTP_500_INTERNAL_SERVER_ERROR,
            )

        resp = HttpResponse(pdf_bytes, content_type="application/pdf")
        resp["Content-Disposition"] = f'inline; filename="{pdf_doc.original_filename}"'
        resp["Content-Length"] = len(pdf_bytes)
        resp["X-Content-Type-Options"] = "nosniff"
        resp["Cache-Control"] = "private, no-cache, no-store, must-revalidate"
        return resp



class AdminCollegeImportDirectoryView(APIView):
    """
    Imports a verified Tamil Nadu institution dataset from CSV or JSON.
    Expected CSV columns: name, code, district, city, institution_type, affiliation, website, location, address.
    Deduplicates against normalized_name and code without fabricating duplicates.
    """
    permission_classes = [IsCSLAdminUser]

    def post(self, request):
        file_obj = request.FILES.get("file")
        csv_text = request.data.get("csv_content", "")

        if file_obj:
            try:
                decoded = file_obj.read().decode("utf-8-sig")
                io_string = io.StringIO(decoded)
            except Exception as e:
                return Response({"detail": f"Failed to read file: {str(e)}"}, status=status.HTTP_400_BAD_REQUEST)
        elif csv_text:
            io_string = io.StringIO(csv_text)
        else:
            return Response({"detail": "Please supply a CSV file or csv_content string."}, status=status.HTTP_400_BAD_REQUEST)

        reader = csv.DictReader(io_string)
        if not reader.fieldnames:
            return Response({"detail": "CSV file is empty or missing headers."}, status=status.HTTP_400_BAD_REQUEST)

        created_count = 0
        updated_count = 0
        skipped_count = 0
        errors = []

        from .models import normalize_college_name

        with transaction.atomic():
            for row_idx, row in enumerate(reader, start=2):
                name = (row.get("name") or "").strip()
                if not name:
                    errors.append(f"Row {row_idx}: Name is required.")
                    continue

                code = (row.get("code") or "").strip().upper()
                district = (row.get("district") or "").strip()
                city = (row.get("city") or "").strip()
                inst_type = (row.get("institution_type") or "ENGINEERING").strip().upper()
                affiliation = (row.get("affiliation") or "").strip()
                website = (row.get("website") or "").strip()
                location = (row.get("location") or city or district or "").strip()
                address = (row.get("address") or "").strip()

                norm = normalize_college_name(name)

                # Find match by code or normalized name
                college = None
                if code:
                    college = College.objects.filter(code__iexact=code).first()
                if not college:
                    college = College.objects.filter(normalized_name=norm).first()

                if college:
                    # Update verified details if blank or provisional
                    college.district = district or college.district
                    college.city = city or college.city
                    college.institution_type = inst_type or college.institution_type
                    college.affiliation = affiliation or college.affiliation
                    college.website = website or college.website
                    college.location = location or college.location
                    college.address = address or college.address
                    college.is_verified = True
                    college.save()
                    updated_count += 1
                else:
                    if not code:
                        import re as _re
                        clean_c = _re.sub(r"[^A-Z0-9]", "", name.upper())[:10]
                        if clean_c and not College.objects.filter(code=clean_c).exists():
                            code = clean_c
                        else:
                            import uuid as _uuid
                            code = f"COL-{_uuid.uuid4().hex[:6].upper()}"

                    College.objects.create(
                        name=name,
                        code=code,
                        normalized_name=norm,
                        district=district,
                        city=city,
                        institution_type=inst_type,
                        affiliation=affiliation,
                        website=website,
                        location=location,
                        address=address,
                        is_verified=True,
                        is_active=True,
                    )
                    created_count += 1

            log_assessment_audit(
                action=AssessmentAuditLog.Action.COLLEGE_CREATED,
                entity_type="COLLEGE_DIRECTORY",
                entity_id="TN_DATASET",
                user=request.user,
                details={
                    "created_count": created_count,
                    "updated_count": updated_count,
                    "errors_count": len(errors),
                },
            )

        return Response({
            "message": "Tamil Nadu College Directory import completed.",
            "created_count": created_count,
            "updated_count": updated_count,
            "skipped_count": skipped_count,
            "error_count": len(errors),
            "errors": errors[:30],
        })


class AdminCollegeMergeView(APIView):
    """
    Merges a source provisional/duplicate college into a target authoritative college.
    Reassigns all candidates, updates assessment assignments, records alias, and deletes source.
    """
    permission_classes = [IsCSLAdminUser]

    def post(self, request, pk):
        target_college_id = request.data.get("target_college_id")
        if not target_college_id:
            return Response({"target_college_id": ["Target college ID is required."]}, status=status.HTTP_400_BAD_REQUEST)
        if str(pk) == str(target_college_id):
            return Response({"detail": "Cannot merge a college into itself."}, status=status.HTTP_400_BAD_REQUEST)

        source_college = get_object_or_404(College, pk=pk)
        target_college = get_object_or_404(College, pk=target_college_id)

        with transaction.atomic():
            cand_count = Candidate.objects.filter(college_ref=source_college).update(
                college_ref=target_college,
                college=target_college.name,
            )

            for assessment in source_college.assigned_assessments.all():
                assessment.eligible_colleges.add(target_college)
                assessment.eligible_colleges.remove(source_college)

            existing_aliases = target_college.aliases or []
            if source_college.name not in existing_aliases:
                existing_aliases.append(source_college.name)
            if source_college.code not in existing_aliases:
                existing_aliases.append(source_college.code)
            target_college.aliases = existing_aliases
            target_college.save(update_fields=["aliases", "updated_at"])

            log_assessment_audit(
                action=AssessmentAuditLog.Action.COLLEGE_MERGED,
                entity_type="COLLEGE",
                entity_id=str(target_college.id),
                user=request.user,
                details={
                    "source_college_id": source_college.id,
                    "source_college_name": source_college.name,
                    "source_college_code": source_college.code,
                    "reassigned_candidates_count": cand_count,
                },
            )

            source_college.delete()

        return Response({
            "message": f"Successfully merged '{source_college.name}' into '{target_college.name}'.",
            "reassigned_candidates_count": cand_count,
            "target_college": AdminCollegeListSerializer(target_college).data,
        })



class AdminAttemptGrantRecoveryView(APIView):
    """
    Admin operation: grants exactly one additional self-service recovery for an eligible unsubmitted attempt.
    Requires mandatory administrative reason.
    Submitted/completed attempts cannot be granted recovery.
    Creates an immutable audit log.
    """
    permission_classes = [IsCSLAdminUser]

    def post(self, request, pk):
        reason = (request.data.get("reason") or "").strip()
        if not reason:
            return Response(
                {"reason": ["Mandatory administrative reason is required to grant additional attempt recovery."]},
                status=status.HTTP_400_BAD_REQUEST,
            )

        with transaction.atomic():
            attempt = get_object_or_404(
                AssessmentAttempt.objects.select_for_update(of=("self",)).select_related("candidate", "assessment"),
                pk=pk,
            )

            # Check if attempt is submitted or terminal
            if attempt.state in AssessmentAttempt.TERMINAL_STATES and attempt.state != AssessmentAttempt.State.TIMED_OUT:
                return Response(
                    {"detail": f"Attempt is in state '{attempt.state}'. Submitted or finalized attempts cannot be granted recovery."},
                    status=status.HTTP_400_BAD_REQUEST,
                )

            attempt.admin_recovery_granted += 1
            # If attempt was timed out due to disconnection, revive to IN_PROGRESS
            if attempt.state == AssessmentAttempt.State.TIMED_OUT:
                attempt.state = AssessmentAttempt.State.IN_PROGRESS

            meta = attempt.recovery_metadata or {}
            now = timezone.now()
            meta[f"admin_grant_{attempt.admin_recovery_granted}"] = {
                "timestamp": now.isoformat(),
                "granted_by": request.user.username,
                "reason": reason,
            }
            attempt.recovery_metadata = meta
            attempt.save(update_fields=["admin_recovery_granted", "state", "recovery_metadata", "updated_at"])

            if attempt.assessment:
                AdminAccessGrant.objects.create(
                    candidate=attempt.candidate,
                    assessment=attempt.assessment,
                    grant_type=AdminAccessGrant.GrantType.EXTRA_RECOVERY,
                    reason=reason,
                    authorized_by=request.user,
                    is_used=False,
                )

            log_assessment_audit(
                action=AssessmentAuditLog.Action.ADMIN_RECOVERY_GRANTED,
                entity_type="ATTEMPT",
                entity_id=str(attempt.id),
                user=request.user,
                details={
                    "candidate_id": str(attempt.candidate_id),
                    "candidate_name": attempt.candidate.full_name,
                    "admin_recovery_granted": attempt.admin_recovery_granted,
                    "reason": reason,
                },
            )

        return Response({
            "message": f"Successfully granted 1 additional recovery to candidate '{attempt.candidate.full_name}'.",
            "attempt_id": str(attempt.id),
            "admin_recovery_granted": attempt.admin_recovery_granted,
            "total_allowed_recoveries": 1 + attempt.admin_recovery_granted,
            "state": attempt.state,
        })


class AdminCandidateReassignAttemptView(APIView):
    """
    Admin operation: authorizes a genuinely NEW attempt for a candidate on an assessment.
    Requires mandatory administrative reason.
    Previous attempts and historical answers remain immutable and untouched.
    Flags previous attempt as is_reassigned=True.
    Creates an immutable audit log.
    """
    permission_classes = [IsCSLAdminUser]

    def post(self, request, pk):
        reason = (request.data.get("reason") or "").strip()
        assessment_id = request.data.get("assessment_id")

        if not reason:
            return Response(
                {"reason": ["Mandatory administrative reason is required to reassign/authorize a new attempt."]},
                status=status.HTTP_400_BAD_REQUEST,
            )

        candidate = get_object_or_404(Candidate, pk=pk)

        with transaction.atomic():
            if assessment_id:
                assessment = get_object_or_404(Assessment, pk=assessment_id)
            else:
                # Find candidate's latest attempt assessment or default assessment
                latest_attempt = candidate.attempts.order_by("-created_at").first()
                if latest_attempt and latest_attempt.assessment:
                    assessment = latest_attempt.assessment
                else:
                    assessment = Assessment.objects.filter(status=Assessment.Status.OPEN).first()

            if not assessment:
                return Response({"detail": "Target assessment not specified or no open assessments available."}, status=status.HTTP_400_BAD_REQUEST)

            # Ensure candidate is enrolled in assessment's direct eligibility
            assessment.eligible_candidates.add(candidate)

            # Mark previous attempts for this assessment as reassigned
            candidate.attempts.filter(
                assessment=assessment,
            ).update(is_reassigned=True)

            AdminAccessGrant.objects.create(
                candidate=candidate,
                assessment=assessment,
                grant_type=AdminAccessGrant.GrantType.REASSIGN_NEW_ATTEMPT,
                reason=reason,
                authorized_by=request.user,
                is_used=True,
                used_at=timezone.now(),
            )

            log_assessment_audit(
                action=AssessmentAuditLog.Action.CANDIDATE_REASSIGNED_NEW_ATTEMPT,
                entity_type="CANDIDATE",
                entity_id=str(candidate.id),
                user=request.user,
                details={
                    "candidate_name": candidate.full_name,
                    "assessment_id": str(assessment.id),
                    "assessment_title": assessment.title,
                    "reason": reason,
                },
            )

        return Response({
            "message": f"Successfully authorized new attempt for candidate '{candidate.full_name}' on assessment '{assessment.title}'.",
            "candidate_id": str(candidate.id),
            "assessment_id": str(assessment.id),
            "assessment_title": assessment.title,
        })


class AdminAttemptRevokeView(APIView):
    """
    Revokes a candidate assessment attempt (e.g. serious integrity breach or cancellation).
    Transitions attempt state to REVOKED, stores flag_reason, and writes audit log.
    """
    permission_classes = [IsCSLAdminUser]

    def post(self, request, pk):
        reason = request.data.get("reason", "").strip() or "Revoked by Administrator."
        with transaction.atomic():
            attempt = get_object_or_404(
                AssessmentAttempt.objects.select_for_update(of=("self",)).select_related("candidate", "assessment"),
                pk=pk,
            )
            try:
                attempt.transition_to(AssessmentAttempt.State.REVOKED, save=True, reason=reason)
            except ValidationError as e:
                return Response({"detail": str(e)}, status=status.HTTP_400_BAD_REQUEST)

            IntegrityEvent.objects.create(
                attempt=attempt,
                event_type=IntegrityEvent.EventType.SUBMITTED,
                metadata={"action": "REVOKED", "reason": reason, "revoked_by": request.user.username},
            )

            log_assessment_audit(
                action=AssessmentAuditLog.Action.ATTEMPT_REVOKED,
                entity_type="ATTEMPT",
                entity_id=str(attempt.id),
                user=request.user,
                details={
                    "candidate_id": str(attempt.candidate_id),
                    "candidate_name": attempt.candidate.full_name,
                    "reason": reason,
                },
            )

        return Response({
            "message": f"Attempt {attempt.id} has been revoked.",
            "state": attempt.state,
            "flag_reason": attempt.flag_reason,
        })


class AdminClearCacheView(APIView):
    """
    Workstream 10: Operational cache invalidation endpoint.
    Clears application cache keys (college directory, sections, assessment configs).
    Records an administrative audit log.
    """
    permission_classes = [IsCSLAdminUser]

    def post(self, request):
        from django.core.cache import cache
        try:
            cache.clear()
            log_assessment_audit(
                action=AssessmentAuditLog.Action.ASSESSMENT_UPDATED,
                entity_type="SYSTEM",
                entity_id="CACHE",
                user=request.user,
                details={"action": "CACHE_CLEARED", "cleared_by": request.user.username},
            )
            from django.utils import timezone as _tz
            return Response({"message": "Application cache successfully cleared.", "status": "ok", "timestamp": _tz.now().isoformat()})
        except Exception as e:
            return Response({"detail": f"Failed to clear cache: {str(e)}"}, status=status.HTTP_500_INTERNAL_SERVER_ERROR)


class AdminQuestionPoolListCreateView(APIView):
    """
    Workstream 1 & 7 + Workstream A: Independent Question Pool Management.
    List all question pools with question counts, pool type, and linked assessments,
    or create a new typed reusable question pool (MCQ or CODING).
    """
    permission_classes = [IsCSLAdminUser]

    def get(self, request):
        qs = QuestionPool.objects.all().prefetch_related(
            "items__question__section",
            "items__question__programming_details",
            "assessment_sources",
        )
        q = (request.query_params.get("q") or "").strip()
        if q:
            qs = qs.filter(Q(name__icontains=q) | Q(code__icontains=q) | Q(category__icontains=q))
        category = request.query_params.get("category")
        if category:
            qs = qs.filter(category__iexact=category)
        qtype = (request.query_params.get("question_type") or "").strip().upper()
        if qtype in POOL_QUESTION_TYPES:
            qs = qs.filter(question_type=qtype)
        elif qtype == "UNCLASSIFIED":
            qs = qs.filter(question_type__isnull=True)
        is_active = request.query_params.get("is_active")
        if is_active is not None and is_active != "":
            qs = qs.filter(is_active=(is_active.lower() in ["true", "1"]))

        serializer = AdminQuestionPoolSerializer(qs, many=True)
        return Response(serializer.data)

    def post(self, request):
        name = (request.data.get("name") or "").strip()
        code = (request.data.get("code") or "").strip().upper()
        description = (request.data.get("description") or "").strip()
        category = (request.data.get("category") or "").strip()
        question_type = (request.data.get("question_type") or "").strip().upper()

        if not name:
            return Response({"name": ["Pool name is required."]}, status=status.HTTP_400_BAD_REQUEST)
        if question_type not in POOL_QUESTION_TYPES:
            return Response(
                {"question_type": ["Pool type is required and must be either 'MCQ' or 'CODING'."]},
                status=status.HTTP_400_BAD_REQUEST,
            )
        if not code:
            import re
            code = re.sub(r"[^A-Z0-9_]", "_", name.upper()).strip("_")[:50]

        if QuestionPool.objects.filter(code=code).exists():
            return Response({"code": [f"Question pool with code '{code}' already exists."]}, status=status.HTTP_400_BAD_REQUEST)
        if QuestionPool.objects.filter(name__iexact=name).exists():
            return Response({"name": [f"Question pool with name '{name}' already exists."]}, status=status.HTTP_400_BAD_REQUEST)

        pool = QuestionPool.objects.create(
            name=name,
            code=code,
            question_type=question_type,
            description=description,
            category=category,
            is_active=request.data.get("is_active", True),
        )

        log_assessment_audit(
            action=AssessmentAuditLog.Action.QUESTION_POOL_CREATED,
            entity_type="QUESTION_POOL",
            entity_id=str(pool.id),
            user=request.user,
            details={"name": pool.name, "code": pool.code, "question_type": pool.question_type, "category": pool.category},
        )

        return Response(AdminQuestionPoolSerializer(pool).data, status=status.HTTP_201_CREATED)


class AdminQuestionPoolDetailView(APIView):
    """
    Retrieve, update or delete an independent question pool.
    """
    permission_classes = [IsCSLAdminUser]

    def get(self, request, pk):
        pool = get_object_or_404(
            QuestionPool.objects.prefetch_related(
                "items__question__section",
                "items__question__programming_details",
                "assessment_sources",
            ),
            pk=pk,
        )
        return Response(AdminQuestionPoolDetailSerializer(pool).data)

    def put(self, request, pk):
        pool = get_object_or_404(
            QuestionPool.objects.prefetch_related("items__question__programming_details"),
            pk=pk,
        )
        name = (request.data.get("name") or "").strip()
        code = (request.data.get("code") or "").strip().upper()

        if name and name != pool.name:
            if QuestionPool.objects.filter(name__iexact=name).exclude(pk=pk).exists():
                return Response({"name": ["Another pool with this name already exists."]}, status=status.HTTP_400_BAD_REQUEST)
            pool.name = name

        if code and code != pool.code:
            if QuestionPool.objects.filter(code=code).exclude(pk=pk).exists():
                return Response({"code": ["Another pool with this code already exists."]}, status=status.HTTP_400_BAD_REQUEST)
            pool.code = code

        if "question_type" in request.data:
            req_qtype = str(request.data.get("question_type") or "").strip().upper()
            if req_qtype not in POOL_QUESTION_TYPES:
                return Response(
                    {"question_type": ["Pool question_type must be 'MCQ' or 'CODING'."]},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            breakdown = get_pool_type_breakdown(pool)
            if breakdown["is_mixed"]:
                return Response(
                    {
                        "question_type": [
                            f"This pool currently contains both MCQ ({breakdown['mcq_count']}) and Coding ({breakdown['coding_count']}) questions. "
                            "Reconcile conflicting questions first before assigning its type."
                        ],
                        "breakdown": breakdown,
                    },
                    status=status.HTTP_400_BAD_REQUEST,
                )
            if pool.question_type in POOL_QUESTION_TYPES and req_qtype != pool.question_type and breakdown["total"] > 0:
                return Response(
                    {
                        "question_type": [
                            f"Cannot change pool type from {pool.question_type} to {req_qtype} while it contains {breakdown['total']} question(s). "
                            "Remove all questions first or create a new pool."
                        ]
                    },
                    status=status.HTTP_400_BAD_REQUEST,
                )
            if req_qtype == "MCQ" and breakdown["coding_count"] > 0:
                return Response(
                    {"question_type": [f"Cannot classify pool as MCQ while it contains {breakdown['coding_count']} Coding question(s)."]},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            if req_qtype == "CODING" and breakdown["mcq_count"] > 0:
                return Response(
                    {"question_type": [f"Cannot classify pool as CODING while it contains {breakdown['mcq_count']} MCQ question(s)."]},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            pool.question_type = req_qtype

        if "description" in request.data:
            pool.description = str(request.data["description"]).strip()
        if "category" in request.data:
            pool.category = str(request.data["category"]).strip()
        if "is_active" in request.data:
            pool.is_active = bool(request.data["is_active"])

        pool.save()

        log_assessment_audit(
            action=AssessmentAuditLog.Action.QUESTION_POOL_UPDATED,
            entity_type="QUESTION_POOL",
            entity_id=str(pool.id),
            user=request.user,
            details={"name": pool.name, "code": pool.code, "question_type": pool.question_type},
        )
        return Response(AdminQuestionPoolSerializer(pool).data)

    def patch(self, request, pk):
        return self.put(request, pk)

    def delete(self, request, pk):
        pool = get_object_or_404(QuestionPool, pk=pk)
        # Check if actively used in open assessments
        if pool.assessment_sources.filter(assessment__status=Assessment.Status.OPEN).exists():
            return Response(
                {"detail": "Cannot delete question pool linked to currently open assessments. Unlink or close assessments first."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        pool_id_str = str(pool.id)
        pool_name = pool.name
        pool.delete()

        log_assessment_audit(
            action=AssessmentAuditLog.Action.QUESTION_POOL_DELETED,
            entity_type="QUESTION_POOL",
            entity_id=pool_id_str,
            user=request.user,
            details={"name": pool_name},
        )
        return Response({"message": f"Question pool '{pool_name}' successfully deleted.", "deleted": True})


class AdminQuestionPoolReconcileView(APIView):
    """
    Reconcile a mixed or legacy unclassified QuestionPool by setting an authoritative
    target_type ('MCQ' or 'CODING') and detaching incompatible QuestionPoolItem links
    without deleting any underlying QuestionBank or ProgrammingQuestion records.
    """
    permission_classes = [IsCSLAdminUser]

    def post(self, request, pk):
        pool = get_object_or_404(QuestionPool, pk=pk)
        target_type = str(request.data.get("target_type") or "").strip().upper()
        detach_incompatible = bool(request.data.get("detach_incompatible", True))

        if target_type not in POOL_QUESTION_TYPES:
            return Response(
                {"target_type": ["target_type must be 'MCQ' or 'CODING'."]},
                status=status.HTTP_400_BAD_REQUEST,
            )

        breakdown = get_pool_type_breakdown(pool)
        incompatible_ids = breakdown["coding_ids"] if target_type == "MCQ" else breakdown["mcq_ids"]

        if incompatible_ids and not detach_incompatible:
            return Response(
                {
                    "detail": (
                        f"Pool '{pool.name}' has {len(incompatible_ids)} incompatible question(s) for target type {target_type}. "
                        "Pass detach_incompatible=true to remove only pool membership links."
                    ),
                    "incompatible_question_ids": incompatible_ids,
                },
                status=status.HTTP_400_BAD_REQUEST,
            )

        with transaction.atomic():
            detached_count = 0
            if incompatible_ids:
                detached_count, _ = pool.items.filter(question_id__in=incompatible_ids).delete()
            pool.question_type = target_type
            pool.save(update_fields=["question_type", "updated_at"])

            log_assessment_audit(
                action=AssessmentAuditLog.Action.QUESTION_POOL_UPDATED,
                entity_type="QUESTION_POOL",
                entity_id=str(pool.id),
                user=request.user,
                details={
                    "action": "RECONCILE_POOL_TYPE",
                    "target_type": target_type,
                    "detached_count": detached_count,
                    "detached_question_ids": incompatible_ids,
                },
            )

        pool.refresh_from_db()
        return Response({
            "success": True,
            "detached_count": detached_count,
            "pool": AdminQuestionPoolDetailSerializer(pool).data,
        })


class AdminQuestionPoolItemsView(APIView):
    """
    Manage questions inside a QuestionPool: add, remove, or replace question items.
    Enforces strict pool.question_type compatibility on add and replace operations.
    """
    permission_classes = [IsCSLAdminUser]

    def post(self, request, pk):
        pool = get_object_or_404(QuestionPool, pk=pk)
        question_ids = request.data.get("question_ids") or []
        action = request.data.get("action", "add")  # "add", "replace", "remove"

        if isinstance(question_ids, str):
            question_ids = [int(x.strip()) for x in question_ids.split(",") if x.strip().isdigit()]
        elif hasattr(request.data, "getlist") and not isinstance(question_ids, list):
            question_ids = request.data.getlist("question_ids")

        if not isinstance(question_ids, list):
            return Response({"question_ids": ["Must be a list of question IDs."]}, status=status.HTTP_400_BAD_REQUEST)

        with transaction.atomic():
            if action == "replace":
                if pool.question_type not in POOL_QUESTION_TYPES:
                    return Response(
                        {"pool_id": [f"Question pool '{pool.name}' must be classified as MCQ or CODING before replacing items."]},
                        status=status.HTTP_400_BAD_REQUEST,
                    )
                valid_questions = list(
                    QuestionBank.objects.select_related("programming_details").filter(id__in=question_ids, is_active=True)
                )
                ensure_pool_accepts_questions(pool, valid_questions)
                pool.items.all().delete()
                items = [QuestionPoolItem(pool=pool, question=q, order=idx + 1) for idx, q in enumerate(valid_questions)]
                QuestionPoolItem.objects.bulk_create(items)
            elif action == "remove":
                pool.items.filter(question_id__in=question_ids).delete()
            else:  # add
                if pool.question_type not in POOL_QUESTION_TYPES:
                    return Response(
                        {"pool_id": [f"Question pool '{pool.name}' must be classified as MCQ or CODING before adding questions."]},
                        status=status.HTTP_400_BAD_REQUEST,
                    )
                existing_q_ids = set(pool.items.values_list("question_id", flat=True))
                new_q_ids = [qid for qid in question_ids if qid not in existing_q_ids]
                valid_questions = list(
                    QuestionBank.objects.select_related("programming_details").filter(id__in=new_q_ids, is_active=True)
                )
                ensure_pool_accepts_questions(pool, valid_questions)
                start_order = pool.items.count() + 1
                items = [QuestionPoolItem(pool=pool, question=q, order=start_order + idx) for idx, q in enumerate(valid_questions)]
                QuestionPoolItem.objects.bulk_create(items)

            log_assessment_audit(
                action=AssessmentAuditLog.Action.POOL_ITEMS_UPDATED if hasattr(AssessmentAuditLog.Action, "POOL_ITEMS_UPDATED") else AssessmentAuditLog.Action.QUESTION_POOL_UPDATED,
                entity_type="QUESTION_POOL",
                entity_id=str(pool.id),
                user=request.user,
                details={"action": action, "question_count": pool.items.count()},
            )

        pool.refresh_from_db()
        return Response(AdminQuestionPoolDetailSerializer(pool).data)

    def delete(self, request, pk):
        pool = get_object_or_404(QuestionPool, pk=pk)
        question_id = request.data.get("question_id") or request.query_params.get("question_id")
        question_ids = request.data.get("question_ids") or request.query_params.get("question_ids")
        to_remove = []
        if question_id:
            try:
                to_remove.append(int(question_id))
            except (ValueError, TypeError):
                pass
        if question_ids:
            if isinstance(question_ids, str):
                to_remove.extend([int(x.strip()) for x in question_ids.split(",") if x.strip().isdigit()])
            elif isinstance(question_ids, list):
                to_remove.extend([int(x) for x in question_ids if str(x).isdigit()])

        if not to_remove:
            return Response({"detail": "question_id or question_ids required."}, status=status.HTTP_400_BAD_REQUEST)

        with transaction.atomic():
            pool.items.filter(question_id__in=to_remove).delete()
            log_assessment_audit(
                action=AssessmentAuditLog.Action.QUESTION_POOL_UPDATED,
                entity_type="QUESTION_POOL",
                entity_id=str(pool.id),
                user=request.user,
                details={"action": "remove", "removed_question_ids": to_remove, "remaining": pool.items.count()},
            )

        pool.refresh_from_db()
        return Response(AdminQuestionPoolDetailSerializer(pool).data)


class AdminQuestionPoolQuestionsView(APIView):
    """
    Direct question authoring and pool detachment inside a QuestionPool.
    Enforces pool.question_type compatibility on every direct question creation request.
    Removing a question only deletes the QuestionPoolItem association, preserving QuestionBank.
    """
    permission_classes = [IsCSLAdminUser]

    def post(self, request, pk):
        pool = get_object_or_404(QuestionPool, pk=pk)
        data = request.data

        resolved_type = get_payload_canonical_type(data)
        ensure_pool_accepts_type(pool, resolved_type, context="direct question creation")

        is_coding = resolved_type == "CODING"
        is_global = _parse_bool_flag(data.get("add_to_global_bank", data.get("is_global")), default=True)

        with transaction.atomic():
            if is_coding:
                prompt = (data.get("prompt") or data.get("title") or "").strip()
                if not prompt:
                    return Response({"prompt": ["Question prompt / problem title is required."]}, status=status.HTTP_400_BAD_REQUEST)

                coding_data = data.get("coding_details") or data
                test_cases_payload = coding_data.get("test_cases")
                if not isinstance(test_cases_payload, list) or len(test_cases_payload) == 0:
                    return Response(
                        {"test_cases": ["At least one evaluation test case is required for a coding question."]},
                        status=status.HTTP_400_BAD_REQUEST,
                    )

                difficulty = (data.get("difficulty") or "MEDIUM").upper()
                if difficulty not in ["EASY", "MEDIUM", "HARD"]:
                    difficulty = "MEDIUM"
                marks = int(data.get("marks") or 10)
                sec_type = (data.get("section_type") or "CODING").strip()
                category = (data.get("category") or "").strip()
                sec_obj = (
                    AssessmentSection.objects.filter(code__iexact=sec_type).first()
                    or AssessmentSection.objects.filter(name__iexact=sec_type).first()
                    or AssessmentSection.objects.filter(code__iexact="CODING").first()
                )

                question = QuestionBank.objects.create(
                    prompt=prompt,
                    difficulty=difficulty,
                    marks=marks,
                    section=sec_obj,
                    section_type=sec_obj.code if sec_obj else sec_type,
                    category=category,
                    assessment_type="CODING",
                    option_a="N/A (Coding Question)",
                    option_b="N/A (Coding Question)",
                    option_c="N/A (Coding Question)",
                    option_d="N/A (Coding Question)",
                    correct_option="A",
                    explanation=data.get("explanation", ""),
                    is_active=data.get("is_active", True),
                    is_global=is_global,
                )

                _upsert_coding_details_for_question(question, coding_data, replace_test_cases=False)
            else:
                mcq_payload = data.copy() if hasattr(data, "copy") else dict(data)
                mcq_payload["is_global"] = is_global
                serializer = AdminQuestionSerializer(data=mcq_payload)
                if not serializer.is_valid():
                    return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)
                question = serializer.save()

            # Attach question to pool
            order_idx = pool.items.count() + 1
            QuestionPoolItem.objects.get_or_create(
                pool=pool,
                question=question,
                defaults={"order": order_idx},
            )

            log_assessment_audit(
                action=AssessmentAuditLog.Action.QUESTION_POOL_UPDATED,
                entity_type="QUESTION_POOL",
                entity_id=str(pool.id),
                user=request.user,
                details={
                    "action": "CREATE_AND_ADD_QUESTION",
                    "question_id": question.id,
                    "prompt": question.prompt[:80],
                    "is_coding": is_coding,
                    "pool_count": pool.items.count(),
                },
            )

        question.refresh_from_db()
        pool.refresh_from_db()
        return Response({
            "success": True,
            "question": AdminQuestionSerializer(question).data,
            "pool": AdminQuestionPoolDetailSerializer(pool).data,
        }, status=status.HTTP_201_CREATED)

    def delete(self, request, pk, question_id=None):
        pool = get_object_or_404(QuestionPool, pk=pk)
        q_id = question_id or request.data.get("question_id") or request.query_params.get("question_id")
        if not q_id:
            return Response({"detail": "question_id is required."}, status=status.HTTP_400_BAD_REQUEST)

        deleted_count, _ = pool.items.filter(question_id=q_id).delete()
        if deleted_count == 0:
            return Response({"detail": f"Question #{q_id} was not found in this pool."}, status=status.HTTP_404_NOT_FOUND)

        log_assessment_audit(
            action=AssessmentAuditLog.Action.QUESTION_POOL_UPDATED,
            entity_type="QUESTION_POOL",
            entity_id=str(pool.id),
            user=request.user,
            details={"action": "REMOVE_QUESTION", "question_id": q_id, "remaining_count": pool.items.count()},
        )
        pool.refresh_from_db()
        return Response(AdminQuestionPoolDetailSerializer(pool).data)


class AdminAssessmentPoolSourcesView(APIView):
    """
    Manage question pool sources linked to an assessment.
    """
    permission_classes = [IsCSLAdminUser]

    def get(self, request, pk):
        assessment = get_object_or_404(Assessment, pk=pk)
        sources = assessment.pool_sources.select_related("pool", "section").all()
        return Response(AdminAssessmentPoolSourceSerializer(sources, many=True).data)

    def post(self, request, pk):
        assessment = get_object_or_404(Assessment, pk=pk)
        if assessment.attempts.filter(started_at__isnull=False, is_simulation=False).exists():
            return Response(
                {"detail": "Question pool configuration cannot be modified because candidate attempts have already started for this assessment."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        if assessment.status in [Assessment.Status.CLOSED, Assessment.Status.ARCHIVED]:
            return Response(
                {"detail": f"Question configuration cannot be modified because this assessment is {assessment.status.lower()}."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        pool_id = request.data.get("pool_id")
        section_id = request.data.get("section_id")
        question_count = int(request.data.get("question_count", 0))
        randomize = bool(request.data.get("randomize", True))
        custom_mappings = request.data.get("mappings")

        if not pool_id:
            return Response({"pool_id": ["Pool ID is required."]}, status=status.HTTP_400_BAD_REQUEST)

        pool = get_object_or_404(QuestionPool, pk=pool_id)
        if assessment.delivery_mode == Assessment.DeliveryMode.CODING:
            if pool.question_type != QuestionPool.QuestionType.CODING or pool.items.filter(question__question_type="MCQ").exists():
                return Response(
                    {"pool_id": ["Coding assessments can only link Coding question pools."]},
                    status=status.HTTP_400_BAD_REQUEST,
                )
        elif assessment.delivery_mode == Assessment.DeliveryMode.MCQ:
            if pool.question_type != QuestionPool.QuestionType.MCQ or pool.items.filter(question__question_type="CODING").exists():
                return Response(
                    {"pool_id": ["MCQ assessments can only link MCQ question pools."]},
                    status=status.HTTP_400_BAD_REQUEST,
                )

        section = get_object_or_404(AssessmentSection, pk=section_id) if section_id else None

        with transaction.atomic():
            source, created = AssessmentPoolSource.objects.update_or_create(
                assessment=assessment,
                pool=pool,
                section=section,
                defaults={"question_count": question_count, "randomize": randomize},
            )
            inheritance = inherit_sections_from_pool_source(
                assessment,
                source,
                custom_mappings=custom_mappings if isinstance(custom_mappings, list) else None,
            )

        from .section_inheritance_service import get_assessment_pool_mappings_workspace
        workspace = get_assessment_pool_mappings_workspace(assessment)
        resp_data = dict(AdminAssessmentPoolSourceSerializer(source).data)
        allocations = assessment.section_allocations.select_related("section").order_by("order", "id")
        resp_data["inherited_sections"] = inheritance["inherited_sections"]
        resp_data["inheritance_summary"] = inheritance
        resp_data["assessment_sections"] = AdminAssessmentSectionAllocationSerializer(allocations, many=True).data
        resp_data["mappings"] = workspace["mappings"]
        resp_data["reconciliation"] = workspace["reconciliation"]
        return Response(resp_data, status=status.HTTP_201_CREATED if created else status.HTTP_200_OK)

    def delete(self, request, pk):
        assessment = get_object_or_404(Assessment, pk=pk)
        if assessment.attempts.filter(started_at__isnull=False, is_simulation=False).exists():
            return Response(
                {"detail": "Question pool configuration cannot be modified because candidate attempts have already started for this assessment."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        if assessment.status in [Assessment.Status.CLOSED, Assessment.Status.ARCHIVED]:
            return Response(
                {"detail": f"Question configuration cannot be modified because this assessment is {assessment.status.lower()}."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        source_id = request.data.get("source_id") or request.query_params.get("source_id")
        if not source_id:
            return Response({"detail": "source_id is required to remove a pool source."}, status=status.HTTP_400_BAD_REQUEST)

        source = get_object_or_404(AssessmentPoolSource, pk=source_id, assessment=assessment)
        source.delete()
        return Response({"message": "Pool source removed from assessment.", "deleted": True})


class AdminAssessmentPoolMappingsView(APIView):
    """
    Phase 6/7: Inspect, map, and reconcile canonical QuestionPool source section groups
    to target AssessmentSections independently per assessment.
    """
    permission_classes = [IsCSLAdminUser]

    def get(self, request, pk):
        assessment = get_object_or_404(Assessment, pk=pk)
        from .section_inheritance_service import get_assessment_pool_mappings_workspace
        return Response(get_assessment_pool_mappings_workspace(assessment))

    def put(self, request, pk):
        return self._update_mappings(request, pk)

    def post(self, request, pk):
        return self._update_mappings(request, pk)

    def _update_mappings(self, request, pk):
        from .models import AssessmentPoolSectionMapping
        from .section_inheritance_service import (
            get_assessment_pool_mappings_workspace,
            reconcile_assessment_pool_mappings,
        )

        assessment = get_object_or_404(Assessment, pk=pk)
        if assessment.attempts.filter(started_at__isnull=False, is_simulation=False).exists():
            return Response(
                {"detail": "Pool section mappings cannot be modified because candidate attempts have already started for this assessment."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        if assessment.status in [Assessment.Status.CLOSED, Assessment.Status.ARCHIVED]:
            return Response(
                {"detail": f"Pool section mappings cannot be modified because this assessment is {assessment.status.lower()}."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        action_mode = str(request.data.get("action") or "").strip().lower()
        confirm_destructive = bool(request.data.get("confirm_destructive", False))

        if action_mode == "reconcile":
            recon = reconcile_assessment_pool_mappings(assessment, confirm_destructive=confirm_destructive)
            if recon["requires_confirmation"] and not confirm_destructive:
                return Response(
                    {
                        "detail": "Pool changes affect mapped sections. Confirm reconciliation to update mappings without removing configured section allocations.",
                        "reconciliation": recon,
                    },
                    status=status.HTTP_409_CONFLICT,
                )
            workspace = get_assessment_pool_mappings_workspace(assessment)
            workspace["reconciliation_applied"] = True
            return Response(workspace)

        mappings_payload = request.data.get("mappings")
        allocations_payload = request.data.get("allocations")

        if mappings_payload is not None and not isinstance(mappings_payload, list):
            return Response({"detail": "mappings must be a list."}, status=status.HTTP_400_BAD_REQUEST)

        with transaction.atomic():
            if mappings_payload is not None:
                target_sections_needed = set()
                for item in mappings_payload:
                    if not isinstance(item, dict):
                        continue
                    target_id = int(item.get("target_section_id") or 0)
                    if not target_id:
                        return Response({"detail": "Every mapping must specify target_section_id."}, status=status.HTTP_400_BAD_REQUEST)
                    target_sec = get_object_or_404(AssessmentSection, pk=target_id)
                    is_enabled = bool(item.get("is_enabled", True))
                    raw_quota = item.get("question_quota")
                    quota_val = int(raw_quota) if raw_quota not in (None, "", 0, "0") else None

                    mapping_obj = None
                    if item.get("id"):
                        mapping_obj = AssessmentPoolSectionMapping.objects.filter(
                            id=int(item["id"]), assessment=assessment
                        ).first()
                    if not mapping_obj and item.get("pool_source_id") and item.get("source_section_id"):
                        ps = get_object_or_404(AssessmentPoolSource, pk=int(item["pool_source_id"]), assessment=assessment)
                        src_sec = get_object_or_404(AssessmentSection, pk=int(item["source_section_id"]))
                        mapping_obj, _ = AssessmentPoolSectionMapping.objects.get_or_create(
                            pool_source=ps,
                            source_section=src_sec,
                            defaults={
                                "assessment": assessment,
                                "target_section": target_sec,
                                "is_enabled": is_enabled,
                                "question_quota": quota_val,
                            },
                        )

                    if mapping_obj:
                        mapping_obj.target_section = target_sec
                        mapping_obj.is_enabled = is_enabled
                        mapping_obj.question_quota = quota_val
                        mapping_obj.save(update_fields=["target_section", "is_enabled", "question_quota", "updated_at"])

                    if is_enabled:
                        target_sections_needed.add(target_sec.id)

                # Ensure every enabled target_section has an AssessmentSectionAllocation row (never silently delete existing allocations)
                existing_allocs = {
                    a.section_id: a for a in assessment.section_allocations.all()
                }
                max_order = max((a.order for a in existing_allocs.values()), default=0)
                for sec_id in target_sections_needed:
                    if sec_id not in existing_allocs:
                        max_order += 1
                        alloc = AssessmentSectionAllocation.objects.create(
                            assessment=assessment,
                            section_id=sec_id,
                            question_count=1,
                            marks_per_question=1,
                            order=max_order,
                        )
                        existing_allocs[sec_id] = alloc

            if isinstance(allocations_payload, list):
                for a_item in allocations_payload:
                    if not isinstance(a_item, dict) or not a_item.get("section_id"):
                        continue
                    sec_id = int(a_item["section_id"])
                    q_count = max(1, int(a_item.get("question_count", 1)))
                    marks_q = max(1, int(a_item.get("marks_per_question", 1)))
                    order_v = int(a_item.get("order", 0))
                    alloc = AssessmentSectionAllocation.objects.filter(
                        assessment=assessment, section_id=sec_id
                    ).first()
                    if alloc:
                        alloc.question_count = q_count
                        alloc.marks_per_question = marks_q
                        if order_v > 0:
                            alloc.order = order_v
                        alloc.save()
                    else:
                        AssessmentSectionAllocation.objects.create(
                            assessment=assessment,
                            section_id=sec_id,
                            question_count=q_count,
                            marks_per_question=marks_q,
                            order=order_v or (assessment.section_allocations.count() + 1),
                        )

            # Recompute total_marks cleanly from section allocations
            all_allocs = list(assessment.section_allocations.all())
            recalc_total = sum(a.question_count * a.marks_per_question for a in all_allocs)
            if recalc_total > 0:
                assessment.total_marks = recalc_total
                assessment.save(update_fields=["total_marks", "updated_at"])

            log_assessment_audit(
                action=AssessmentAuditLog.Action.QUESTION_POOL_UPDATED,
                entity_type="ASSESSMENT",
                entity_id=str(assessment.id),
                user=request.user,
                details={
                    "action": "POOL_SECTION_MAPPINGS_UPDATED",
                    "mappings_count": len(mappings_payload or []),
                    "total_marks": assessment.total_marks,
                },
            )

        return Response(get_assessment_pool_mappings_workspace(assessment))


class AdminAccessGrantListView(APIView):
    """
    Audit and inspect administrative access grants (retakes, extra recoveries, unlocked attempts).
    """
    permission_classes = [IsCSLAdminUser]

    def get(self, request):
        qs = AdminAccessGrant.objects.select_related("candidate", "assessment", "authorized_by").all()
        candidate_id = request.query_params.get("candidate_id")
        if candidate_id:
            qs = qs.filter(candidate_id=candidate_id)
        assessment_id = request.query_params.get("assessment_id")
        if assessment_id:
            qs = qs.filter(assessment_id=assessment_id)
        grant_type = request.query_params.get("grant_type")
        if grant_type:
            qs = qs.filter(grant_type=grant_type)

        serializer = AdminAccessGrantSerializer(qs[:100], many=True)
        return Response(serializer.data)


class AdminRecoveryEventsListView(APIView):
    """
    Audit and inspect structured recovery events across candidate attempts.
    """
    permission_classes = [IsCSLAdminUser]

    def get(self, request):
        qs = RecoveryEvent.objects.select_related("attempt__candidate", "attempt__assessment", "grant").all()
        attempt_id = request.query_params.get("attempt_id")
        if attempt_id:
            qs = qs.filter(attempt_id=attempt_id)
        recovery_type = request.query_params.get("recovery_type")
        if recovery_type:
            qs = qs.filter(recovery_type=recovery_type)

        serializer = AdminRecoveryEventSerializer(qs[:100], many=True)
        return Response(serializer.data)


class AdminDriveListCreateView(APIView):
    """
    List and create recruitment/campus placement Drives.
    """
    permission_classes = [IsCSLAdminUser]

    def get(self, request):
        qs = Drive.objects.annotate(
            annotated_assessments_count=Count("drive_assessments", distinct=True),
            annotated_registrations_count=Count("registrations", distinct=True),
            annotated_eligible_colleges_count=Count("eligible_colleges", distinct=True),
            annotated_active_invitations_count=Count(
                "invitations",
                filter=Q(invitations__is_active=True),
                distinct=True,
            ),
        ).all()
        search = request.query_params.get("search", "").strip()
        if search:
            qs = qs.filter(Q(name__icontains=search) | Q(code__icontains=search) | Q(description__icontains=search))
        status_param = request.query_params.get("status", "").strip().upper()
        if status_param and status_param in Drive.Status.values:
            qs = qs.filter(status=status_param)
        visibility_param = request.query_params.get("visibility", "").strip().upper()
        if visibility_param and visibility_param in Drive.Visibility.values:
            qs = qs.filter(visibility=visibility_param)

        serializer = AdminDriveListSerializer(qs, many=True)
        return Response(serializer.data)

    def post(self, request):
        serializer = AdminDriveCreateUpdateSerializer(data=request.data)
        if not serializer.is_valid():
            return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)

        with transaction.atomic():
            drive = serializer.save(created_by=request.user)
            log_assessment_audit(
                action=AssessmentAuditLog.Action.DRIVE_CREATED,
                entity_type="DRIVE",
                entity_id=str(drive.id),
                user=request.user,
                details={"name": drive.name, "code": drive.code, "status": drive.status},
                is_reversible=False,
            )

        return Response(AdminDriveDetailSerializer(drive).data, status=status.HTTP_201_CREATED)


class AdminDriveDetailView(APIView):
    """
    Retrieve, update or archive a specific Drive.
    """
    permission_classes = [IsCSLAdminUser]

    def get(self, request, pk):
        drive = get_object_or_404(Drive.objects.prefetch_related("drive_assessments__assessment", "eligible_colleges"), pk=pk)
        return Response(AdminDriveDetailSerializer(drive).data)

    def put(self, request, pk):
        return self.patch(request, pk)

    def patch(self, request, pk):
        drive = get_object_or_404(Drive, pk=pk)
        prev_state = {
            "name": drive.name,
            "status": drive.status,
            "visibility": drive.visibility,
            "description": drive.description,
        }
        serializer = AdminDriveCreateUpdateSerializer(drive, data=request.data, partial=True)
        if not serializer.is_valid():
            return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)

        with transaction.atomic():
            updated_drive = serializer.save()
            new_state = {
                "name": updated_drive.name,
                "status": updated_drive.status,
                "visibility": updated_drive.visibility,
                "description": updated_drive.description,
            }
            log_assessment_audit(
                action=AssessmentAuditLog.Action.DRIVE_UPDATED,
                entity_type="DRIVE",
                entity_id=str(updated_drive.id),
                user=request.user,
                details={"updated_fields": list(request.data.keys())},
                is_reversible=True,
                previous_state=prev_state,
                new_state=new_state,
            )

        return Response(AdminDriveDetailSerializer(updated_drive).data)

    def delete(self, request, pk):
        drive = get_object_or_404(Drive, pk=pk)
        prev_status = drive.status
        with transaction.atomic():
            drive.status = Drive.Status.ARCHIVED
            drive.save(update_fields=["status"])
            log_assessment_audit(
                action=AssessmentAuditLog.Action.DRIVE_ARCHIVED,
                entity_type="DRIVE",
                entity_id=str(drive.id),
                user=request.user,
                details={"previous_status": prev_status},
                is_reversible=True,
                previous_state={"status": prev_status},
                new_state={"status": Drive.Status.ARCHIVED},
            )
        return Response({"success": True, "message": f"Drive '{drive.name}' archived."})


class AdminDriveAssessmentsView(APIView):
    """
    Manage assessments linked to a drive.
    """
    permission_classes = [IsCSLAdminUser]

    def get(self, request, pk):
        drive = get_object_or_404(Drive, pk=pk)
        items = drive.drive_assessments.select_related("assessment").all()
        return Response(AdminDriveAssessmentSerializer(items, many=True).data)

    def post(self, request, pk):
        drive = get_object_or_404(Drive, pk=pk)
        assessment_id = request.data.get("assessment_id")
        if not assessment_id:
            return Response({"detail": "assessment_id is required."}, status=status.HTTP_400_BAD_REQUEST)
        assessment = get_object_or_404(Assessment, pk=assessment_id)

        display_order = request.data.get("display_order", drive.drive_assessments.count() + 1)
        is_required = request.data.get("is_required", True)
        reg_enabled = request.data.get("registration_enabled", True)

        item, created = DriveAssessment.objects.update_or_create(
            drive=drive,
            assessment=assessment,
            defaults={
                "display_order": display_order,
                "is_required": is_required,
                "registration_enabled": reg_enabled,
            },
        )
        if assessment.is_standalone:
            assessment.is_standalone = False
            assessment.save(update_fields=["is_standalone"])

        log_assessment_audit(
            action=AssessmentAuditLog.Action.DRIVE_ASSESSMENT_ADDED,
            entity_type="DRIVE",
            entity_id=str(drive.id),
            user=request.user,
            details={"assessment_id": str(assessment.id), "assessment_title": assessment.title},
        )
        return Response(AdminDriveAssessmentSerializer(item).data, status=status.HTTP_201_CREATED if created else status.HTTP_200_OK)

    def delete(self, request, pk):
        drive = get_object_or_404(Drive, pk=pk)
        assessment_id = request.data.get("assessment_id") or request.query_params.get("assessment_id")
        if not assessment_id:
            return Response({"detail": "assessment_id is required."}, status=status.HTTP_400_BAD_REQUEST)

        DriveAssessment.objects.filter(drive=drive, assessment_id=assessment_id).delete()
        remaining_count = DriveAssessment.objects.filter(assessment_id=assessment_id).count()
        if remaining_count == 0:
            Assessment.objects.filter(id=assessment_id).update(is_standalone=True)

        log_assessment_audit(
            action=AssessmentAuditLog.Action.DRIVE_ASSESSMENT_REMOVED,
            entity_type="DRIVE",
            entity_id=str(drive.id),
            user=request.user,
            details={"assessment_id": str(assessment_id)},
        )
        return Response({"success": True, "message": "Assessment removed from drive."})


class AdminDriveRegenerateCodeView(APIView):
    """
    Cryptographically secure 8-digit numeric access code regeneration for a Drive.
    """
    permission_classes = [IsCSLAdminUser]

    def post(self, request, pk):
        import secrets
        drive = get_object_or_404(Drive, pk=pk)
        old_code = drive.drive_code

        new_code = None
        for _ in range(500):
            cand = f"{secrets.randbelow(90000000) + 10000000}"
            if not Drive.objects.filter(drive_code=cand).exclude(pk=drive.pk).exists():
                new_code = cand
                break

        if not new_code:
            return Response(
                {"detail": "Failed to generate unique 8-digit access code after multiple attempts. Please retry."},
                status=status.HTTP_500_INTERNAL_SERVER_ERROR,
            )

        drive.drive_code = new_code
        drive.save(update_fields=["drive_code", "updated_at"])

        log_assessment_audit(
            action=AssessmentAuditLog.Action.DRIVE_CODE_REGENERATED if hasattr(AssessmentAuditLog.Action, "DRIVE_CODE_REGENERATED") else AssessmentAuditLog.Action.DRIVE_UPDATED,
            entity_type="DRIVE",
            entity_id=str(drive.id),
            user=request.user,
            details={"old_code": old_code, "new_code": new_code, "drive_name": drive.name},
        )

        return Response({
            "success": True,
            "message": f"Drive 8-digit access code regenerated successfully to {new_code}.",
            "drive_code": new_code,
            "drive": AdminDriveDetailSerializer(drive).data,
        }, status=status.HTTP_200_OK)


class AdminDriveReconcileOrphansView(APIView):
    """
    Reconciles orphaned assessments that have is_standalone=False but are not attached
    to any Drive (zero DriveAssessment records).
    Can reattach them to a specified target Drive or reset is_standalone=True.
    """
    permission_classes = [IsCSLAdminUser]

    def post(self, request):
        target_drive_id = request.data.get("drive_id")
        action = request.data.get("action", "reset_standalone")

        orphans = Assessment.objects.filter(is_standalone=False, drives__isnull=True)
        orphan_count = orphans.count()

        if orphan_count == 0:
            return Response({
                "success": True,
                "message": "No orphaned drive assessments found. All assessments are consistently linked.",
                "reconciled_count": 0,
            })

        with transaction.atomic():
            if action == "attach_drive" and target_drive_id:
                target_drive = get_object_or_404(Drive, pk=target_drive_id)
                start_order = target_drive.drive_assessments.count() + 1
                for idx, a in enumerate(orphans):
                    DriveAssessment.objects.get_or_create(
                        drive=target_drive,
                        assessment=a,
                        defaults={"display_order": start_order + idx, "created_by": request.user},
                    )
                msg = f"Reconciled {orphan_count} orphaned assessments by attaching them to Drive '{target_drive.name}'."
            else:
                orphans.update(is_standalone=True)
                msg = f"Reconciled {orphan_count} orphaned assessments by resetting is_standalone=True."

            log_assessment_audit(
                action=AssessmentAuditLog.Action.ORPHANS_RECONCILED if hasattr(AssessmentAuditLog.Action, "ORPHANS_RECONCILED") else AssessmentAuditLog.Action.ASSESSMENT_UPDATED,
                entity_type="DRIVE",
                entity_id=str(target_drive_id) if target_drive_id else "SYSTEM",
                user=request.user,
                details={"action": action, "reconciled_count": orphan_count, "target_drive_id": str(target_drive_id) if target_drive_id else None},
            )

        return Response({
            "success": True,
            "message": msg,
            "reconciled_count": orphan_count,
        })


class AdminDriveRegistrationsView(APIView):
    """
    List and manage candidate registrations for a Drive.
    """
    permission_classes = [IsCSLAdminUser]

    def get(self, request, pk):
        drive = get_object_or_404(Drive, pk=pk)
        qs = drive.registrations.select_related("candidate", "candidate__college_ref").all()
        status_param = request.query_params.get("status")
        if status_param and status_param in DriveRegistration.Status.values:
            qs = qs.filter(registration_status=status_param)
        search = request.query_params.get("search", "").strip()
        if search:
            qs = qs.filter(
                Q(candidate__full_name__icontains=search)
                | Q(candidate__register_number__icontains=search)
                | Q(candidate__email__icontains=search)
                | Q(candidate__college__icontains=search)
            )

        serializer = AdminDriveRegistrationSerializer(qs[:200], many=True)
        return Response(serializer.data)

    def patch(self, request, pk):
        registration_id = request.data.get("registration_id")
        new_status = request.data.get("status")
        if not registration_id or not new_status:
            return Response({"detail": "registration_id and status are required."}, status=status.HTTP_400_BAD_REQUEST)

        reg = get_object_or_404(DriveRegistration, pk=registration_id, drive_id=pk)
        reg.registration_status = new_status
        if "notes" in request.data:
            reg.notes = request.data["notes"]
        reg.save()
        return Response(AdminDriveRegistrationSerializer(reg).data)


class AdminDriveInvitationsView(APIView):
    """
    Manage secure invitation tokens and access codes for a Drive.
    """
    permission_classes = [IsCSLAdminUser]

    def get(self, request, pk):
        drive = get_object_or_404(Drive, pk=pk)
        qs = drive.invitations.all()
        return Response(AdminDriveInvitationSerializer(qs, many=True).data)

    def post(self, request, pk):
        drive = get_object_or_404(Drive, pk=pk)
        import secrets
        import hashlib

        raw_token = secrets.token_urlsafe(24)
        token_hash = hashlib.sha256(raw_token.encode()).hexdigest()[:32]
        access_code = request.data.get("access_code") or f"DRV-{secrets.token_hex(3).upper()}"
        label = request.data.get("label", "").strip()
        expires_at = request.data.get("expires_at")
        max_uses = request.data.get("max_uses")

        inv = DriveInvitation.objects.create(
            drive=drive,
            token_hash=token_hash,
            access_code=access_code.upper() if access_code else None,
            label=label,
            expires_at=expires_at or None,
            max_uses=int(max_uses) if max_uses else None,
            created_by=request.user,
        )
        log_assessment_audit(
            action=AssessmentAuditLog.Action.DRIVE_INVITATION_CREATED,
            entity_type="DRIVE",
            entity_id=str(drive.id),
            user=request.user,
            details={"invitation_id": str(inv.id), "access_code": inv.access_code},
        )
        data = AdminDriveInvitationSerializer(inv).data
        data["raw_token"] = token_hash
        return Response(data, status=status.HTTP_201_CREATED)

    def delete(self, request, pk):
        invitation_id = request.data.get("invitation_id") or request.query_params.get("invitation_id")
        inv = get_object_or_404(DriveInvitation, pk=invitation_id, drive_id=pk)
        inv.is_active = False
        inv.save(update_fields=["is_active"])
        log_assessment_audit(
            action=AssessmentAuditLog.Action.DRIVE_INVITATION_REVOKED,
            entity_type="DRIVE",
            entity_id=str(pk),
            user=request.user,
            details={"invitation_id": str(inv.id)},
        )
        return Response({"success": True, "message": "Invitation revoked."})


class AdminDriveEligibilityView(APIView):
    """
    Manage eligible colleges for a Drive.
    """
    permission_classes = [IsCSLAdminUser]

    def get(self, request, pk):
        drive = get_object_or_404(Drive, pk=pk)
        colleges = drive.eligible_colleges.filter(is_active=True)
        return Response([{"id": c.id, "name": c.name, "code": c.code, "location": c.location} for c in colleges])

    def post(self, request, pk):
        drive = get_object_or_404(Drive, pk=pk)
        college_ids = request.data.get("college_ids", [])
        drive.eligible_colleges.set(College.objects.filter(id__in=college_ids))
        return Response({"success": True, "message": f"{len(college_ids)} college(s) assigned to drive."})


class AdminDriveReportsView(APIView):
    """
    Analytics and reporting for a Drive with deduplicated candidate metrics.
    """
    permission_classes = [IsCSLAdminUser]

    def get(self, request, pk):
        drive = get_object_or_404(Drive, pk=pk)

        drive_assessments = drive.drive_assessments.select_related("assessment").all()
        assessment_ids = [da.assessment_id for da in drive_assessments]

        reg_count = drive.registrations.count()
        registered_candidate_ids = set(drive.registrations.values_list("candidate_id", flat=True))

        attempts_qs = AssessmentAttempt.objects.filter(assessment_id__in=assessment_ids, is_simulation=False)
        attempt_candidate_ids = set(attempts_qs.values_list("candidate_id", flat=True))

        # Deduplicated unique candidates across all associated assessments & drive registrations
        unique_candidate_ids = registered_candidate_ids | attempt_candidate_ids
        total_unique_candidates = len(unique_candidate_ids)

        total_attempts = attempts_qs.count()
        completed_attempts = attempts_qs.filter(
            state__in=[AssessmentAttempt.State.SUBMITTED, AssessmentAttempt.State.COMPLETED_PENDING_MANUAL_EVALUATION]
        ).count()
        in_progress_attempts = attempts_qs.filter(state=AssessmentAttempt.State.IN_PROGRESS).count()
        timed_out_attempts = attempts_qs.filter(state=AssessmentAttempt.State.TIMED_OUT).count()
        flagged_attempts = attempts_qs.filter(
            Q(is_flagged=True) | Q(integrity_events__isnull=False)
        ).distinct().count()

        avg_score_res = attempts_qs.filter(
            state__in=[AssessmentAttempt.State.SUBMITTED, AssessmentAttempt.State.COMPLETED_PENDING_MANUAL_EVALUATION]
        ).aggregate(Avg("total_score"))["total_score__avg"]
        average_score = round(float(avg_score_res), 2) if avg_score_res is not None else 0.0

        completion_rate = round((completed_attempts / total_attempts * 100), 1) if total_attempts > 0 else 0.0

        assessments_breakdown = []
        for da in drive_assessments:
            a = da.assessment
            a_attempts = attempts_qs.filter(assessment=a)
            a_total = a_attempts.count()
            a_completed = a_attempts.filter(
                state__in=[AssessmentAttempt.State.SUBMITTED, AssessmentAttempt.State.COMPLETED_PENDING_MANUAL_EVALUATION]
            ).count()
            a_in_prog = a_attempts.filter(state=AssessmentAttempt.State.IN_PROGRESS).count()
            a_timeout = a_attempts.filter(state=AssessmentAttempt.State.TIMED_OUT).count()
            a_flagged = a_attempts.filter(Q(is_flagged=True) | Q(integrity_events__isnull=False)).distinct().count()
            a_avg = a_attempts.filter(
                state__in=[AssessmentAttempt.State.SUBMITTED, AssessmentAttempt.State.COMPLETED_PENDING_MANUAL_EVALUATION]
            ).aggregate(Avg("total_score"))["total_score__avg"]

            assessments_breakdown.append({
                "assessment_id": str(a.id),
                "code": a.code,
                "title": a.title,
                "delivery_mode": a.delivery_mode,
                "status": a.status,
                "is_required": da.is_required,
                "total_candidates": a.eligible_candidates.count(),
                "total_attempts": a_total,
                "completed_attempts": a_completed,
                "in_progress_attempts": a_in_prog,
                "timed_out_attempts": a_timeout,
                "flagged_attempts": a_flagged,
                "average_score": round(float(a_avg), 2) if a_avg is not None else 0.0,
            })

        college_counts = (
            Candidate.objects.filter(id__in=unique_candidate_ids)
            .values("college")
            .annotate(candidate_count=Count("id"))
            .order_by("-candidate_count")[:15]
        )
        college_participation = [
            {"college_name": c["college"] or "Unknown", "candidate_count": c["candidate_count"]}
            for c in college_counts
        ]

        return Response({
            "drive_id": str(drive.id),
            "drive_name": drive.name,
            "drive_code": drive.code,
            "total_associated_assessments": len(assessment_ids),
            "total_registrations": reg_count,
            "total_unique_candidates": total_unique_candidates,
            "total_attempts": total_attempts,
            "completed_attempts": completed_attempts,
            "in_progress_attempts": in_progress_attempts,
            "timed_out_attempts": timed_out_attempts,
            "flagged_attempts": flagged_attempts,
            "average_score": average_score,
            "completion_rate": completion_rate,
            "assessments_breakdown": assessments_breakdown,
            "college_participation": college_participation,
        })


class AdminAuditLogUndoView(APIView):
    """
    Controlled Undo for reversible administrative operations.
    """
    permission_classes = [IsCSLAdminUser]

    def post(self, request, pk):
        success, message, data = undo_administrative_action(log_id=pk, user=request.user)
        if success:
            return Response({"success": True, "message": message, "data": data}, status=status.HTTP_200_OK)
        return Response({"success": False, "detail": message}, status=status.HTTP_400_BAD_REQUEST)


class AdminExportCandidateDataCSVView(APIView):
    """
    Export candidate and attempt data to CSV with filtering and injection protection.
    """
    permission_classes = [IsCSLAdminUser]

    def get(self, request):
        qs = Candidate.objects.filter(is_simulation=False).select_related("college_ref", "department_ref", "section_ref").all()

        college_id = request.query_params.get("college_id")
        if college_id:
            qs = qs.filter(college_ref_id=college_id)

        drive_id = request.query_params.get("drive_id")
        if drive_id:
            qs = qs.filter(drive_registrations__drive_id=drive_id)

        assessment_id = request.query_params.get("assessment_id")
        if assessment_id:
            qs = qs.filter(attempts__assessment_id=assessment_id)

        state_filter = (request.query_params.get("state") or "").strip().upper()
        if state_filter:
            if state_filter == "FLAGGED":
                qs = qs.filter(Q(attempts__is_flagged=True) | Q(attempts__state=AssessmentAttempt.State.FLAGGED_FOR_REVIEW))
            else:
                qs = qs.filter(attempts__state=state_filter)

        search = request.query_params.get("search", "").strip()
        if search:
            qs = qs.filter(
                Q(full_name__icontains=search)
                | Q(register_number__icontains=search)
                | Q(email__icontains=search)
            )
        qs = qs.distinct()

        response = HttpResponse(content_type="text/csv")
        response["Content-Disposition"] = 'attachment; filename="csl_candidates_export.csv"'

        writer = csv.writer(response)
        writer.writerow([
            "Candidate ID",
            "Full Name",
            "Register Number",
            "Email",
            "Phone Number",
            "Institution",
            "Department",
            "Section",
            "Year of Study",
            "Attempts Count",
            "Last Score",
            "Registered Date",
        ])

        def sanitize(val):
            s = str(val or "").strip()
            if s and s[0] in ["=", "+", "-", "@"]:
                return f"'{s}"
            return s

        for cand in qs.prefetch_related("attempts")[:2000]:
            real_attempts = [a for a in cand.attempts.all() if not a.is_simulation]
            real_attempts.sort(key=lambda a: a.created_at, reverse=True)
            last_attempt = real_attempts[0] if real_attempts else None
            if last_attempt and last_attempt.state in [
                AssessmentAttempt.State.SUBMITTED,
                AssessmentAttempt.State.TIMED_OUT,
                AssessmentAttempt.State.FLAGGED_FOR_REVIEW,
                AssessmentAttempt.State.COMPLETED_PENDING_MANUAL_EVALUATION,
            ]:
                max_m = last_attempt.snapshot_total_marks or (last_attempt.assessment.total_marks if last_attempt.assessment else 0)
                last_score = f"{last_attempt.total_score}/{max_m}"
            else:
                last_score = "N/A"
            writer.writerow([
                sanitize(cand.id),
                sanitize(cand.full_name),
                sanitize(cand.register_number),
                sanitize(cand.email),
                sanitize(cand.phone_number),
                sanitize(cand.college_ref.name if cand.college_ref else cand.college),
                sanitize(cand.department_ref.name if cand.department_ref else cand.department),
                sanitize(cand.section_ref.name if cand.section_ref else ""),
                sanitize(cand.year_of_study),
                len(real_attempts),
                sanitize(last_score),
                cand.created_at.strftime("%Y-%m-%d %H:%M"),
            ])

        return response


class AdminStudentAccessReassessView(APIView):
    """
    Unified Quick Action: search student/attempt and apply RETRIEVE_ACCESS,
    REASSIGN_NEW_ATTEMPT, EXTRA_RECOVERY, or UNLOCK_FLAGGED.
    """
    permission_classes = [IsCSLAdminUser]

    def post(self, request):
        candidate_id = request.data.get("candidate_id")
        identifier = (
            request.data.get("identifier")
            or request.data.get("register_number")
            or request.data.get("email")
            or ""
        ).strip()
        assessment_id = request.data.get("assessment_id")
        action_type = (request.data.get("action_type") or request.data.get("action") or "").strip().upper()
        reason = request.data.get("reason", "Administrative Quick Action")

        candidate = None
        if candidate_id:
            candidate = Candidate.objects.filter(id=candidate_id, is_simulation=False).first()
        elif identifier:
            candidate = (
                Candidate.objects.filter(email__iexact=identifier, is_simulation=False).first()
                or Candidate.objects.filter(register_number__iexact=identifier, is_simulation=False).first()
            )

        if not candidate:
            return Response({"detail": "Candidate not found. Please provide valid candidate_id, email, or register number."}, status=status.HTTP_404_NOT_FOUND)

        assessment = None
        if assessment_id:
            assessment = Assessment.objects.filter(id=assessment_id).first()

        attempt = None
        if assessment:
            attempt = candidate.attempts.filter(assessment=assessment).order_by("-created_at").first()
        else:
            attempt = candidate.attempts.order_by("-created_at").first()
            if attempt:
                assessment = attempt.assessment

        if not attempt and action_type in ["RETRIEVE_ACCESS", "EXTRA_RECOVERY", "UNLOCK_FLAGGED"]:
            return Response({"detail": "No previous attempt found for this candidate to modify access."}, status=status.HTTP_400_BAD_REQUEST)

        with transaction.atomic():
            if action_type == "RETRIEVE_ACCESS":
                if attempt.state in [AssessmentAttempt.State.TIMED_OUT, AssessmentAttempt.State.FLAGGED_FOR_REVIEW, AssessmentAttempt.State.ABANDONED]:
                    attempt.state = AssessmentAttempt.State.IN_PROGRESS
                    attempt.is_flagged = False
                    attempt.save(update_fields=["state", "is_flagged"])

                grant = AdminAccessGrant.objects.create(
                    candidate=candidate,
                    assessment=assessment,
                    grant_type=AdminAccessGrant.GrantType.RETRIEVE_ACCESS,
                    authorized_by=request.user,
                    reason=reason,
                )
                attempt.recovery_count = max(0, attempt.recovery_count - 1)
                attempt.save(update_fields=["recovery_count"])

                return Response({
                    "success": True,
                    "action_applied": "RETRIEVE_ACCESS",
                    "attempt_id": str(attempt.id),
                    "new_state": attempt.state,
                    "message": f"Access retrieved for {candidate.full_name}.",
                })

            elif action_type == "REASSIGN_NEW_ATTEMPT":
                if not assessment:
                    return Response({"detail": "assessment_id is required to authorize a new attempt."}, status=status.HTTP_400_BAD_REQUEST)

                grant = AdminAccessGrant.objects.create(
                    candidate=candidate,
                    assessment=assessment,
                    grant_type=AdminAccessGrant.GrantType.REASSIGN_NEW_ATTEMPT,
                    authorized_by=request.user,
                    reason=reason,
                )
                assessment.eligible_candidates.add(candidate)

                return Response({
                    "success": True,
                    "action_applied": "REASSIGN_NEW_ATTEMPT",
                    "candidate_id": str(candidate.id),
                    "assessment_id": str(assessment.id),
                    "message": f"New attempt authorized for {candidate.full_name} on '{assessment.title}'.",
                })

            elif action_type == "EXTRA_RECOVERY":
                additional = int(request.data.get("additional_recovery_attempts", 1))
                grant = AdminAccessGrant.objects.create(
                    candidate=candidate,
                    assessment=assessment,
                    grant_type=AdminAccessGrant.GrantType.EXTRA_RECOVERY,
                    authorized_by=request.user,
                    reason=f"{reason} (+{additional} recoveries)",
                )
                attempt.recovery_count = max(0, attempt.recovery_count - additional)
                attempt.save(update_fields=["recovery_count"])

                return Response({
                    "success": True,
                    "action_applied": "EXTRA_RECOVERY",
                    "attempt_id": str(attempt.id),
                    "remaining_recoveries_granted": additional,
                    "message": f"Added {additional} extra recovery attempt(s) for {candidate.full_name}.",
                })

            elif action_type == "UNLOCK_FLAGGED":
                attempt.is_flagged = False
                if attempt.state == AssessmentAttempt.State.FLAGGED_FOR_REVIEW:
                    attempt.state = AssessmentAttempt.State.IN_PROGRESS
                attempt.save(update_fields=["is_flagged", "state"])

                AdminAccessGrant.objects.create(
                    candidate=candidate,
                    assessment=assessment,
                    grant_type=AdminAccessGrant.GrantType.UNLOCK_FLAGGED,
                    authorized_by=request.user,
                    reason=reason,
                )

                return Response({
                    "success": True,
                    "action_applied": "UNLOCK_FLAGGED",
                    "attempt_id": str(attempt.id),
                    "new_state": attempt.state,
                    "message": f"Integrity flag cleared for {candidate.full_name}.",
                })

            else:
                return Response(
                    {"detail": f"Unsupported action_type '{action_type}'. Valid choices: RETRIEVE_ACCESS, REASSIGN_NEW_ATTEMPT, EXTRA_RECOVERY, UNLOCK_FLAGGED."},
                    status=status.HTTP_400_BAD_REQUEST,
                )


class AdminCollegeImportOfficialView(APIView):
    """
    Ingests the verified Tamil Nadu institution dataset into the College directory.
    """
    permission_classes = [IsCSLAdminUser]

    def post(self, request):
        from django.core.management import call_command
        import io
        out = io.StringIO()
        try:
            call_command("import_tamil_nadu_colleges", stdout=out)
            output = out.getvalue()
            total_verified = College.objects.filter(is_verified=True).count()
            return Response({
                "success": True,
                "message": output.strip(),
                "total_verified_colleges": total_verified,
            })
        except Exception as e:
            return Response({"success": False, "detail": str(e)}, status=status.HTTP_500_INTERNAL_SERVER_ERROR)


class AdminProgrammingQuestionDetailView(APIView):
    """
    CRUD management for programming question details and test cases.
    """
    permission_classes = [IsCSLAdminUser]

    def get(self, request, pk):
        question = get_object_or_404(QuestionBank, pk=pk)
        from .models import ProgrammingQuestion
        prog = getattr(question, "programming_details", None)
        if not prog:
            return Response({
                "question_id": question.id,
                "prompt": question.prompt,
                "problem_statement": question.prompt,
                "constraints": "",
                "input_format": "",
                "output_format": "",
                "allowed_languages": ["python", "java"],
                "boilerplate_code": {
                    "python": "# Write your Python solution here\ndef solve():\n    pass\n\nif __name__ == '__main__':\n    solve()\n",
                    "java": "import java.util.*;\nimport java.io.*;\n\npublic class Solution {\n    public static void main(String[] args) {\n        Scanner sc = new Scanner(System.in);\n        // Write your solution here\n    }\n}\n"
                },
                "time_limit_seconds": 2.0,
                "memory_limit_mb": 256,
                "test_cases": [],
            })

        test_cases_data = [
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
        ]

        return Response({
            "id": str(prog.id),
            "question_id": question.id,
            "prompt": question.prompt,
            "problem_statement": prog.problem_statement or question.prompt,
            "constraints": prog.constraints,
            "input_format": prog.input_format,
            "output_format": prog.output_format,
            "comparison_mode": getattr(prog, "comparison_mode", "TRIMMED") or "TRIMMED",
            "allowed_languages": prog.allowed_languages,
            "boilerplate_code": prog.boilerplate_code,
            "time_limit_seconds": prog.time_limit_seconds,
            "memory_limit_mb": prog.memory_limit_mb,
            "test_cases": test_cases_data,
        })

    def post(self, request, pk):
        question = get_object_or_404(QuestionBank, pk=pk)
        from .models import ProgrammingQuestion

        data = request.data
        prog, created = ProgrammingQuestion.objects.update_or_create(
            question=question,
            defaults={
                "problem_statement": data.get("problem_statement", question.prompt),
                "constraints": data.get("constraints", ""),
                "input_format": data.get("input_format", ""),
                "output_format": data.get("output_format", ""),
                "allowed_languages": data.get("allowed_languages", ["python", "java"]),
                "boilerplate_code": data.get("boilerplate_code", {}),
                "time_limit_seconds": float(data.get("time_limit_seconds", 2.0)),
                "memory_limit_mb": int(data.get("memory_limit_mb", 256)),
            },
        )
        return Response({"success": True, "id": str(prog.id)}, status=status.HTTP_201_CREATED if created else status.HTTP_200_OK)


class AdminProgrammingTestCaseView(APIView):
    """
    Manage test cases for a programming question.
    """
    permission_classes = [IsCSLAdminUser]

    def post(self, request, pk):
        question = get_object_or_404(QuestionBank, pk=pk)
        from .models import ProgrammingQuestion, ProgrammingTestCase

        prog = getattr(question, "programming_details", None)
        if not prog:
            prog = ProgrammingQuestion.objects.create(
                question=question,
                problem_statement=question.prompt,
                allowed_languages=["python", "java"],
            )

        tc_id = request.data.get("id")
        is_public = bool(request.data.get("is_public", False))
        input_text = request.data.get("input_text", "")
        expected_output = request.data.get("expected_output", "")
        marks_weightage = float(request.data.get("marks_weightage", 1.0))
        explanation = request.data.get("explanation", "")
        order = int(request.data.get("order", 0))

        if not expected_output and expected_output != "":
            return Response({"expected_output": ["Expected output is required."]}, status=status.HTTP_400_BAD_REQUEST)

        if tc_id:
            tc = get_object_or_404(ProgrammingTestCase, id=tc_id, programming_question=prog)
            tc.is_public = is_public
            tc.input_text = input_text
            tc.expected_output = expected_output
            tc.marks_weightage = marks_weightage
            tc.explanation = explanation
            tc.order = order
            tc.save()
            created = False
        else:
            tc = ProgrammingTestCase.objects.create(
                programming_question=prog,
                is_public=is_public,
                input_text=input_text,
                expected_output=expected_output,
                marks_weightage=marks_weightage,
                explanation=explanation,
                order=order,
            )
            created = True

        return Response({
            "id": str(tc.id),
            "is_public": tc.is_public,
            "input_text": tc.input_text,
            "expected_output": tc.expected_output,
            "marks_weightage": tc.marks_weightage,
            "explanation": tc.explanation,
            "order": tc.order,
        }, status=status.HTTP_201_CREATED if created else status.HTTP_200_OK)

    def delete(self, request, pk, tc_id=None):
        question = get_object_or_404(QuestionBank, pk=pk)
        from .models import ProgrammingTestCase
        target_tc_id = tc_id or request.data.get("test_case_id") or request.query_params.get("test_case_id")
        if not target_tc_id:
            return Response({"detail": "test_case_id is required."}, status=status.HTTP_400_BAD_REQUEST)
        tc = get_object_or_404(ProgrammingTestCase, id=target_tc_id, programming_question__question=question)
        if tc.results.exists():
            tc.is_active = False
            tc.save(update_fields=["is_active"])
            return Response({"success": True, "detail": "Test case archived to preserve historical candidate attempt results."}, status=status.HTTP_200_OK)
        else:
            tc.delete()
            return Response({"success": True, "detail": "Test case deleted."}, status=status.HTTP_200_OK)




class AdminQuestionImportCodingJsonView(APIView):
    """
    Structured JSON Bulk Import for Programming/Coding Questions.
    Supports preview mode (preview=true) and atomic persistence.
    Associates questions with QuestionPool if pool_id is provided.
    Audits import actions in AssessmentAuditLog.
    """
    permission_classes = [IsCSLAdminUser]

    def get(self, request):
        """
        Returns a sample JSON schema template for bulk coding questions.
        """
        sample_template = {
            "pool_id": None,
            "duplicate_policy": "CREATE_NEW",
            "preview": False,
            "questions": [
                {
                    "title": "Two Sum Problem",
                    "problem_statement": "Given an array of integers `nums` and an integer `target`, return indices of the two numbers such that they add up to `target`.\n\nYou may assume each input would have exactly one solution, and you may not use the same element twice.",
                    "constraints": "2 <= nums.length <= 10^4\n-10^9 <= nums[i] <= 10^9\n-10^9 <= target <= 10^9",
                    "input_format": "Line 1: An integer n representing array length.\nLine 2: n space-separated integers.\nLine 3: An integer target.",
                    "output_format": "Two space-separated indices in ascending order.",
                    "difficulty": "EASY",
                    "section_type": "CODING",
                    "marks": 10,
                    "time_limit_seconds": 2.0,
                    "memory_limit_mb": 256,
                    "allowed_languages": ["python", "java"],
                    "boilerplate_code": {
                        "python": "import sys\n\ndef solve():\n    input_data = sys.stdin.read().split()\n    if not input_data:\n        return\n    n = int(input_data[0])\n    nums = [int(x) for x in input_data[1:n+1]]\n    target = int(input_data[n+1])\n    # Write logic here\n\nif __name__ == '__main__':\n    solve()\n",
                        "java": "import java.util.*;\n\npublic class Solution {\n    public static void main(String[] args) {\n        Scanner sc = new Scanner(System.in);\n        if (!sc.hasNextInt()) return;\n        int n = sc.nextInt();\n        int[] nums = new int[n];\n        for (int i = 0; i < n; i++) nums[i] = sc.nextInt();\n        int target = sc.nextInt();\n        // Write logic here\n    }\n}\n"
                    },
                    "test_cases": [
                        {
                            "input_text": "4\n2 7 11 15\n9",
                            "expected_output": "0 1",
                            "is_public": True,
                            "marks_weightage": 3.0,
                            "explanation": "nums[0] + nums[1] = 2 + 7 = 9"
                        },
                        {
                            "input_text": "3\n3 2 4\n6",
                            "expected_output": "1 2",
                            "is_public": False,
                            "marks_weightage": 7.0,
                            "explanation": "nums[1] + nums[2] = 2 + 4 = 6"
                        }
                    ]
                }
            ]
        }
        return Response({
            "template": sample_template,
            "instructions": {
                "duplicate_policy": "Supported values: 'CREATE_NEW' (default), 'SKIP', 'OVERWRITE'.",
                "preview": "Set to true (or query parameter ?preview=true) to validate without committing.",
                "pool_id": "Optional UUID of existing QuestionPool to automatically link imported questions.",
                "test_cases": "At least one test case is required per question. is_public marks visible sample cases."
            }
        })

    def post(self, request):
        from .models import QuestionBank, ProgrammingQuestion, ProgrammingTestCase, QuestionPool, QuestionPoolItem
        data = request.data
        if isinstance(data, list):
            questions_data = data
            pool_id = request.query_params.get("pool_id")
            duplicate_policy = request.query_params.get("duplicate_policy", "CREATE_NEW").upper()
            is_preview = request.query_params.get("preview", "false").lower() in ["true", "1", "yes"]
            raw_section_mapping = request.query_params.get("section_mapping")
        elif isinstance(data, dict):
            questions_data = data.get("questions", [])
            pool_id = data.get("pool_id") or request.query_params.get("pool_id")
            duplicate_policy = (data.get("duplicate_policy") or request.query_params.get("duplicate_policy", "CREATE_NEW")).upper()
            is_preview = (
                data.get("preview") is True
                or request.query_params.get("preview", "false").lower() in ["true", "1", "yes"]
            )
            raw_section_mapping = data.get("section_mapping")
        else:
            return Response({"detail": "Invalid payload format. Expected JSON object with 'questions' list or array of questions."}, status=status.HTTP_400_BAD_REQUEST)

        if not questions_data or not isinstance(questions_data, list):
            return Response({"detail": "'questions' must be a non-empty list of question objects."}, status=status.HTTP_400_BAD_REQUEST)

        parsed_section_mapping = parse_section_mapping(raw_section_mapping)

        target_pool = None
        if pool_id:
            try:
                target_pool = QuestionPool.objects.filter(id=pool_id).first()
                if not target_pool:
                    return Response({"detail": f"Target QuestionPool '{pool_id}' not found."}, status=status.HTTP_404_NOT_FOUND)
            except Exception:
                return Response({"detail": f"Invalid pool_id format '{pool_id}'."}, status=status.HTTP_400_BAD_REQUEST)
            ensure_pool_accepts_type(target_pool, "CODING", context="Coding JSON import")

        is_global = _parse_bool_flag(
            data.get("add_to_global_bank") if isinstance(data, dict) else request.query_params.get("add_to_global_bank"),
            default=(target_pool is None),
        )

        # Validation & Section Directory Inspection pass
        raw_sections_list: List[str] = []
        validated_items = []
        preview_items = []
        valid_count = 0
        invalid_count = 0
        duplicate_count = 0

        for idx, q_raw in enumerate(questions_data):
            if not isinstance(q_raw, dict):
                invalid_count += 1
                preview_items.append({
                    "index": idx + 1,
                    "title": "",
                    "section_type": "CODING",
                    "difficulty": "MEDIUM",
                    "marks": 10,
                    "test_case_count": 0,
                    "public_test_case_count": 0,
                    "hidden_test_case_count": 0,
                    "status": "ERROR",
                    "errors": ["Each question item must be a JSON object."],
                })
                continue

            errors = []
            title = (q_raw.get("title") or q_raw.get("prompt") or "").strip()
            if not title:
                errors.append("Question 'title' or 'prompt' is required.")

            statement = (q_raw.get("problem_statement") or title).strip()
            raw_tcs = q_raw.get("test_cases", [])
            if not raw_tcs or not isinstance(raw_tcs, list):
                errors.append("At least one test case in 'test_cases' is required.")

            valid_tcs = []
            if isinstance(raw_tcs, list):
                for tc_idx, tc_raw in enumerate(raw_tcs):
                    if not isinstance(tc_raw, dict):
                        errors.append(f"Test case {tc_idx + 1} must be a JSON object.")
                        continue
                    if "expected_output" not in tc_raw and "output" not in tc_raw:
                        errors.append(f"Test case {tc_idx + 1} is missing 'expected_output' field.")
                        continue
                    raw_val = tc_raw.get("expected_output") if "expected_output" in tc_raw else tc_raw.get("output")
                    if raw_val is None:
                        errors.append(f"Test case {tc_idx + 1} 'expected_output' cannot be null.")
                        continue
                    tc_out = str(raw_val)

                    raw_weight = tc_raw.get("marks_weightage") if tc_raw.get("marks_weightage") is not None else tc_raw.get("weight")
                    try:
                        weight = float(raw_weight if raw_weight is not None else 1.0)
                        if weight <= 0:
                            errors.append(f"Test case {tc_idx + 1} marks_weightage must be positive (> 0).")
                    except (ValueError, TypeError):
                        errors.append(f"Test case {tc_idx + 1} marks_weightage must be a valid number.")
                        weight = 1.0

                    valid_tcs.append({
                        "input_text": str(tc_raw.get("input_text") if tc_raw.get("input_text") is not None else (tc_raw.get("input") or "")),
                        "expected_output": tc_out,
                        "is_public": bool(tc_raw.get("is_public", False)),
                        "marks_weightage": weight,
                        "explanation": str(tc_raw.get("explanation") or ""),
                        "order": int(tc_raw.get("order", tc_idx + 1)),
                    })

            difficulty = (q_raw.get("difficulty") or "MEDIUM").upper()
            if difficulty not in ["EASY", "MEDIUM", "HARD"]:
                difficulty = "MEDIUM"

            section_type = str(q_raw.get("section") or q_raw.get("section_type") or "CODING").strip() or "CODING"
            raw_sections_list.append(section_type)

            try:
                marks = int(q_raw.get("marks") if q_raw.get("marks") is not None else 10)
                if marks <= 0:
                    errors.append("Question marks must be a positive integer (> 0).")
            except (ValueError, TypeError):
                errors.append("Question marks must be a valid integer.")
                marks = 10

            try:
                time_limit = float(q_raw.get("time_limit_seconds") if q_raw.get("time_limit_seconds") is not None else 2.0)
                if time_limit <= 0:
                    errors.append("time_limit_seconds must be positive (> 0).")
            except (ValueError, TypeError):
                errors.append("time_limit_seconds must be a valid number.")
                time_limit = 2.0

            try:
                memory_limit = int(q_raw.get("memory_limit_mb") if q_raw.get("memory_limit_mb") is not None else 256)
                if memory_limit <= 0:
                    errors.append("memory_limit_mb must be positive (> 0).")
            except (ValueError, TypeError):
                errors.append("memory_limit_mb must be a valid integer.")
                memory_limit = 256

            SUPPORTED_LANGUAGES = {"python", "python3", "java"}
            raw_allowed_langs = q_raw.get("allowed_languages") or ["python", "java"]
            normalized_langs = []
            if not isinstance(raw_allowed_langs, list) or len(raw_allowed_langs) == 0:
                errors.append("allowed_languages must be a non-empty list containing 'python' and/or 'java'.")
            else:
                for lang in raw_allowed_langs:
                    clean_lang = str(lang).lower().strip()
                    if clean_lang not in SUPPORTED_LANGUAGES:
                        errors.append(
                            f"Unsupported language '{lang}'. Only Python 3 ('python') and Java ('java') are supported for new coding imports."
                        )
                    else:
                        canonical_lang = "python" if clean_lang == "python3" else clean_lang
                        if canonical_lang not in normalized_langs:
                            normalized_langs.append(canonical_lang)
            allowed_langs = normalized_langs or ["python", "java"]

            boilerplate = q_raw.get("boilerplate_code") or {
                "python": "# Write your Python solution here\ndef solve():\n    pass\n\nif __name__ == '__main__':\n    solve()\n",
                "java": "import java.util.*;\n\npublic class Solution {\n    public static void main(String[] args) {\n        Scanner sc = new Scanner(System.in);\n    }\n}\n"
            }
            # Check existing duplicate
            existing_q = QuestionBank.objects.filter(prompt__iexact=title).first()
            is_duplicate = bool(existing_q)
            if is_duplicate:
                duplicate_count += 1

            status_label = "ERROR" if errors else ("DUPLICATE" if is_duplicate else "VALID")
            if errors:
                invalid_count += 1
            else:
                valid_count += 1
                validated_items.append({
                    "raw": q_raw,
                    "title": title,
                    "statement": statement,
                    "difficulty": difficulty,
                    "section_type": section_type,
                    "category": str(q_raw.get("category") or "").strip(),
                    "explanation": str(q_raw.get("explanation") or "").strip(),
                    "marks": marks,
                    "constraints": q_raw.get("constraints", ""),
                    "input_format": q_raw.get("input_format", ""),
                    "output_format": q_raw.get("output_format", ""),
                    "time_limit": time_limit,
                    "memory_limit": memory_limit,
                    "allowed_langs": allowed_langs,
                    "boilerplate": boilerplate,
                    "test_cases": valid_tcs,
                    "existing_q": existing_q,
                })

            preview_items.append({
                "index": idx + 1,
                "title": title,
                "section_type": section_type,
                "difficulty": difficulty,
                "marks": marks,
                "test_case_count": len(valid_tcs),
                "public_test_case_count": sum(1 for t in valid_tcs if t["is_public"]),
                "hidden_test_case_count": sum(1 for t in valid_tcs if not t["is_public"]),
                "status": status_label,
                "errors": errors,
            })

        section_inspection = inspect_sections_against_directory(raw_sections_list, default_code="CODING")

        if is_preview:
            return Response({
                "preview_mode": True,
                "total_questions": len(questions_data),
                "valid_count": valid_count,
                "invalid_count": invalid_count,
                "duplicate_count": duplicate_count,
                "target_pool": target_pool.name if target_pool else None,
                "duplicate_policy": duplicate_policy,
                "items": preview_items,
                "detected_sections": section_inspection["detected_sections"],
                "unmatched_sections_count": section_inspection["unmatched_sections_count"],
                "duplicate_section_variants": section_inspection["duplicate_section_variants"],
                "requires_section_resolution": section_inspection["unmatched_sections_count"] > 0,
                "available_sections": section_inspection["available_sections"],
            })

        if invalid_count > 0:
            return Response({
                "detail": f"Validation failed for {invalid_count} of {len(questions_data)} questions. Please correct the errors or test cases.",
                "items": preview_items,
            }, status=status.HTTP_400_BAD_REQUEST)

        section_errors = validate_section_resolution_decisions(
            section_inspection["detected_sections"],
            parsed_section_mapping,
            require_explicit_for_unmatched=True,
        )
        if section_errors:
            return Response({
                "detail": "Unmatched or invalid sections must be resolved before importing coding questions.",
                "section_errors": section_errors,
                "detected_sections": section_inspection["detected_sections"],
                "unmatched_sections_count": section_inspection["unmatched_sections_count"],
                "available_sections": section_inspection["available_sections"],
            }, status=status.HTTP_400_BAD_REQUEST)

        # Commit pass inside atomic transaction
        imported_count = 0
        updated_count = 0
        skipped_count = 0
        lookup = SectionDirectoryLookup(include_inactive=False)
        fallback_coding_sec = lookup.by_code.get("CODING")

        with transaction.atomic():
            for item in validated_items:
                sec_obj, should_skip_section = resolve_section_for_import_item(
                    sec_raw=item["section_type"],
                    normalized_mapping=parsed_section_mapping,
                    lookup=lookup,
                    fallback_section=fallback_coding_sec,
                    commit=True,
                    require_explicit_for_unmatched=True,
                )
                if should_skip_section:
                    skipped_count += 1
                    continue
                resolved_sec_code = sec_obj.code if sec_obj else item["section_type"]

                existing_q = item["existing_q"]
                if existing_q:
                    if duplicate_policy == "SKIP":
                        skipped_count += 1
                        continue
                    elif duplicate_policy == "OVERWRITE":
                        q_obj = existing_q
                        q_obj.prompt = item["title"]
                        q_obj.difficulty = item["difficulty"]
                        q_obj.marks = item["marks"]
                        q_obj.section = sec_obj
                        q_obj.section_type = resolved_sec_code
                        q_obj.assessment_type = "CODING"
                        q_obj.category = item["category"]
                        q_obj.explanation = item["explanation"]
                        q_obj.save()

                        prog, _ = ProgrammingQuestion.objects.update_or_create(
                            question=q_obj,
                            defaults={
                                "problem_statement": item["statement"],
                                "constraints": item["constraints"],
                                "input_format": item["input_format"],
                                "output_format": item["output_format"],
                                "time_limit_seconds": item["time_limit"],
                                "memory_limit_mb": item["memory_limit"],
                                "allowed_languages": item["allowed_langs"],
                                "boilerplate_code": item["boilerplate"],
                            }
                        )
                        # Preserve historical test results by soft-retiring active cases with existing attempts
                        for existing_tc in prog.test_cases.filter(is_active=True):
                            if existing_tc.results.exists():
                                existing_tc.is_active = False
                                existing_tc.save(update_fields=["is_active"])
                            else:
                                existing_tc.delete()

                        for tc_data in item["test_cases"]:
                            ProgrammingTestCase.objects.create(
                                programming_question=prog,
                                input_text=tc_data["input_text"],
                                expected_output=tc_data["expected_output"],
                                is_public=tc_data["is_public"],
                                marks_weightage=tc_data["marks_weightage"],
                                explanation=tc_data["explanation"],
                                order=tc_data["order"],
                                is_active=True,
                            )
                        updated_count += 1
                    else: # CREATE_NEW
                        q_obj = QuestionBank.objects.create(
                            prompt=item["title"],
                            difficulty=item["difficulty"],
                            marks=item["marks"],
                            section=sec_obj,
                            section_type=resolved_sec_code,
                            assessment_type="CODING",
                            category=item["category"],
                            explanation=item["explanation"],
                            is_global=is_global,
                            option_a="N/A (Coding Question)",
                            option_b="N/A (Coding Question)",
                            option_c="N/A (Coding Question)",
                            option_d="N/A (Coding Question)",
                            correct_option="A",
                        )
                        prog = ProgrammingQuestion.objects.create(
                            question=q_obj,
                            problem_statement=item["statement"],
                            constraints=item["constraints"],
                            input_format=item["input_format"],
                            output_format=item["output_format"],
                            time_limit_seconds=item["time_limit"],
                            memory_limit_mb=item["memory_limit"],
                            allowed_languages=item["allowed_langs"],
                            boilerplate_code=item["boilerplate"],
                        )
                        for tc_data in item["test_cases"]:
                            ProgrammingTestCase.objects.create(
                                programming_question=prog,
                                input_text=tc_data["input_text"],
                                expected_output=tc_data["expected_output"],
                                is_public=tc_data["is_public"],
                                marks_weightage=tc_data["marks_weightage"],
                                explanation=tc_data["explanation"],
                                order=tc_data["order"],
                            )
                        imported_count += 1
                else:
                    q_obj = QuestionBank.objects.create(
                        prompt=item["title"],
                        difficulty=item["difficulty"],
                        marks=item["marks"],
                        section=sec_obj,
                        section_type=resolved_sec_code,
                        assessment_type="CODING",
                        category=item["category"],
                        explanation=item["explanation"],
                        is_global=is_global,
                        option_a="N/A (Coding Question)",
                        option_b="N/A (Coding Question)",
                        option_c="N/A (Coding Question)",
                        option_d="N/A (Coding Question)",
                        correct_option="A",
                    )
                    prog = ProgrammingQuestion.objects.create(
                        question=q_obj,
                        problem_statement=item["statement"],
                        constraints=item["constraints"],
                        input_format=item["input_format"],
                        output_format=item["output_format"],
                        time_limit_seconds=item["time_limit"],
                        memory_limit_mb=item["memory_limit"],
                        allowed_languages=item["allowed_langs"],
                        boilerplate_code=item["boilerplate"],
                    )
                    for tc_data in item["test_cases"]:
                        ProgrammingTestCase.objects.create(
                            programming_question=prog,
                            input_text=tc_data["input_text"],
                            expected_output=tc_data["expected_output"],
                            is_public=tc_data["is_public"],
                            marks_weightage=tc_data["marks_weightage"],
                            explanation=tc_data["explanation"],
                            order=tc_data["order"],
                        )
                    imported_count += 1

                # If target pool provided, assign question to pool
                if target_pool:
                    order_idx = target_pool.items.count() + 1
                    QuestionPoolItem.objects.get_or_create(
                        pool=target_pool,
                        question=q_obj,
                        defaults={"order": order_idx}
                    )

            # Audit log
            log_assessment_audit(
                action=AssessmentAuditLog.Action.QUESTIONS_IMPORTED,
                entity_type="QUESTION_BANK",
                entity_id=str(target_pool.id) if target_pool else "GLOBAL",
                user=request.user,
                details={
                    "mode": "JSON_BULK_IMPORT",
                    "imported_count": imported_count,
                    "updated_count": updated_count,
                    "skipped_count": skipped_count,
                    "target_pool_id": str(target_pool.id) if target_pool else None,
                }
            )

        return Response({
            "success": True,
            "message": f"Successfully processed {len(validated_items)} questions: {imported_count} imported, {updated_count} updated, {skipped_count} skipped.",
            "imported_count": imported_count,
            "updated_count": updated_count,
            "skipped_count": skipped_count,
            "target_pool": target_pool.name if target_pool else None,
        }, status=status.HTTP_201_CREATED if imported_count > 0 else status.HTTP_200_OK)


# ==============================================================================
# PHASE INFINITY EXTENSIONS: SEB, TEST RUN, CAMERA BYPASS, ADVANCED EXPORT
# ==============================================================================

class AdminAssessmentSebConfigView(APIView):
    """
    Generate and download standard Safe Exam Browser (.seb) XML configuration file.
    """
    permission_classes = [IsCSLAdminUser]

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


class AdminAssessmentTestRunView(APIView):
    """
    Launch temporary Admin Test Run in simulation mode.
    Does NOT affect candidate attempt counts, real results, or drive analytics.
    """
    permission_classes = [IsCSLAdminUser]

    def post(self, request, pk):
        assessment = get_object_or_404(Assessment, pk=pk)

        # Dedicated simulation candidate
        test_email = f"admin_test_{request.user.id}@csl.local"
        test_cand, _ = Candidate.objects.get_or_create(
            register_number=f"SIM-ADMIN-{request.user.id}",
            defaults={
                "full_name": f"Admin Test ({request.user.username})",
                "email": test_email,
                "college": "CSL System Administration",
                "is_active": True,
                "is_simulation": True,
            }
        )
        needs_save = False
        if not test_cand.is_simulation:
            test_cand.is_simulation = True
            needs_save = True
        if not test_cand.is_active:
            test_cand.is_active = True
            needs_save = True
        if needs_save:
            test_cand.save(update_fields=["is_simulation", "is_active"])

        # Clean up prior simulation attempts on this assessment to allow repeatable test runs
        AssessmentAttempt.objects.filter(
            candidate=test_cand,
            assessment=assessment,
            is_simulation=True,
        ).delete()

        try:
            attempt = start_assessment_for_candidate(
                candidate=test_cand,
                assessment=assessment,
                is_simulation=True,
            )
            token = generate_candidate_token(str(test_cand.id), str(attempt.id), is_simulation=True)

            log_assessment_audit(
                action=getattr(AssessmentAuditLog.Action, "TEST_RUN_LAUNCHED", AssessmentAuditLog.Action.CANDIDATE_REASSIGNED_NEW_ATTEMPT),
                entity_type="ASSESSMENT",
                entity_id=str(assessment.id),
                user=request.user,
                details={"simulation": True, "attempt_id": str(attempt.id)},
                is_reversible=False,
            )

            return Response({
                "success": True,
                "attempt_id": str(attempt.id),
                "assessment_id": str(assessment.id),
                "token": token,
                "is_simulation": True,
                "exam_url": f"/assessment/exam/{attempt.id}?simulation=true",
            }, status=status.HTTP_201_CREATED)
        except Exception as e:
            return Response({"detail": f"Failed to initialize Admin Test Run: {str(e)}"}, status=status.HTTP_400_BAD_REQUEST)


class AdminAssessmentSEBToggleView(APIView):
    """
    Administrative correction endpoint to toggle Safe Exam Browser (SEB) requirement on or off.
    Preserves optional SEB functionality while allowing administrators to safely correct existing assessments.
    """
    permission_classes = [IsCSLAdminUser]

    def post(self, request, pk):
        assessment = get_object_or_404(Assessment, pk=pk)
        desired_state = request.data.get("is_seb_required")
        if desired_state is None:
            assessment.is_seb_required = not assessment.is_seb_required
        else:
            assessment.is_seb_required = bool(desired_state)

        assessment.save(update_fields=["is_seb_required", "updated_at"])

        log_assessment_audit(
            action=getattr(AssessmentAuditLog.Action, "CONFIG_UPDATED", AssessmentAuditLog.Action.ASSESSMENT_UPDATED),
            entity_type="ASSESSMENT",
            entity_id=str(assessment.id),
            user=request.user,
            details={"is_seb_required": assessment.is_seb_required},
            is_reversible=True,
        )

        return Response({
            "success": True,
            "assessment_id": str(assessment.id),
            "is_seb_required": assessment.is_seb_required,
            "message": f"Safe Exam Browser (SEB) requirement is now {'ENABLED' if assessment.is_seb_required else 'DISABLED'}."
        }, status=status.HTTP_200_OK)


class AdminCameraBypassView(APIView):
    """
    Admin management for granting individual student camera-calibration bypasses.
    """
    permission_classes = [IsCSLAdminUser]

    def get(self, request):
        qs = AdminAccessGrant.objects.filter(grant_type="CAMERA_BYPASS").select_related("candidate", "assessment", "authorized_by").order_by("-created_at")
        assessment_id = request.query_params.get("assessment_id")
        if assessment_id:
            qs = qs.filter(assessment_id=assessment_id)

        data = [
            {
                "id": str(g.id),
                "candidate_id": str(g.candidate.id),
                "candidate_name": g.candidate.full_name,
                "candidate_reg_no": g.candidate.register_number,
                "candidate_college": g.candidate.college,
                "assessment_id": str(g.assessment.id),
                "assessment_title": g.assessment.title,
                "reason": g.reason,
                "authorized_by": g.authorized_by.username if g.authorized_by else "Admin",
                "is_used": g.is_used,
                "created_at": g.created_at.isoformat(),
            }
            for g in qs
        ]
        return Response(data)

    def post(self, request):
        candidate_id = request.data.get("candidate_id")
        assessment_id = request.data.get("assessment_id")
        reason = request.data.get("reason", "").strip()

        if not candidate_id or not assessment_id or not reason:
            return Response(
                {"detail": "candidate_id, assessment_id, and an administrative reason are required."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        cand = get_object_or_404(Candidate, pk=candidate_id)
        assess = get_object_or_404(Assessment, pk=assessment_id)

        grant = AdminAccessGrant.objects.create(
            candidate=cand,
            assessment=assess,
            grant_type="CAMERA_BYPASS",
            reason=reason,
            authorized_by=request.user,
        )

        log_assessment_audit(
            action=AssessmentAuditLog.Action.ACCESS_GRANTED,
            entity_type="CANDIDATE",
            entity_id=str(cand.id),
            user=request.user,
            details={"grant_type": "CAMERA_BYPASS", "assessment": assess.title, "reason": reason},
        )

        return Response({
            "success": True,
            "id": str(grant.id),
            "candidate_name": cand.full_name,
            "assessment_title": assess.title,
            "message": f"Camera calibration bypass granted for {cand.full_name}.",
        }, status=status.HTTP_201_CREATED)


class AdminAdvancedStudentExportView(APIView):
    """
    Advanced Multi-College Student Data Export supporting XLSX and CSV formats.
    Reads global XLSX appearance colors & score thresholds from AssessmentConfig,
    organizes XLSX into Overview + per-college worksheets with styled headers and
    alternating rows, while keeping CSV plain standards-compliant.
    """
    permission_classes = [IsCSLAdminUser]

    def get(self, request):
        export_format = (request.query_params.get("export_format") or request.query_params.get("format") or "xlsx").lower()
        college_id = request.query_params.get("college_id")
        drive_id = request.query_params.get("drive_id")
        assessment_id = request.query_params.get("assessment_id")
        state_filter = (request.query_params.get("state") or "").strip().upper()
        search = request.query_params.get("search", "").strip()

        from .models import default_export_score_thresholds
        config = AssessmentConfig.objects.filter(is_active=True).first()
        header_bg_hex = (
            getattr(config, "export_header_bg_color", "#1E293B") or "#1E293B"
        ).lstrip("#").upper()
        header_text_hex = (
            getattr(config, "export_header_text_color", "#FFFFFF") or "#FFFFFF"
        ).lstrip("#").upper()
        alt_row_hex = (
            getattr(config, "export_alt_row_color", "#F8FAFC") or "#F8FAFC"
        ).lstrip("#").upper()
        use_alt_rows = bool(getattr(config, "enable_alt_row_styling", True))

        configured_thresholds = getattr(config, "export_score_thresholds", None)
        thresholds = (
            configured_thresholds
            if isinstance(configured_thresholds, list) and len(configured_thresholds) > 0
            else default_export_score_thresholds()
        )
        thresholds_param = request.query_params.get("thresholds")
        if thresholds_param:
            try:
                parsed_thresholds = json.loads(thresholds_param)
                if isinstance(parsed_thresholds, list) and len(parsed_thresholds) > 0:
                    thresholds = parsed_thresholds
            except Exception:
                pass

        # Fetch candidate attempts, strictly isolating simulation test runs
        attempts_qs = (
            AssessmentAttempt.objects.filter(
                is_simulation=False,
                candidate__is_simulation=False,
            )
            .select_related(
                "candidate",
                "candidate__college_ref",
                "candidate__department_ref",
                "candidate__section_ref",
                "assessment",
            )
            .prefetch_related("candidate__drive_registrations__drive")
            .order_by("candidate__college", "-created_at")
        )

        if college_id:
            attempts_qs = attempts_qs.filter(candidate__college_ref_id=college_id)
        if assessment_id:
            attempts_qs = attempts_qs.filter(assessment_id=assessment_id)
        if drive_id:
            attempts_qs = attempts_qs.filter(candidate__drive_registrations__drive_id=drive_id)
        if state_filter:
            if state_filter == "FLAGGED":
                attempts_qs = attempts_qs.filter(Q(is_flagged=True) | Q(state=AssessmentAttempt.State.FLAGGED_FOR_REVIEW))
            else:
                attempts_qs = attempts_qs.filter(state=state_filter)
        if search:
            attempts_qs = attempts_qs.filter(
                Q(candidate__full_name__icontains=search)
                | Q(candidate__register_number__icontains=search)
                | Q(candidate__email__icontains=search)
                | Q(candidate__college__icontains=search)
            )
        attempts_qs = attempts_qs.distinct()

        headers = [
            "Student Name",
            "Registration Number",
            "Email",
            "College",
            "Department",
            "Section",
            "Drive",
            "Assessment",
            "Registration Status",
            "Registration Timestamp",
            "Assessment Start Timestamp",
            "Submission Timestamp",
            "Marks Obtained",
            "Maximum Marks",
            "Percentage",
            "Result Status",
        ]

        def get_threshold_color(pct):
            for t in thresholds:
                if float(t.get("min", 0)) <= pct <= float(t.get("max", 100)):
                    return str(t.get("color", "FFFFFF")).lstrip("#").upper()
            return "FFFFFF"

        def sanitize_csv(val):
            s = str(val or "").strip()
            if s and s[0] in ("=", "+", "-", "@"):
                return f"'{s}"
            return s

        if export_format == "csv":
            response = HttpResponse(content_type="text/csv; charset=utf-8")
            response["Content-Disposition"] = 'attachment; filename="csl_student_export.csv"'
            writer = csv.writer(response)
            writer.writerow(headers)

            for att in attempts_qs:
                cand = att.candidate
                college_label = cand.college_ref.name if cand.college_ref else (cand.college or "")
                dept_label = cand.department_ref.name if cand.department_ref else (cand.department or "")
                section_label = cand.section_ref.name if cand.section_ref else ""
                d_name = cand.drive_registrations.first().drive.name if cand.drive_registrations.exists() else "Standalone"
                reg_time = cand.created_at.strftime("%Y-%m-%d %H:%M:%S") if cand.created_at else "N/A"
                start_time = att.started_at.strftime("%Y-%m-%d %H:%M:%S") if att.started_at else "Not Started"
                sub_time = att.submitted_at.strftime("%Y-%m-%d %H:%M:%S") if att.submitted_at else "In Progress"
                writer.writerow([
                    sanitize_csv(cand.full_name),
                    sanitize_csv(cand.register_number),
                    sanitize_csv(cand.email),
                    sanitize_csv(college_label),
                    sanitize_csv(dept_label),
                    sanitize_csv(section_label),
                    sanitize_csv(d_name),
                    sanitize_csv(att.assessment.title if att.assessment else "General"),
                    "REGISTERED",
                    reg_time,
                    start_time,
                    sub_time,
                    att.total_score,
                    att.snapshot_total_marks,
                    f"{(att.percentage or 0.0):.1f}%",
                    att.state,
                ])
            return response

        # XLSX Multi-College Workbook
        wb = openpyxl.Workbook()
        wb.remove(wb.active)  # Remove default sheet

        by_college = defaultdict(list)
        all_attempts = []
        for att in attempts_qs:
            c_name = (att.candidate.college_ref.name if att.candidate.college_ref else att.candidate.college) or "General Institution"
            by_college[c_name].append(att)
            all_attempts.append(att)

        header_font = Font(name="Arial", size=11, bold=True, color=header_text_hex)
        header_fill = PatternFill(start_color=header_bg_hex, end_color=header_bg_hex, fill_type="solid")
        alt_fill = PatternFill(start_color=alt_row_hex, end_color=alt_row_hex, fill_type="solid")
        cell_font = Font(name="Arial", size=10)
        border_thin = Border(
            left=Side(style="thin", color="E2E8F0"),
            right=Side(style="thin", color="E2E8F0"),
            top=Side(style="thin", color="E2E8F0"),
            bottom=Side(style="thin", color="E2E8F0"),
        )

        def write_sheet(ws, attempt_list):
            ws.append(headers)
            for col_idx in range(1, len(headers) + 1):
                cell = ws.cell(row=1, column=col_idx)
                cell.font = header_font
                cell.fill = header_fill
                cell.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)

            ws.row_dimensions[1].height = 28

            marks_col_idx = headers.index("Marks Obtained") + 1
            max_marks_col_idx = headers.index("Maximum Marks") + 1
            pct_col_idx = headers.index("Percentage") + 1
            status_col_idx = headers.index("Result Status") + 1

            for row_idx, att in enumerate(attempt_list, start=2):
                cand = att.candidate
                college_label = cand.college_ref.name if cand.college_ref else (cand.college or "")
                dept_label = cand.department_ref.name if cand.department_ref else (cand.department or "")
                section_label = cand.section_ref.name if cand.section_ref else ""
                d_name = cand.drive_registrations.first().drive.name if cand.drive_registrations.exists() else "Standalone"
                reg_time = cand.created_at.strftime("%Y-%m-%d %H:%M:%S") if cand.created_at else "N/A"
                start_time = att.started_at.strftime("%Y-%m-%d %H:%M:%S") if att.started_at else "Not Started"
                sub_time = att.submitted_at.strftime("%Y-%m-%d %H:%M:%S") if att.submitted_at else "In Progress"
                pct = float(att.percentage or 0.0)

                row_values = [
                    cand.full_name,
                    cand.register_number,
                    cand.email,
                    college_label,
                    dept_label,
                    section_label,
                    d_name,
                    att.assessment.title if att.assessment else "General",
                    "REGISTERED",
                    reg_time,
                    start_time,
                    sub_time,
                    att.total_score,
                    att.snapshot_total_marks,
                    pct / 100.0,
                    att.state,
                ]
                ws.append(row_values)

                color_hex = get_threshold_color(pct)
                pct_fill = PatternFill(start_color=color_hex, end_color=color_hex, fill_type="solid")
                is_even_data_row = use_alt_rows and ((row_idx - 2) % 2 == 1)

                for col_idx in range(1, len(headers) + 1):
                    c = ws.cell(row=row_idx, column=col_idx)
                    c.font = cell_font
                    c.border = border_thin
                    c.alignment = Alignment(vertical="center")

                    if is_even_data_row:
                        c.fill = alt_fill

                    if col_idx == pct_col_idx:
                        c.number_format = "0.0%"
                        c.fill = pct_fill
                        c.alignment = Alignment(horizontal="right", vertical="center")
                    elif col_idx == status_col_idx:
                        c.fill = pct_fill
                        c.alignment = Alignment(horizontal="center", vertical="center")
                    elif col_idx in (marks_col_idx, max_marks_col_idx):
                        c.alignment = Alignment(horizontal="right", vertical="center")

                ws.row_dimensions[row_idx].height = 20

            # Enable Excel AutoFilter & Auto column widths
            if ws.max_row >= 1:
                ws.auto_filter.ref = ws.dimensions
            for col in ws.columns:
                max_len = max(len(str(cell.value or "")) for cell in col)
                col_letter = get_column_letter(col[0].column)
                ws.column_dimensions[col_letter].width = max(max_len + 4, 12)

        # 1. First Sheet: All Colleges Overview
        ws_all = wb.create_sheet(title="All Colleges Overview")
        write_sheet(ws_all, all_attempts)

        # 2. Individual College Sheets
        for col_name, att_list in by_college.items():
            # Clean sheet name to max 31 chars and valid excel chars
            clean_name = re.sub(r"[\/*?:[\]]", "", col_name)[:30] or "College"
            # Ensure unique title
            sheet_title = clean_name
            counter = 1
            while sheet_title in wb.sheetnames:
                sheet_title = f"{clean_name[:26]}_{counter}"
                counter += 1

            ws_col = wb.create_sheet(title=sheet_title)
            write_sheet(ws_col, att_list)

        output = io.BytesIO()
        wb.save(output)
        output.seek(0)

        response = HttpResponse(
            output.getvalue(),
            content_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        )
        response["Content-Disposition"] = 'attachment; filename="csl_student_advanced_export.xlsx"'
        return response


# =============================================================================
# CSL SENTINEL PROCTORING ADMIN VIEWS
# =============================================================================

class AdminProctoringSessionsListView(APIView):
    """
    Lists and filters proctoring sessions for the CSL Sentinel Admin Dashboard.
    Strictly excludes simulation/admin test run sessions from candidate metrics by default.
    """
    permission_classes = [IsCSLAdminUser]

    def get(self, request):
        qs = (
            ProctoringSession.objects.select_related("student", "student__college_ref", "assessment", "assessment_session")
            .prefetch_related("events", "evidences")
            .order_by("-created_at")
        )
        include_simulations = str(request.query_params.get("include_simulations", "")).lower() in ("true", "1")
        if not include_simulations:
            qs = qs.filter(
                is_simulation=False,
                assessment_session__is_simulation=False,
                student__is_simulation=False,
            )

        assessment_id = request.query_params.get("assessment_id")
        if assessment_id:
            qs = qs.filter(assessment_id=assessment_id)

        session_status = request.query_params.get("status")
        if session_status:
            qs = qs.filter(status=session_status)

        review_status = request.query_params.get("review_status")
        if review_status:
            qs = qs.filter(review_status=review_status)

        risk_level = request.query_params.get("risk_level")
        if risk_level:
            qs = qs.filter(risk_level=risk_level)

        flagged_only = request.query_params.get("flagged")
        if flagged_only in ("true", "1", "True"):
            qs = qs.filter(Q(risk_level__in=["HIGH", "CRITICAL"]) | Q(review_status="NEEDS_REVIEW"))

        search = request.query_params.get("search", "").strip()
        if search:
            qs = qs.filter(
                Q(student__full_name__icontains=search)
                | Q(student__email__icontains=search)
                | Q(student__register_number__icontains=search)
                | Q(assessment__title__icontains=search)
                | Q(assessment__code__icontains=search)
            )

        if request.query_params.get("page"):
            page_obj, meta = _paginate_queryset(request, qs, default_page_size=25)
            serializer = AdminProctoringSessionListSerializer(page_obj.object_list, many=True)
            return Response({**meta, "results": serializer.data}, status=status.HTTP_200_OK)

        serializer = AdminProctoringSessionListSerializer(qs, many=True)
        return Response(serializer.data, status=status.HTTP_200_OK)


class AdminProctoringSessionDetailView(APIView):
    """
    Detailed audit dossier for a single proctoring session, including
    calibration data, chronological event timeline, snapshot evidence, and risk breakdown.
    """
    permission_classes = [IsCSLAdminUser]

    def get(self, request, session_id):
        qs = ProctoringSession.objects.select_related(
            "student", "student__college_ref", "assessment", "assessment_session", "reviewed_by"
        )
        include_simulations = str(request.query_params.get("include_simulations", "")).lower() in ("true", "1")
        if not include_simulations:
            qs = qs.filter(
                is_simulation=False,
                assessment_session__is_simulation=False,
                student__is_simulation=False,
            )
        session = get_object_or_404(qs, id=session_id)
        serializer = AdminProctoringSessionDetailSerializer(session)
        return Response(serializer.data, status=status.HTTP_200_OK)


class AdminProctoringSessionReviewView(APIView):
    """
    Allows administrators to record manual review decisions (CLEARED, NEEDS_REVIEW, CONFIRMED_VIOLATION)
    with audit logging.
    """
    permission_classes = [IsCSLAdminUser]

    def post(self, request, session_id):
        session = get_object_or_404(ProctoringSession, id=session_id)
        serializer = AdminProctoringReviewActionSerializer(data=request.data)
        if not serializer.is_valid():
            return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)

        rev_status = serializer.validated_data["review_status"]
        notes = serializer.validated_data.get("review_notes", "").strip()

        with transaction.atomic():
            session.review_status = rev_status
            session.review_notes = notes
            session.reviewed_by = request.user
            session.reviewed_at = timezone.now()
            session.save(update_fields=["review_status", "review_notes", "reviewed_by", "reviewed_at", "updated_at"])

            # Also update attempt flag state if confirmed violation or cleared
            attempt = session.assessment_session
            if rev_status == ProctoringSession.ReviewStatus.CONFIRMED_VIOLATION:
                attempt.is_flagged = True
                attempt.flag_reason = f"PROCTORING_VIOLATION_CONFIRMED: {notes}"
                attempt.save(update_fields=["is_flagged", "flag_reason", "updated_at"])
            elif rev_status == ProctoringSession.ReviewStatus.CLEARED:
                if attempt.is_flagged and "PROCTORING" in attempt.flag_reason:
                    attempt.is_flagged = False
                    attempt.flag_reason = ""
                    attempt.save(update_fields=["is_flagged", "flag_reason", "updated_at"])

            AssessmentAuditLog.objects.create(
                action=AssessmentAuditLog.Action.PROCTORING_SESSION_REVIEWED,
                entity_type="PROCTORING_SESSION",
                entity_id=str(session.id),
                performed_by=request.user,
                performed_by_name=getattr(request.user, "username", "Admin"),
                details={
                    "proctoring_session_id": str(session.id),
                    "attempt_id": str(attempt.id),
                    "candidate_id": str(session.student_id),
                    "review_status": rev_status,
                    "review_notes": notes,
                },
            )

        return Response({
            "success": True,
            "session_id": str(session.id),
            "review_status": session.review_status,
            "reviewed_at": session.reviewed_at,
        }, status=status.HTTP_200_OK)


class AdminProctoringEvidenceView(APIView):
    """
    Secure endpoint streaming snapshot evidence image directly to authenticated administrators.
    """
    permission_classes = [IsCSLAdminUser]

    def get(self, request, evidence_id):
        evidence = get_object_or_404(ProctoringEvidence, id=evidence_id)
        raw_bytes = ProctoringEvidenceStorageService.get_snapshot_bytes(
            storage_path=evidence.storage_path,
            storage_type=evidence.storage_type,
        )
        if not raw_bytes:
            return Response({"detail": "Snapshot file not found on storage backend."}, status=status.HTTP_404_NOT_FOUND)

        response = HttpResponse(raw_bytes, content_type="image/jpeg")
        response["Content-Disposition"] = f'inline; filename="evidence_{evidence.id}.jpg"'
        return response


class AdminProctoringIncidentTimelineView(APIView):
    """
    Aggregated incident timeline across ProctoringEvents for CSL Sentinel Auditing.
    Filterable by candidate search/id, assessment_id, attempt_id, event_type,
    severity, review_status, and auto_submitted_only.
    """
    permission_classes = [IsCSLAdminUser]

    def get(self, request):
        from .models import ProctoringEvent

        qs = ProctoringEvent.objects.select_related(
            "proctoring_session",
            "proctoring_session__student",
            "proctoring_session__assessment",
            "proctoring_session__assessment_session",
            "reviewed_by",
        ).order_by("-created_at")

        candidate_search = (request.query_params.get("search") or "").strip()
        assessment_id = (request.query_params.get("assessment_id") or "").strip()
        attempt_id = (request.query_params.get("attempt_id") or "").strip()
        event_type = (request.query_params.get("event_type") or "").strip()
        severity = (request.query_params.get("severity") or "").strip()
        review_status = (request.query_params.get("review_status") or "").strip()
        auto_submitted_only = (request.query_params.get("auto_submitted_only") or "").strip().lower() == "true"

        if candidate_search:
            qs = qs.filter(
                Q(proctoring_session__student__full_name__icontains=candidate_search)
                | Q(proctoring_session__student__email__icontains=candidate_search)
                | Q(proctoring_session__student__register_number__icontains=candidate_search)
                | Q(proctoring_session__assessment_session__id__icontains=candidate_search)
            )
        if assessment_id:
            qs = qs.filter(proctoring_session__assessment_id=assessment_id)
        if attempt_id:
            qs = qs.filter(proctoring_session__assessment_session_id=attempt_id)
        if event_type:
            qs = qs.filter(event_type=event_type)
        if severity:
            qs = qs.filter(severity=severity)
        if review_status:
            qs = qs.filter(review_status=review_status)
        if auto_submitted_only:
            qs = qs.filter(
                Q(auto_action_taken__isnull=False) & ~Q(auto_action_taken="")
                | Q(proctoring_session__assessment_session__state=AssessmentAttempt.State.AUTO_SUBMITTED)
            )

        page_param = request.query_params.get("page")
        page_meta = None
        if page_param:
            page_obj, page_meta = _paginate_queryset(request, qs, default_page_size=25)
            events = list(page_obj.object_list)
        else:
            events = list(qs[:250])

        # Compute occurrence counts per (session, event_type) in a single grouped query
        session_ids = {ev.proctoring_session_id for ev in events}
        counts_map = {}
        if session_ids:
            grouped = (
                ProctoringEvent.objects.filter(proctoring_session_id__in=session_ids)
                .values("proctoring_session_id", "event_type")
                .annotate(total=Count("id"))
            )
            for g in grouped:
                counts_map[(g["proctoring_session_id"], g["event_type"])] = g["total"]

        items = []
        for ev in events:
            sess = ev.proctoring_session
            cand = sess.student
            ass = sess.assessment
            att = sess.assessment_session
            items.append({
                "id": ev.id,
                "proctoring_session_id": str(sess.id),
                "attempt_id": str(att.id) if att else None,
                "attempt_state": att.state if att else None,
                "candidate_id": str(cand.id) if cand else None,
                "candidate_name": cand.full_name if cand else "—",
                "candidate_email": cand.email if cand else "—",
                "register_number": cand.register_number if cand else "—",
                "assessment_id": str(ass.id) if ass else None,
                "assessment_title": ass.title if ass else "Platform Assessment",
                "assessment_code": ass.code if ass else "—",
                "event_type": ev.event_type,
                "severity": ev.severity,
                "timestamp": ev.timestamp,
                "created_at": ev.created_at,
                "metadata": ev.metadata or {},
                "occurrence_count": counts_map.get((ev.proctoring_session_id, ev.event_type), 1),
                "auto_action_taken": ev.auto_action_taken or "",
                "auto_submitted_reason": (att.auto_submitted_reason or att.flag_reason) if att else "",
                "review_status": ev.review_status,
                "reviewed_by_name": getattr(ev.reviewed_by, "username", None),
                "reviewed_at": ev.reviewed_at,
            })

        if page_meta is not None:
            return Response({**page_meta, "results": items, "incidents": items}, status=status.HTTP_200_OK)
        return Response({"incidents": items, "count": len(items)}, status=status.HTTP_200_OK)


class AdminProctoringIncidentReviewView(APIView):
    """
    Allows admin to mark an individual proctoring incident PENDING / ACKNOWLEDGED / CLEARED / CONFIRMED.
    """
    permission_classes = [IsCSLAdminUser]

    def post(self, request, event_id):
        from .models import ProctoringEvent

        ev = get_object_or_404(ProctoringEvent, id=event_id)
        next_status = (request.data.get("review_status") or "").strip().upper()
        valid = {choice[0] for choice in ProctoringEvent.ReviewStatus.choices}
        if next_status not in valid:
            return Response({"detail": f"Invalid review_status. Allowed: {sorted(valid)}"}, status=status.HTTP_400_BAD_REQUEST)

        ev.review_status = next_status
        ev.reviewed_by = request.user
        ev.reviewed_at = timezone.now()
        ev.save(update_fields=["review_status", "reviewed_by", "reviewed_at"])
        return Response({
            "success": True,
            "id": ev.id,
            "review_status": ev.review_status,
            "reviewed_by_name": getattr(request.user, "username", None),
            "reviewed_at": ev.reviewed_at,
        }, status=status.HTTP_200_OK)

