import os
from unittest.mock import patch

from django.core.cache import cache
from django.test import override_settings
from rest_framework import status
from rest_framework.test import APIClient, APITestCase

from apps.assessments.models import (
    Assessment,
    AssessmentAttempt,
    AssessmentConfig,
    AssessmentSection,
    AttemptQuestionSnapshot,
    Candidate,
    College,
    CollegeSection,
    Department,
    ProctoringSession,
    QuestionBank,
)
from apps.assessments.throttles import _client_ident
from apps.assessments.tokens import generate_candidate_token


class PerformanceAndNatHardeningTests(APITestCase):
    def setUp(self):
        cache.clear()
        self.cfg = AssessmentConfig.objects.create(
            title="Hardening Test Config",
            duration_minutes=60,
            total_marks=10,
            aptitude_count=2,
            coding_count=0,
            max_tab_switches_warning=2,
            auto_submit_on_tab_limit=True,
            is_active=True,
        )
        self.college = College.objects.create(
            name="NAT Campus Institute",
            code="NAT01",
            location="Coimbatore",
            is_active=True,
            is_verified=True,
        )
        self.dept = Department.objects.create(
            college=self.college,
            name="Computer Science",
            code="CSE",
            is_active=True,
        )
        self.section = CollegeSection.objects.create(
            department=self.dept,
            name="Section A",
            is_active=True,
        )
        self.sec_apt, _ = AssessmentSection.objects.get_or_create(
            code="APTITUDE", defaults={"name": "Aptitude", "order": 1}
        )
        self.q1 = QuestionBank.objects.create(
            section=self.sec_apt,
            section_type="APTITUDE",
            prompt="1 + 1 = ?",
            option_a="2",
            option_b="3",
            option_c="4",
            option_d="5",
            correct_option="A",
            is_active=True,
        )
        self.q2 = QuestionBank.objects.create(
            section=self.sec_apt,
            section_type="APTITUDE",
            prompt="2 + 2 = ?",
            option_a="3",
            option_b="4",
            option_c="5",
            option_d="6",
            correct_option="B",
            is_active=True,
        )
        self.assessment = Assessment.objects.create(
            code="NAT-TEST-01",
            title="NAT Hardening Track",
            status=Assessment.Status.OPEN,
            delivery_mode=Assessment.DeliveryMode.MCQ,
            duration_minutes=60,
            total_marks=2,
            max_tab_switches_warning=2,
            auto_submit_on_tab_limit=True,
        )
        self.assessment.eligible_colleges.add(self.college)
        self.candidate = Candidate.objects.create(
            full_name="Test Candidate",
            register_number="NAT0001",
            college=self.college.name,
            college_ref=self.college,
            department=self.dept.name,
            department_ref=self.dept,
            section_ref=self.section,
            email="nat0001@campus.edu",
            year_of_study="3rd Year",
            phone_number="9876543210",
            is_active=True,
        )
        self.token = generate_candidate_token(str(self.candidate.id))
        self.auth_headers = {"HTTP_AUTHORIZATION": f"Bearer {self.token}"}

    def tearDown(self):
        cache.clear()

    def test_heartbeat_respects_all_terminal_states_including_auto_submitted(self):
        for terminal_state in (
            AssessmentAttempt.State.AUTO_SUBMITTED,
            AssessmentAttempt.State.ABANDONED,
            AssessmentAttempt.State.REVOKED,
        ):
            att = AssessmentAttempt.objects.create(
                candidate=self.candidate,
                assessment=self.assessment,
                config=self.cfg,
                state=terminal_state,
            )
            res = self.client.post(
                f"/api/assessment/attempts/{att.id}/heartbeat/",
                {},
                format="json",
                **self.auth_headers,
            )
            self.assertEqual(res.status_code, status.HTTP_200_OK)
            self.assertEqual(res.data["status"], "finalized")
            self.assertEqual(res.data["state"], terminal_state)
            att.refresh_from_db()
            self.assertIsNone(att.last_heartbeat)

    def test_proctoring_violation_select_for_update_with_nullable_fk_on_postgres(self):
        # Assessment=None and Config=None exercises LEFT OUTER JOIN under PostgreSQL select_for_update(of=('self',))
        att = AssessmentAttempt.objects.create(
            candidate=self.candidate,
            assessment=None,
            config=None,
            state=AssessmentAttempt.State.IN_PROGRESS,
        )
        AttemptQuestionSnapshot.objects.create(
            attempt=att,
            question=self.q1,
            question_order=1,
            prompt=self.q1.prompt,
            option_a_text=self.q1.option_a,
            option_b_text=self.q1.option_b,
            option_c_text=self.q1.option_c,
            option_d_text=self.q1.option_d,
            correct_option_key="A",
            selected_option="A",
            section_type="APTITUDE",
        )
        sess = ProctoringSession.objects.create(
            assessment_session=att,
            student=self.candidate,
        )
        for idx in range(1, 4):
            r = self.client.post(
                f"/api/assessment/proctoring/{sess.id}/events/",
                {
                    "event_type": "TAB_SWITCHED",
                    "severity": "WARNING",
                    "event_id": f"tab_pg_{idx}",
                },
                format="json",
                **self.auth_headers,
            )
            self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
        att.refresh_from_db()
        self.assertEqual(att.state, AssessmentAttempt.State.FLAGGED_FOR_REVIEW)
        self.assertTrue(att.is_flagged)

    def test_sync_answers_bulk_update_persists_all_items(self):
        att = AssessmentAttempt.objects.create(
            candidate=self.candidate,
            assessment=self.assessment,
            config=self.cfg,
            state=AssessmentAttempt.State.IN_PROGRESS,
        )
        AttemptQuestionSnapshot.objects.create(
            attempt=att,
            question=self.q1,
            question_order=1,
            prompt=self.q1.prompt,
            option_a_text="2",
            option_b_text="3",
            option_c_text="4",
            option_d_text="5",
            correct_option_key="A",
            section_type="APTITUDE",
        )
        AttemptQuestionSnapshot.objects.create(
            attempt=att,
            question=self.q2,
            question_order=2,
            prompt=self.q2.prompt,
            option_a_text="3",
            option_b_text="4",
            option_c_text="5",
            option_d_text="6",
            correct_option_key="B",
            section_type="APTITUDE",
        )
        res = self.client.post(
            f"/api/assessment/attempts/{att.id}/sync-answers/",
            {
                "answers": [
                    {"question_order": 1, "selected_option": "a"},
                    {"question_order": 2, "selected_option": "b"},
                ]
            },
            format="json",
            **self.auth_headers,
        )
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        self.assertEqual(res.data["synced_count"], 2)
        saved = dict(att.question_snapshots.values_list("question_order", "selected_option"))
        self.assertEqual(saved, {1: "A", 2: "B"})

    def test_client_ident_rejects_spoofed_leftmost_xff(self):
        class DummyReq:
            def __init__(self, xff, remote):
                self.META = {"HTTP_X_FORWARDED_FOR": xff, "REMOTE_ADDR": remote}

        with patch.dict(os.environ, {"DJANGO_TRUSTED_PROXY_COUNT": "1"}):
            ident = _client_ident(DummyReq("1.2.3.4, 9.9.9.9, 203.0.113.50", "10.0.0.1"))
            self.assertEqual(ident, "203.0.113.50")

        with patch.dict(os.environ, {"DJANGO_TRUSTED_PROXY_COUNT": "0"}):
            ident = _client_ident(DummyReq("1.2.3.4, 203.0.113.50", "198.51.100.7"))
            self.assertEqual(ident, "198.51.100.7")

    def test_shared_campus_nat_allows_cohort_but_blocks_single_account_bruteforce(self):
        # 25 distinct legitimate students behind 1 shared campus NAT IP pass cleanly
        nat_ip = "198.51.100.44"
        client = APIClient()
        for i in range(25):
            r_col = client.get("/api/assessment/colleges/", REMOTE_ADDR=nat_ip)
            self.assertEqual(r_col.status_code, status.HTTP_200_OK)
            r_dep = client.get(f"/api/assessment/colleges/{self.college.id}/departments/", REMOTE_ADDR=nat_ip)
            self.assertEqual(r_dep.status_code, status.HTTP_200_OK)
            r_sec = client.get(f"/api/assessment/departments/{self.dept.id}/sections/", REMOTE_ADDR=nat_ip)
            self.assertEqual(r_sec.status_code, status.HTTP_200_OK)

            reg_payload = {
                "full_name": f"Cohort Student {i}",
                "register_number": f"COHORT{i:03d}",
                "college_id": self.college.id,
                "department_id": self.dept.id,
                "section_id": self.section.id,
                "email": f"cohort{i}@campus.edu",
                "year_of_study": "3rd Year",
                "phone_number": f"987650{i:04d}",
            }
            r_reg = client.post("/api/assessment/register/", reg_payload, format="json", REMOTE_ADDR=nat_ip)
            self.assertEqual(r_reg.status_code, status.HTTP_201_CREATED, r_reg.data)
            r_log = client.post(
                "/api/assessment/login/",
                {"register_number": f"COHORT{i:03d}", "email": f"cohort{i}@campus.edu"},
                format="json",
                REMOTE_ADDR=nat_ip,
            )
            self.assertEqual(r_log.status_code, status.HTTP_200_OK, r_log.data)
            tok = r_log.data["assessment_token"]
            r_list = client.get(
                "/api/assessment/candidate-assessments/",
                REMOTE_ADDR=nat_ip,
                HTTP_AUTHORIZATION=f"Bearer {tok}",
            )
            self.assertEqual(r_list.status_code, status.HTTP_200_OK)

        # Single-account brute-force is blocked per identity even across rotating attacker IPs
        with patch.dict(os.environ, {"DJANGO_THROTTLE_LOGIN_IDENT": "3/min"}):
            for _ in range(3):
                r_try = client.post(
                    "/api/assessment/login/",
                    {"register_number": "NAT0001", "email": "wrong@campus.edu"},
                    format="json",
                    HTTP_X_FORWARDED_FOR="192.0.2.1",
                )
                self.assertEqual(r_try.status_code, status.HTTP_401_UNAUTHORIZED)
            r_blocked = client.post(
                "/api/assessment/login/",
                {"register_number": "NAT0001", "email": "wrong@campus.edu"},
                format="json",
                HTTP_X_FORWARDED_FOR="192.0.2.99",
            )
            self.assertEqual(r_blocked.status_code, status.HTTP_429_TOO_MANY_REQUESTS)

    def test_department_and_section_cache_invalidation_on_change(self):
        r1 = self.client.get(f"/api/assessment/colleges/{self.college.id}/departments/")
        self.assertEqual(r1.status_code, status.HTTP_200_OK)
        self.assertEqual(len(r1.data), 1)
        Department.objects.create(college=self.college, name="Electronics", code="ECE", is_active=True)
        r2 = self.client.get(f"/api/assessment/colleges/{self.college.id}/departments/")
        self.assertEqual(r2.status_code, status.HTTP_200_OK)
        self.assertEqual(len(r2.data), 2)

        s1 = self.client.get(f"/api/assessment/departments/{self.dept.id}/sections/")
        self.assertEqual(s1.status_code, status.HTTP_200_OK)
        self.assertEqual(len(s1.data), 1)
        CollegeSection.objects.create(department=self.dept, name="Section B", is_active=True)
        s2 = self.client.get(f"/api/assessment/departments/{self.dept.id}/sections/")
        self.assertEqual(s2.status_code, status.HTTP_200_OK)
        self.assertEqual(len(s2.data), 2)
