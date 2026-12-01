import io
import json
import sys
import uuid
from datetime import timedelta
from pathlib import Path
from unittest.mock import MagicMock, patch

import openpyxl
from django.test import TestCase, override_settings
from django.utils import timezone
from rest_framework import status
from rest_framework.test import APIClient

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
    Drive,
    DriveAssessment,
    DriveRegistration,
    QuestionBank,
)
from apps.assessments.tasks import (
    cleanup_stale_sessions_task,
    dispatch_background_task,
    generate_bulk_xlsx_export_task,
    recompute_assessment_analytics_task,
    send_candidate_notification_emails_task,
)
from apps.users.models import User
from config.redis_utils import (
    build_django_cache_config,
    build_redis_ssl_options,
    check_redis_connection,
    redact_url_credentials,
)


class RedisCeleryInfrastructureTests(TestCase):
    def test_rediss_tls_config_and_secret_redaction(self):
        rediss_url = "rediss://default:supersecretpassword@upstash-node.upstash.io:6379"
        redacted = redact_url_credentials(rediss_url)
        self.assertNotIn("supersecretpassword", redacted)
        self.assertIn("***@upstash-node.upstash.io:6379", redacted)

        ssl_opts = build_redis_ssl_options(rediss_url)
        import ssl
        self.assertEqual(ssl_opts.get("ssl_cert_reqs"), ssl.CERT_REQUIRED)

        plain_ssl_opts = build_redis_ssl_options("redis://localhost:6379/0")
        self.assertEqual(plain_ssl_opts, {})

        cache_cfg = build_django_cache_config(rediss_url, key_prefix="csl_cache")
        self.assertEqual(cache_cfg["default"]["KEY_PREFIX"], "csl_cache")

    def test_default_celery_eager_remains_true_without_explicit_override(self):
        from django.conf import settings
        self.assertTrue(settings.CELERY_TASK_ALWAYS_EAGER)

    def test_redis_connectivity_and_health_check_graceful_unavailability(self):
        ok, status_label = check_redis_connection("")
        self.assertFalse(ok)
        self.assertEqual(status_label, "disabled")

        fake_redis_client = MagicMock()
        fake_redis_client.ping.return_value = True
        fake_redis_mod = MagicMock()
        fake_redis_mod.Redis.from_url.return_value = fake_redis_client

        with patch.dict(sys.modules, {"redis": fake_redis_mod}), patch(
            "importlib.util.find_spec", return_value=object()
        ):
            ok_live, status_live = check_redis_connection("rediss://default:pw@host:6379")
            self.assertTrue(ok_live)
            self.assertEqual(status_live, "ok")

            # Simulate temporary Redis outage without exposing password in /health/
            fake_redis_client.ping.side_effect = ConnectionError("connection refused")
            ok_down, status_down = check_redis_connection("rediss://default:pw@host:6379")
            self.assertFalse(ok_down)
            self.assertTrue(status_down.startswith("unavailable:"))
            self.assertNotIn("pw", status_down)

        # Health endpoint stays 200 when Postgres DB is healthy even if Redis ping fails
        client = APIClient()
        with override_settings(REDIS_URL="rediss://default:pw@host:6379"), patch(
            "config.urls.check_redis_connection", return_value=(False, "unavailable:ConnectionError")
        ):
            res = client.get("/health/")
        self.assertEqual(res.status_code, 200)
        body = res.json()
        self.assertEqual(body["database"], "healthy")
        self.assertEqual(body["redis"], "unavailable:ConnectionError")
        self.assertNotIn("pw", json.dumps(body))

    def test_celery_dispatch_worker_execution_and_fallback_logging(self):
        # Async dispatch when broker set and ALWAYS_EAGER=False
        fake_task = MagicMock()
        fake_task.name = "apps.assessments.tasks.recompute_assessment_analytics_task"
        fake_task.delay.return_value = MagicMock(id="task-async-123")

        with override_settings(CELERY_BROKER_URL="rediss://default:pw@host:6379", CELERY_TASK_ALWAYS_EAGER=False):
            dispatched = dispatch_background_task(fake_task, "assess-1")
            self.assertTrue(dispatched["queued"])
            self.assertEqual(dispatched["mode"], "celery")
            self.assertEqual(dispatched["task_id"], "task-async-123")
            fake_task.delay.assert_called_once_with("assess-1")

        # Broker error falls back cleanly and logs error explicitly
        def failing_broker(*args, **kwargs):
            raise RuntimeError("Broker TCP timeout")

        mocked_task = MagicMock(return_value={"completed_count": 0})
        mocked_task.name = "recompute_assessment_analytics_task"
        mocked_task.delay.side_effect = failing_broker

        with override_settings(CELERY_BROKER_URL="rediss://default:pw@host:6379", CELERY_TASK_ALWAYS_EAGER=False):
            with self.assertLogs("apps.assessments.tasks", level="ERROR") as log_ctx:
                fallback = dispatch_background_task(mocked_task, "")
            self.assertFalse(fallback["queued"])
            self.assertEqual(fallback["mode"], "sync_fallback")
            self.assertTrue(any("Celery broker dispatch failed" in msg for msg in log_ctx.output))

    def test_task_execution_failure_and_celery_health_supervisor(self):
        res_a = recompute_assessment_analytics_task("")
        self.assertEqual(res_a["assessment_id"], "ALL")

        res_x = generate_bulk_xlsx_export_task({})
        self.assertIn("export_id", res_x)

        with patch("apps.assessments.tasks.send_mail", return_value=1) as mail_mock:
            res_mail = send_candidate_notification_emails_task("Subject", "Body", ["a@b.com", "A@B.COM"])
            self.assertEqual(res_mail["sent"], 1)
            mail_mock.assert_called_once()

        # Verify task failures are logged cleanly rather than silently swallowed
        with patch("apps.assessments.tasks.send_mail", side_effect=RuntimeError("SMTP failure")):
            with self.assertLogs("apps.assessments.tasks", level="ERROR"):
                with self.assertRaises(RuntimeError):
                    dispatch_background_task(
                        send_candidate_notification_emails_task,
                        "Retry Test",
                        "Body",
                        ["retry@test.local"],
                    )

        # Verify Config B supervisor /health/ contract
        sys.path.insert(0, str(Path(__file__).resolve().parents[4] / "celery-service"))
        try:
            from health_server import CeleryWorkerSupervisor

            sup = CeleryWorkerSupervisor(Path(__file__).resolve().parents[3])
            healthy_init, _ = sup.status()
            self.assertFalse(healthy_init)

            sup._proc = MagicMock()
            sup._proc.poll.return_value = None
            healthy_alive, payload_alive = sup.status()
            self.assertTrue(healthy_alive)
            self.assertEqual(payload_alive["worker"], "alive")

            sup._proc.poll.return_value = 1
            healthy_dead, payload_dead = sup.status()
            self.assertFalse(healthy_dead)
            self.assertEqual(payload_dead["worker"], "exited")
            self.assertEqual(payload_dead["exit_code"], 1)
        finally:
            sys.path.pop(0)


