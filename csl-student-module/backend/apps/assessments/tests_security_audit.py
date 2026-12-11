import os
from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.core.cache import cache
from django.test import TestCase
from rest_framework import status
from rest_framework.test import APIClient

from apps.assessments.models import AdminAccessGrant, Assessment, Candidate, College, Department
from apps.assessments.tokens import generate_candidate_token


class SecurityAuditRegressionTests(TestCase):
    def setUp(self):
        cache.clear()
        self.client = APIClient()
        self.college = College.objects.create(name="Security Test College", code="SECCOL", is_active=True)
        self.dept = Department.objects.create(
            college=self.college,
            name="Computer Science",
            code="CSE",
            is_active=True,
        )
        self.victim = Candidate.objects.create(
            full_name="Victim Student",
            register_number="SEC001",
            email="victim@sec.edu",
            college=self.college.name,
            college_ref=self.college,
            department=self.dept.name,
            department_ref=self.dept,
            year_of_study="3rd Year",
            phone_number="9876543210",
            is_active=True,
        )
        self.other = Candidate.objects.create(
            full_name="Other Student",
            register_number="SEC002",
            email="other@sec.edu",
            college=self.college.name,
            college_ref=self.college,
            department=self.dept.name,
            department_ref=self.dept,
            year_of_study="3rd Year",
            phone_number="9876543211",
            is_active=True,
        )
        self.assessment = Assessment.objects.create(
            title="Security Audit Exam",
            code="SECAUDIT",
            total_marks=50,
            duration_minutes=30,
            status=Assessment.Status.OPEN,
        )

    def test_candidate_login_rejects_single_factor_identifier(self):
        res_ident = self.client.post(
            "/api/assessment/login/",
            {"identifier": self.victim.register_number},
            format="json",
        )
        self.assertEqual(res_ident.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertNotIn("assessment_token", res_ident.data)

        res_reg_only = self.client.post(
            "/api/assessment/login/",
            {"register_number": self.victim.register_number},
            format="json",
        )
        self.assertEqual(res_reg_only.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertNotIn("assessment_token", res_reg_only.data)

        res_email_only = self.client.post(
            "/api/assessment/login/",
            {"email": self.victim.email},
            format="json",
        )
        self.assertEqual(res_email_only.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertNotIn("assessment_token", res_email_only.data)

        # Matching both factors succeeds
        res_ok = self.client.post(
            "/api/assessment/login/",
            {"register_number": self.victim.register_number, "email": self.victim.email},
            format="json",
        )
        self.assertEqual(res_ok.status_code, status.HTTP_200_OK)
        self.assertIn("assessment_token", res_ok.data)

    def test_candidate_register_rejects_mismatched_existing_credentials(self):
        # Attacker supplies victim's register_number with attacker's email
        res = self.client.post(
            "/api/assessment/register/",
            {
                "full_name": "Attacker Overwrite",
                "register_number": self.victim.register_number,
                "email": "attacker@evil.com",
                "college_id": self.college.id,
                "department_id": self.dept.id,
                "year_of_study": "3rd Year",
                "phone_number": "9000000000",
            },
            format="json",
        )
        self.assertEqual(res.status_code, status.HTTP_409_CONFLICT)
        self.assertNotIn("assessment_token", res.data)
        self.victim.refresh_from_db()
        self.assertEqual(self.victim.full_name, "Victim Student")
        self.assertEqual(self.victim.email, "victim@sec.edu")

    def test_camera_bypass_status_requires_auth_and_blocks_idor(self):
        AdminAccessGrant.objects.create(
            candidate=self.victim,
            assessment=self.assessment,
            grant_type="CAMERA_BYPASS",
            reason="Webcam hardware issue",
            is_used=False,
        )

        # Unauthenticated request is rejected
        unauth = self.client.get(
            "/api/assessment/camera-bypass-status/",
            {"candidate_id": str(self.victim.id), "assessment_id": str(self.assessment.id)},
        )
        self.assertEqual(unauth.status_code, status.HTTP_401_UNAUTHORIZED)

        # Another authenticated candidate cannot query victim's bypass status
        other_token = generate_candidate_token(str(self.other.id))
        cross = self.client.get(
            "/api/assessment/camera-bypass-status/",
            {"candidate_id": str(self.victim.id), "assessment_id": str(self.assessment.id)},
            HTTP_AUTHORIZATION=f"Bearer {other_token}",
        )
        self.assertEqual(cross.status_code, status.HTTP_403_FORBIDDEN)

        # Authenticated owner succeeds without even needing candidate_id param
        victim_token = generate_candidate_token(str(self.victim.id))
        own = self.client.get(
            "/api/assessment/camera-bypass-status/",
            {"assessment_id": str(self.assessment.id)},
            HTTP_AUTHORIZATION=f"Bearer {victim_token}",
        )
        self.assertEqual(own.status_code, status.HTTP_200_OK)
        self.assertTrue(own.data["bypass_granted"])

    def test_admin_login_is_rate_limited(self):
        User = get_user_model()
        User.objects.create_superuser(
            username="sec_admin",
            email="sec_admin@csl.local",
            password="StrongAdminPassword123!",
        )
        with patch.dict(os.environ, {"DJANGO_THROTTLE_ADMIN_LOGIN": "2/min"}):
            for _ in range(2):
                r = self.client.post(
                    "/api/auth/login/",
                    {"email": "sec_admin@csl.local", "password": "wrong-password"},
                    format="json",
                )
                self.assertEqual(r.status_code, status.HTTP_401_UNAUTHORIZED)
            r_blocked = self.client.post(
                "/api/auth/login/",
                {"email": "sec_admin@csl.local", "password": "wrong-password"},
                format="json",
            )
            self.assertEqual(r_blocked.status_code, status.HTTP_429_TOO_MANY_REQUESTS)
