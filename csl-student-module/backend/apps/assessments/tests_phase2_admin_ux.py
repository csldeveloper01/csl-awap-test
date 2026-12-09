from django.contrib.auth import get_user_model
from django.core.cache import cache
from django.test import TestCase
from rest_framework.test import APIClient

from apps.assessments.models import (
    Assessment,
    AssessmentAttempt,
    Candidate,
    College,
    Department,
    IntegrityEvent,
    ProctoringEvent,
    ProctoringSession,
)


class Phase2AdminUXBackendTests(TestCase):
    def setUp(self):
        User = get_user_model()
        self.admin_user = User.objects.create_superuser(
            username="phase2_admin",
            email="phase2_admin@csl.local",
            password="StrongAdminPassword123!",
        )
        self.admin_client = APIClient()
        self.admin_client.force_authenticate(user=self.admin_user)
        self.public_client = APIClient()

        self.ready_college = College.objects.create(
            name="Ready Institute",
            code="READY01",
            is_active=True,
        )
        self.ready_dept = Department.objects.create(
            college=self.ready_college,
            name="Computer Science",
            code="CSE",
            is_active=True,
        )

        self.empty_college = College.objects.create(
            name="Empty Setup College",
            code="EMPTY01",
            is_active=True,
        )

        self.inactive_dept_college = College.objects.create(
            name="Inactive Dept College",
            code="INACT01",
            is_active=True,
        )
        Department.objects.create(
            college=self.inactive_dept_college,
            name="Disabled Dept",
            code="DIS",
            is_active=False,
        )

    def test_candidate_server_side_pagination_and_latest_max_marks(self):
        a20 = Assessment.objects.create(
            title="Python 20 Marks",
            code="PY20",
            total_marks=20,
            duration_minutes=30,
        )
        a100 = Assessment.objects.create(
            title="Java 100 Marks",
            code="JV100",
            total_marks=100,
            duration_minutes=60,
        )

        # Create 15 candidates; c1 -> latest a20 (18/20), c2 -> latest a100 (78/100)
        candidates = []
        for i in range(15):
            cand = Candidate.objects.create(
                full_name=f"Candidate {i:02d}",
                register_number=f"REG2026_{i:03d}",
                email=f"cand{i:02d}@test.edu",
                college=self.ready_college.name,
                college_ref=self.ready_college,
                department=self.ready_dept.name,
                department_ref=self.ready_dept,
                year_of_study="3rd Year",
                phone_number=f"98765432{i:02d}",
            )
            candidates.append(cand)

        # Candidate 0: older attempt on 100-mark assessment, latest attempt on 20-mark assessment
        AssessmentAttempt.objects.create(
            candidate=candidates[0],
            assessment=a100,
            snapshot_total_marks=100,
            total_score=55,
            state=AssessmentAttempt.State.SUBMITTED,
        )
        AssessmentAttempt.objects.create(
            candidate=candidates[0],
            assessment=a20,
            snapshot_total_marks=20,
            total_score=18,
            state=AssessmentAttempt.State.SUBMITTED,
        )

        # Candidate 1: latest attempt on 100-mark assessment
        AssessmentAttempt.objects.create(
            candidate=candidates[1],
            assessment=a100,
            snapshot_total_marks=100,
            total_score=78,
            state=AssessmentAttempt.State.SUBMITTED,
        )

        url = "/api/csl-admin/candidates/"
        res_p1 = self.admin_client.get(url, {"page": 1, "page_size": 10})
        self.assertEqual(res_p1.status_code, 200)
        self.assertEqual(res_p1.data["count"], 15)
        self.assertEqual(res_p1.data["num_pages"], 2)
        self.assertEqual(res_p1.data["current_page"], 1)
        self.assertIsNotNone(res_p1.data["next"])
        self.assertIsNone(res_p1.data["previous"])
        self.assertEqual(len(res_p1.data["results"]), 10)

        res_p2 = self.admin_client.get(url, {"page": 2, "page_size": 10})
        self.assertEqual(res_p2.status_code, 200)
        self.assertEqual(len(res_p2.data["results"]), 5)
        self.assertIsNone(res_p2.data["next"])
        self.assertIsNotNone(res_p2.data["previous"])

        # Search for Candidate 00 and verify latest_score & latest_max_marks = 18 / 20
        res_c0 = self.admin_client.get(url, {"page": 1, "page_size": 10, "search": "REG2026_000"})
        self.assertEqual(res_c0.status_code, 200)
        self.assertEqual(res_c0.data["count"], 1)
        self.assertEqual(res_c0.data["results"][0]["latest_score"], 18)
        self.assertEqual(res_c0.data["results"][0]["latest_max_marks"], 20)

        # Search for Candidate 01 and verify latest_score & latest_max_marks = 78 / 100
        res_c1 = self.admin_client.get(url, {"page": 1, "page_size": 10, "search": "REG2026_001"})
        self.assertEqual(res_c1.status_code, 200)
        self.assertEqual(res_c1.data["results"][0]["latest_score"], 78)
        self.assertEqual(res_c1.data["results"][0]["latest_max_marks"], 100)

    def test_college_requires_active_department_for_participation(self):
        cache.clear()
        # 1. Public student college dropdown excludes empty & inactive-dept colleges
        colleges_res = self.public_client.get("/api/assessment/colleges/")
        self.assertEqual(colleges_res.status_code, 200)
        returned_ids = {c["id"] for c in colleges_res.data}
        self.assertIn(self.ready_college.id, returned_ids)
        self.assertNotIn(self.empty_college.id, returned_ids)
        self.assertNotIn(self.inactive_dept_college.id, returned_ids)

        # 2. Student registration rejects college without active departments
        reg_url = "/api/assessment/register/"
        bad_reg = self.public_client.post(
            reg_url,
            {
                "full_name": "Test Blocked Student",
                "register_number": "BLOCK001",
                "email": "block001@test.edu",
                "college_id": self.empty_college.id,
                "year_of_study": "3rd Year",
                "phone_number": "9876543210",
            },
            format="json",
        )
        self.assertEqual(bad_reg.status_code, 400)

        # 3. Student registration rejects college with only inactive departments
        bad_reg_inact = self.public_client.post(
            reg_url,
            {
                "full_name": "Test Blocked Inactive",
                "register_number": "BLOCK002",
                "email": "block002@test.edu",
                "college_id": self.inactive_dept_college.id,
                "year_of_study": "3rd Year",
                "phone_number": "9876543211",
            },
            format="json",
        )
        self.assertEqual(bad_reg_inact.status_code, 400)

        # 4. Admin college import rejects unready college
        import_res = self.admin_client.post(
            f"/api/csl-admin/colleges/{self.empty_college.id}/import-candidates/",
            {"csv_content": "full_name,register_number,email,phone_number\nA,R1,a@b.com,9999999999"},
            format="json",
        )
        self.assertEqual(import_res.status_code, 400)

        # 5. Admin assessment college assignment rejects unready college
        assessment = Assessment.objects.create(title="Assign Test", code="ASGN1", total_marks=50)
        assign_res = self.admin_client.post(
            f"/api/csl-admin/assessments/{assessment.id}/assign-colleges/",
            {"college_ids": [self.empty_college.id]},
            format="json",
        )
        self.assertEqual(assign_res.status_code, 400)

        # 6. Admin list exposes active_departments_count and is_ready
        admin_col_res = self.admin_client.get("/api/csl-admin/colleges/")
        self.assertEqual(admin_col_res.status_code, 200)
        by_id = {c["id"]: c for c in admin_col_res.data}
        self.assertTrue(by_id[self.ready_college.id]["is_ready"])
        self.assertEqual(by_id[self.ready_college.id]["active_departments_count"], 1)
        self.assertFalse(by_id[self.empty_college.id]["is_ready"])
        self.assertEqual(by_id[self.empty_college.id]["active_departments_count"], 0)
        self.assertFalse(by_id[self.inactive_dept_college.id]["is_ready"])

        # 7. Creating first active department automatically enables the college
        new_dept = Department.objects.create(
            college=self.empty_college,
            name="Information Technology",
            code="IT",
            is_active=True,
        )
        colleges_after = self.public_client.get("/api/assessment/colleges/")
        self.assertIn(self.empty_college.id, {c["id"] for c in colleges_after.data})

        ok_reg = self.public_client.post(
            reg_url,
            {
                "full_name": "Enabled Student",
                "register_number": "ENABLE001",
                "email": "enable001@test.edu",
                "college_id": self.empty_college.id,
                "department_id": new_dept.id,
                "year_of_study": "3rd Year",
                "phone_number": "9876543212",
            },
            format="json",
        )
        self.assertEqual(ok_reg.status_code, 201)

    def test_admin_monitoring_endpoints_server_side_pagination(self):
        assessment = Assessment.objects.create(
            title="Paginated Sentinel Assessment",
            code="PAG2026",
            total_marks=50,
            duration_minutes=45,
        )
        attempts = []
        for i in range(12):
            cand = Candidate.objects.create(
                full_name=f"Monitor Student {i:02d}",
                register_number=f"MON2026_{i:03d}",
                email=f"mon{i:02d}@test.edu",
                college=self.ready_college.name,
                college_ref=self.ready_college,
                department=self.ready_dept.name,
                department_ref=self.ready_dept,
                year_of_study="3rd Year",
                phone_number=f"99887766{i:02d}",
            )
            state = (
                AssessmentAttempt.State.IN_PROGRESS
                if i < 6
                else AssessmentAttempt.State.SUBMITTED
            )
            attempt = AssessmentAttempt.objects.create(
                candidate=cand,
                assessment=assessment,
                snapshot_total_marks=50,
                total_score=40 if state == AssessmentAttempt.State.SUBMITTED else 0,
                state=state,
            )
            attempts.append(attempt)

            IntegrityEvent.objects.create(
                attempt=attempt,
                event_type=IntegrityEvent.EventType.TAB_HIDDEN,
                event_id=f"ie-{i}",
            )
            proc_session = ProctoringSession.objects.create(
                assessment_session=attempt,
                student=cand,
                assessment=assessment,
                status=ProctoringSession.SessionStatus.ACTIVE,
            )
            ProctoringEvent.objects.create(
                proctoring_session=proc_session,
                event_type=ProctoringEvent.EventType.TAB_SWITCHED,
                severity=ProctoringEvent.Severity.WARNING,
                event_id=f"pe-{i}",
            )

        # 1. Live attempts pagination
        live_p1 = self.admin_client.get(
            "/api/csl-admin/attempts/live/", {"page": 1, "page_size": 10}
        )
        self.assertEqual(live_p1.status_code, 200)
        self.assertEqual(live_p1.data["count"], 12)
        self.assertEqual(live_p1.data["num_pages"], 2)
        self.assertEqual(len(live_p1.data["results"]), 10)
        live_p2 = self.admin_client.get(
            "/api/csl-admin/attempts/live/", {"page": 2, "page_size": 10}
        )
        self.assertEqual(live_p2.status_code, 200)
        self.assertEqual(len(live_p2.data["results"]), 2)

        # 2. Results pagination (only submitted/evaluated attempts)
        res_p1 = self.admin_client.get(
            "/api/csl-admin/results/", {"page": 1, "page_size": 4}
        )
        self.assertEqual(res_p1.status_code, 200)
        self.assertEqual(res_p1.data["count"], 6)
        self.assertEqual(res_p1.data["num_pages"], 2)
        self.assertEqual(len(res_p1.data["results"]), 4)

        # 3. Integrity events pagination
        ie_p1 = self.admin_client.get(
            "/api/csl-admin/integrity-events/", {"page": 1, "page_size": 10}
        )
        self.assertEqual(ie_p1.status_code, 200)
        self.assertEqual(ie_p1.data["count"], 12)
        self.assertEqual(len(ie_p1.data["results"]), 10)

        # 4. Proctoring sessions pagination
        ps_p1 = self.admin_client.get(
            "/api/csl-admin/proctoring/sessions/", {"page": 1, "page_size": 10}
        )
        self.assertEqual(ps_p1.status_code, 200)
        self.assertEqual(ps_p1.data["count"], 12)
        self.assertEqual(len(ps_p1.data["results"]), 10)

        # 5. Proctoring incident timeline pagination
        pi_p1 = self.admin_client.get(
            "/api/csl-admin/proctoring/incidents/", {"page": 1, "page_size": 10}
        )
        self.assertEqual(pi_p1.status_code, 200)
        self.assertEqual(pi_p1.data["count"], 12)
        self.assertEqual(len(pi_p1.data["results"]), 10)