class CollegeHierarchyRegistrationAndExportTests(TestCase):
    def setUp(self):
        self.admin = User.objects.create_superuser(
            username="hier_admin",
            email="hier_admin@csl.test",
            password="Password123!",
            role=User.Role.ADMIN,
        )
        self.admin_client = APIClient()
        self.admin_client.force_authenticate(user=self.admin)
        self.student_client = APIClient()

        self.college_a = College.objects.create(name="Alpha Engineering College", code="ALPHA1", is_active=True)
        self.college_b = College.objects.create(name="Beta Tech Institute", code="BETA1", is_active=True)

        self.config = AssessmentConfig.objects.create(
            title="Std Config", duration_minutes=30, aptitude_count=10, coding_count=0, total_marks=10
        )
        self.section_obj, _ = AssessmentSection.objects.get_or_create(
            code="APTITUDE", defaults={"name": "Aptitude", "is_active": True}
        )
        for i in range(4):
            QuestionBank.objects.create(
                prompt=f"Hier MCQ {i+1}",
                section=self.section_obj,
                section_type="APTITUDE",
                difficulty="EASY",
                option_a="A",
                option_b="B",
                option_c="C",
                option_d="D",
                correct_option="A",
                is_active=True,
            )

    def test_department_section_crud_duplicates_and_deactivation(self):
        # Create department under College A
        r1 = self.admin_client.post(
            f"/api/csl-admin/colleges/{self.college_a.id}/departments/",
            {"name": "Computer Science", "code": "CSE"},
            format="json",
        )
        self.assertEqual(r1.status_code, status.HTTP_201_CREATED)
        dept_id = r1.data["id"]

        # Duplicate department (case/whitespace variant) within same college rejected
        dup_dept = self.admin_client.post(
            f"/api/csl-admin/colleges/{self.college_a.id}/departments/",
            {"name": "  computer   science  "},
            format="json",
        )
        self.assertEqual(dup_dept.status_code, status.HTTP_400_BAD_REQUEST)

        # Same department name allowed under College B
        other_dept = self.admin_client.post(
            f"/api/csl-admin/colleges/{self.college_b.id}/departments/",
            {"name": "Computer Science"},
            format="json",
        )
        self.assertEqual(other_dept.status_code, status.HTTP_201_CREATED)

        # Create Section A & Section B
        s1 = self.admin_client.post(
            f"/api/csl-admin/college-departments/{dept_id}/sections/",
            {"name": "A"},
            format="json",
        )
        self.assertEqual(s1.status_code, status.HTTP_201_CREATED)
        sec_a_id = s1.data["id"]

        # Duplicate Section rejected
        dup_sec = self.admin_client.post(
            f"/api/csl-admin/college-departments/{dept_id}/sections/",
            {"name": " a "},
            format="json",
        )
        self.assertEqual(dup_sec.status_code, status.HTTP_400_BAD_REQUEST)

        # Rename & deactivate section, confirm student endpoint hides inactive section
        s_inactive = self.admin_client.post(
            f"/api/csl-admin/college-departments/{dept_id}/sections/",
            {"name": "B"},
            format="json",
        )
        sec_b_id = s_inactive.data["id"]
        tog = self.admin_client.post(f"/api/csl-admin/college-sections/{sec_b_id}/toggle-status/")
        self.assertEqual(tog.status_code, status.HTTP_200_OK)
        self.assertFalse(tog.data["is_active"])

        pub_secs = self.student_client.get(f"/api/assessment/departments/{dept_id}/sections/")
        self.assertEqual(pub_secs.status_code, 200)
        self.assertEqual([s["id"] for s in pub_secs.data], [sec_a_id])

        # Rename department
        ren = self.admin_client.patch(
            f"/api/csl-admin/college-departments/{dept_id}/",
            {"name": "Computer Science & Engineering"},
            format="json",
        )
        self.assertEqual(ren.status_code, 200)
        self.assertEqual(ren.data["name"], "Computer Science & Engineering")

    def test_student_registration_hierarchy_mobile_and_drive_code(self):
        dept_a = Department.objects.create(college=self.college_a, name="CSE", is_active=True)
        sec_a1 = CollegeSection.objects.create(department=dept_a, name="A", is_active=True)
        dept_b = Department.objects.create(college=self.college_b, name="IT", is_active=True)
        sec_b1 = CollegeSection.objects.create(department=dept_b, name="X", is_active=True)

        # Invalid mobile lengths rejected on backend (BUG-006)
        bad_mobile = self.student_client.post(
            "/api/assessment/register/",
            {
                "full_name": "Test Student",
                "register_number": "ALP001",
                "college_id": self.college_a.id,
                "department_id": dept_a.id,
                "section_id": sec_a1.id,
                "email": "alp001@alpha.edu",
                "year_of_study": "3rd Year",
                "phone_number": "98765432101",
            },
            format="json",
        )
        self.assertEqual(bad_mobile.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("phone_number", bad_mobile.data)

        # Cross-college department_id tampered selection rejected
        cross_dept = self.student_client.post(
            "/api/assessment/register/",
            {
                "full_name": "Test Student",
                "register_number": "ALP002",
                "college_id": self.college_a.id,
                "department_id": dept_b.id,
                "email": "alp002@alpha.edu",
                "phone_number": "9876543210",
            },
            format="json",
        )
        self.assertEqual(cross_dept.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("department_id", cross_dept.data)

        # Cross-department section_id tampered selection rejected
        cross_sec = self.student_client.post(
            "/api/assessment/register/",
            {
                "full_name": "Test Student",
                "register_number": "ALP003",
                "college_id": self.college_a.id,
                "department_id": dept_a.id,
                "section_id": sec_b1.id,
                "email": "alp003@alpha.edu",
                "phone_number": "9876543210",
            },
            format="json",
        )
        self.assertEqual(cross_sec.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("section_id", cross_sec.data)

        # Missing department_id rejected when college has active departments
        missing_dept = self.student_client.post(
            "/api/assessment/register/",
            {
                "full_name": "Test Student",
                "register_number": "ALP004",
                "college_id": self.college_a.id,
                "department": "Fake Custom Dept",
                "email": "alp004@alpha.edu",
                "phone_number": "9876543210",
            },
            format="json",
        )
        self.assertEqual(missing_dept.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("department_id", missing_dept.data)

        # Valid registration with optional Drive Access Code
        drive = Drive.objects.create(name="Campus Drive 2026", code="CMP2026", drive_code="84920147", status=Drive.Status.ACTIVE)
        ass = Assessment.objects.create(code="ASS_H1", title="Hier Assessment", status=Assessment.Status.OPEN, duration_minutes=30, total_marks=2, aptitude_count=2, coding_count=0)
        DriveAssessment.objects.create(drive=drive, assessment=ass)

        ok_res = self.student_client.post(
            "/api/assessment/register/",
            {
                "full_name": "Priya Nair",
                "register_number": "ALP010",
                "college_id": self.college_a.id,
                "department_id": dept_a.id,
                "section_id": sec_a1.id,
                "email": "priya@alpha.edu",
                "year_of_study": "3rd Year",
                "phone_number": "9876543210",
                "drive_code": "84920147",
            },
            format="json",
        )
        self.assertEqual(ok_res.status_code, status.HTTP_201_CREATED)
        self.assertEqual(ok_res.data["department"], "CSE")
        self.assertEqual(ok_res.data["section"], "A")
        self.assertEqual(ok_res.data["drive_code"], "CMP2026")
        self.assertTrue(DriveRegistration.objects.filter(drive=drive, candidate__register_number="ALP010").exists())

        # Department WITHOUT sections allows optional null section
        dept_nosec = Department.objects.create(college=self.college_a, name="Mechanical", is_active=True)
        ok_nosec = self.student_client.post(
            "/api/assessment/register/",
            {
                "full_name": "Arun Kumar",
                "register_number": "ALP011",
                "college_id": self.college_a.id,
                "department_id": dept_nosec.id,
                "email": "arun@alpha.edu",
                "phone_number": "9123456789",
            },
            format="json",
        )
        self.assertEqual(ok_nosec.status_code, status.HTTP_201_CREATED)
        self.assertEqual(ok_nosec.data["department"], "Mechanical")
        self.assertEqual(ok_nosec.data["section"], "")

        # Export Excel & CSV: verify College, Department, Section readable names & blank legacy Section
        legacy_cand = Candidate.objects.create(
            full_name="Legacy Student",
            register_number="LEG001",
            college_ref=self.college_b,
            college=self.college_b.name,
            email="legacy@beta.edu",
            department="ECE",
            year_of_study="Final Year",
            phone_number="9988776655",
        )
        new_cand = Candidate.objects.get(register_number="ALP010")
        AssessmentAttempt.objects.create(
            candidate=new_cand, assessment=ass, config=self.config, state=AssessmentAttempt.State.SUBMITTED, total_score=2, snapshot_total_marks=2, percentage=100.0
        )
        AssessmentAttempt.objects.create(
            candidate=legacy_cand, assessment=ass, config=self.config, state=AssessmentAttempt.State.SUBMITTED, total_score=1, snapshot_total_marks=2, percentage=50.0
        )

        xlsx_res = self.admin_client.get("/api/csl-admin/candidates/export-advanced/?format=xlsx")
        self.assertEqual(xlsx_res.status_code, 200)
        wb = openpyxl.load_workbook(io.BytesIO(xlsx_res.content))
        ws = wb["All Colleges Overview"]
        hdrs = [ws.cell(row=1, column=c).value for c in range(1, ws.max_column + 1)]
        self.assertIn("College", hdrs)
        self.assertIn("Department", hdrs)
        self.assertIn("Section", hdrs)
        self.assertTrue(bool(ws.auto_filter.ref))

        reg_col = hdrs.index("Registration Number") + 1
        dept_col = hdrs.index("Department") + 1
        sec_col = hdrs.index("Section") + 1
        rows_by_reg = {
            ws.cell(row=r, column=reg_col).value: (
                ws.cell(row=r, column=dept_col).value,
                ws.cell(row=r, column=sec_col).value,
            )
            for r in range(2, ws.max_row + 1)
        }
        self.assertEqual(rows_by_reg["ALP010"], ("CSE", "A"))
        self.assertEqual(rows_by_reg["LEG001"][0], "ECE")
        self.assertIn(rows_by_reg["LEG001"][1], (None, ""))

    def test_migration_0033_backfills_legacy_departments_without_breaking_sections(self):
        import importlib
        from django.apps import apps as django_apps

        mig = importlib.import_module("apps.assessments.migrations.0033_backfill_candidate_departments")
        legacy_cand = Candidate.objects.create(
            full_name="Backfill Legacy",
            register_number="BF001",
            college_ref=self.college_b,
            college=self.college_b.name,
            email="bf001@csl.test",
            department="Mechanical   Engineering",
            year_of_study="4th Year",
            phone_number="9876543218",
        )
        placeholder_cand = Candidate.objects.create(
            full_name="Placeholder Legacy",
            register_number="BF002",
            college_ref=self.college_b,
            college=self.college_b.name,
            email="bf002@csl.test",
            department="General",
            year_of_study="4th Year",
            phone_number="9876543219",
        )

        mig.backfill_candidate_departments(django_apps, None)
        legacy_cand.refresh_from_db()
        placeholder_cand.refresh_from_db()

        self.assertIsNotNone(legacy_cand.department_ref)
        self.assertEqual(legacy_cand.department_ref.name, "Mechanical Engineering")
        self.assertEqual(legacy_cand.department_ref.college_id, self.college_b.id)
        self.assertIsNone(legacy_cand.section_ref)
        self.assertEqual(legacy_cand.department, "Mechanical   Engineering")
        self.assertIsNone(placeholder_cand.department_ref)


class RecoveryAndLoginEndToEndTests(TestCase):
    def setUp(self):
        self.client = APIClient()
        self.college = College.objects.create(name="Recovery College", code="REC1", is_active=True)
        self.config = AssessmentConfig.objects.create(
            title="Recovery Cfg", duration_minutes=30, aptitude_count=2, coding_count=0, total_marks=2
        )
        self.assessment = Assessment.objects.create(
            code="RECASS1", title="Recovery Test", status=Assessment.Status.OPEN, duration_minutes=30, total_marks=2, aptitude_count=2
        )
        self.candidate = Candidate.objects.create(
            full_name="Rec Candidate",
            register_number="REC202601",
            college_ref=self.college,
            college=self.college.name,
            email="rec1@csl.test",
            department="CSE",
            year_of_study="3rd Year",
            phone_number="9876543210",
        )
        self.other_candidate = Candidate.objects.create(
            full_name="Other Candidate",
            register_number="REC202602",
            college_ref=self.college,
            college=self.college.name,
            email="other@csl.test",
            department="CSE",
            year_of_study="3rd Year",
            phone_number="9876543299",
        )

    def test_recovery_restores_answers_preserves_timer_and_enforces_security(self):
        now = timezone.now()
        att = AssessmentAttempt.objects.create(
            candidate=self.candidate,
            assessment=self.assessment,
            config=self.config,
            state=AssessmentAttempt.State.IN_PROGRESS,
            started_at=now - timedelta(minutes=10),
            deadline=now + timedelta(minutes=20),
        )
        sec_obj, _ = AssessmentSection.objects.get_or_create(
            code="APTITUDE", defaults={"name": "Aptitude", "is_active": True}
        )
        q1 = QuestionBank.objects.create(
            prompt="2 + 2?",
            section=sec_obj,
            section_type="APTITUDE",
            difficulty="EASY",
            option_a="3",
            option_b="4",
            option_c="5",
            option_d="6",
            correct_option="B",
        )
        AttemptQuestionSnapshot.objects.create(
            attempt=att,
            question=q1,
            question_order=1,
            section_type="APTITUDE",
            prompt="2 + 2?",
            option_a_text="3",
            option_b_text="4",
            option_c_text="5",
            option_d_text="6",
            correct_option_key="B",
            selected_option="B",
        )

        # Invalid verification rejected
        bad_verify = self.client.post(
            "/api/assessment/recover/",
            {"register_number": "REC202601", "verification_factor": "wrong@csl.test"},
            format="json",
        )
        self.assertEqual(bad_verify.status_code, status.HTTP_401_UNAUTHORIZED)

        # Valid recovery
        rec = self.client.post(
            "/api/assessment/recover/",
            {"register_number": "REC202601", "verification_factor": "rec1@csl.test"},
            format="json",
        )
        self.assertEqual(rec.status_code, status.HTTP_200_OK)
        self.assertEqual(rec.data["attempt_id"], str(att.id))
        self.assertEqual(rec.data["answers_restored_count"], 1)
        self.assertLessEqual(rec.data["remaining_seconds"], 1200)
        self.assertGreater(rec.data["remaining_seconds"], 1100)

        # Recovered token loads attempt & saved answers cleanly
        authed_client = APIClient()
        authed_client.credentials(HTTP_AUTHORIZATION=f"Bearer {rec.data['token']}")
        state_res = authed_client.get(f"/api/assessment/attempts/{att.id}/")
        self.assertEqual(state_res.status_code, 200)
        self.assertEqual(state_res.data["questions"][0]["selected_option"], "B")

        # Cannot access another candidate's attempt with recovered token
        other_att = AssessmentAttempt.objects.create(
            candidate=self.other_candidate,
            assessment=self.assessment,
            config=self.config,
            state=AssessmentAttempt.State.IN_PROGRESS,
            started_at=now,
            deadline=now + timedelta(minutes=30),
        )
        forbidden = authed_client.get(f"/api/assessment/attempts/{other_att.id}/")
        self.assertEqual(forbidden.status_code, status.HTTP_403_FORBIDDEN)

        # Second self-service recovery rejected (one-time limit)
        rec2 = self.client.post(
            "/api/assessment/recover/",
            {"register_number": "REC202601", "verification_factor": "9876543210"},
            format="json",
        )
        self.assertEqual(rec2.status_code, status.HTTP_403_FORBIDDEN)

        # Finalized attempt cannot be recovered
        att.state = AssessmentAttempt.State.SUBMITTED
        att.save(update_fields=["state"])
        finalized_rec = self.client.post(
            "/api/assessment/recover/",
            {"register_number": "REC202601", "verification_factor": "rec1@csl.test"},
            format="json",
        )
        self.assertEqual(finalized_rec.status_code, status.HTTP_400_BAD_REQUEST)

        # Expired attempt cannot be recovered and transitions cleanly
        other_att.deadline = now - timedelta(hours=2)
        other_att.save(update_fields=["deadline"])
        expired_rec = self.client.post(
            "/api/assessment/recover/",
            {"register_number": "REC202602", "verification_factor": "other@csl.test"},
            format="json",
        )
        self.assertEqual(expired_rec.status_code, status.HTTP_400_BAD_REQUEST)

    def test_candidate_login_verifies_matching_email_and_returns_token(self):
        mismatch = self.client.post(
            "/api/assessment/login/",
            {"register_number": "REC202601", "email": "someone_else@csl.test"},
            format="json",
        )
        self.assertEqual(mismatch.status_code, status.HTTP_401_UNAUTHORIZED)

        ok = self.client.post(
            "/api/assessment/login/",
            {"register_number": "REC202601", "email": "rec1@csl.test"},
            format="json",
        )
        self.assertEqual(ok.status_code, status.HTTP_200_OK)
        self.assertIn("assessment_token", ok.data)
