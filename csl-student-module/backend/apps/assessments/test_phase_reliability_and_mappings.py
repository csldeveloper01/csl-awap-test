import uuid
from django.test import TestCase
from rest_framework import status
from rest_framework.test import APIClient

from apps.users.models import User
from apps.assessments.tokens import generate_candidate_token
from apps.assessments.models import (
    Assessment,
    AssessmentAttempt,
    AttemptQuestionSnapshot,
    AssessmentPoolSectionMapping,
    AssessmentPoolSource,
    AssessmentSection,
    AssessmentSectionAllocation,
    Candidate,
    CodeSubmission,
    College,
    ProgrammingQuestion,
    ProgrammingTestCase,
    QuestionBank,
    QuestionPool,
    QuestionPoolItem,
)
from apps.assessments.services import start_assessment_for_candidate


class CodingEvaluationStatusAndReviewCardTests(TestCase):
    def setUp(self):
        self.admin_user = User.objects.create_user(
            username="admin_p0",
            email="admin_p0@csl.test",
            password="StrongAdminPassword123!",
            is_staff=True,
            is_superuser=True,
        )
        self.admin_client = APIClient()
        self.admin_client.force_authenticate(user=self.admin_user)

        self.college = College.objects.create(
            name="Reliability Engineering College",
            code="REL01",
            is_active=True,
            is_verified=True,
        )
        self.apt_sec, _ = AssessmentSection.objects.get_or_create(
            code="APTITUDE",
            defaults={"name": "Aptitude", "is_active": True},
        )
        self.cod_sec, _ = AssessmentSection.objects.get_or_create(
            code="CODING",
            defaults={"name": "Coding", "is_active": True},
        )
        self.python_sec, _ = AssessmentSection.objects.get_or_create(
            code="PYTHON",
            defaults={"name": "Python", "is_active": True},
        )

        self.mcq_q = QuestionBank.objects.create(
            prompt="What is 2 + 2?",
            option_a="3",
            option_b="4",
            option_c="5",
            option_d="6",
            correct_option="B",
            section=self.apt_sec,
            section_type="APTITUDE",
            difficulty="EASY",
            marks=2,
            is_active=True,
        )
        self.coding_q = QuestionBank.objects.create(
            prompt="Print sum of two integers",
            option_a="N/A",
            option_b="N/A",
            option_c="N/A",
            option_d="N/A",
            correct_option="A",
            section=self.python_sec,
            section_type="PYTHON",
            assessment_type="CODING",
            difficulty="MEDIUM",
            marks=10,
            is_active=True,
        )
        self.prog_q = ProgrammingQuestion.objects.create(
            question=self.coding_q,
            problem_statement="Read two ints and print sum",
            allowed_languages=["python", "java"],
            boilerplate_code={"python": "print(sum(map(int, input().split())))"},
            comparison_mode="TRIMMED",
        )
        self.tc_sample = ProgrammingTestCase.objects.create(
            programming_question=self.prog_q,
            input_text="2 3",
            expected_output="5",
            is_public=True,
            visibility_scope="SAMPLE",
        )
        self.tc_hidden = ProgrammingTestCase.objects.create(
            programming_question=self.prog_q,
            input_text="10 20",
            expected_output="30",
            is_public=False,
            visibility_scope="HIDDEN",
        )

        self.assessment = Assessment.objects.create(
            code="P0-AUTO-EVAL",
            title="P0 Coding Reliability Test",
            status=Assessment.Status.OPEN,
            delivery_mode=Assessment.DeliveryMode.CODING,
            duration_minutes=60,
            total_marks=12,
            aptitude_count=1,
            coding_count=1,
            is_standalone=True,
        )
        self.assessment.eligible_colleges.add(self.college)
        self.assessment.questions.add(self.mcq_q, self.coding_q)
        AssessmentSectionAllocation.objects.create(
            assessment=self.assessment, section=self.apt_sec, question_count=1, marks_per_question=2, order=1
        )
        AssessmentSectionAllocation.objects.create(
            assessment=self.assessment, section=self.python_sec, question_count=1, marks_per_question=10, order=2
        )

        self.candidate = Candidate.objects.create(
            full_name="Test Student",
            register_number="REL202601",
            college=self.college.name,
            college_ref=self.college,
            email="rel202601@csl.test",
            department="CSE",
            year_of_study="Final Year",
        )
        self.cand_client = APIClient()
        self.attempt = start_assessment_for_candidate(self.candidate, assessment=self.assessment)
        token = generate_candidate_token(self.candidate.id, attempt_id=self.attempt.id)
        self.cand_client.credentials(HTTP_AUTHORIZATION=f"Bearer {token}")

        # Answer MCQ correctly cleanly
        mcq_snap = AttemptQuestionSnapshot.objects.get(attempt=self.attempt, question=self.mcq_q)
        mcq_snap.selected_option = mcq_snap.correct_option_key
        mcq_snap.save(update_fields=["selected_option"])

    def test_auto_evaluated_submission_beats_stale_pending_and_renders_coding_card(self):
        # 1. Submit initial un-evaluated submission (PENDING_REVIEW)
        r_pending = self.cand_client.post(
            "/api/assessment/code/submit/",
            {
                "attempt_id": str(self.attempt.id),
                "question_id": self.coding_q.id,
                "language": "python",
                "source_code": "print(0)",
            },
            format="json",
        )
        self.assertEqual(r_pending.status_code, status.HTTP_201_CREATED)
        self.assertEqual(r_pending.data["review_status"], CodeSubmission.ReviewStatus.PENDING_REVIEW)

        # Live Sessions while pending must report MANUAL_REVIEW_REQUIRED
        live_pending = self.admin_client.get(f"/api/csl-admin/attempts/live/?assessment_id={self.assessment.id}")
        self.assertEqual(live_pending.status_code, status.HTTP_200_OK)
        self.assertEqual(live_pending.data[0]["coding_eval_status"], "MANUAL_REVIEW_REQUIRED")
        self.assertTrue(live_pending.data[0]["is_manual_evaluation_pending"])

        # 2. Submit automatic evaluation (AUTO_BROWSER_EVALUATED) superseding stale PENDING_REVIEW
        r_auto = self.cand_client.post(
            "/api/assessment/code/submit/",
            {
                "attempt_id": str(self.attempt.id),
                "question_id": self.coding_q.id,
                "language": "python",
                "source_code": "print(sum(map(int, input().split())))",
                "engine_version": "pyodide-worker-v1",
                "evaluation_summary": {
                    "total_test_cases": 2,
                    "passed_count": 2,
                    "failed_count": 0,
                    "score_awarded": 10.0,
                    "max_marks": 10.0,
                    "comparison_mode": "TRIMMED",
                    "verdict": "ACCEPTED",
                    "execution_time_ms": 11.2,
                },
                "test_case_results": [
                    {"test_case_id": str(self.tc_sample.id), "status": "ACCEPTED", "passed": True, "actual_output": "5", "execution_time_ms": 5.1},
                    {"test_case_id": str(self.tc_hidden.id), "status": "ACCEPTED", "passed": True, "actual_output": "30", "execution_time_ms": 6.1},
                ],
            },
            format="json",
        )
        self.assertEqual(r_auto.status_code, status.HTTP_201_CREATED)
        self.assertEqual(r_auto.data["review_status"], CodeSubmission.ReviewStatus.AUTO_BROWSER_EVALUATED)
        self.assertEqual(r_auto.data["evaluation_state"], "AUTO_EVALUATED")
        self.assertFalse(r_auto.data["requires_manual_evaluation"])

        # Finalize attempt -> must become SUBMITTED (NOT COMPLETED_PENDING_MANUAL_EVALUATION!)
        fin = self.cand_client.post(f"/api/assessment/attempts/{self.attempt.id}/finalize/", {}, format="json")
        self.assertEqual(fin.status_code, status.HTTP_200_OK)
        self.attempt.refresh_from_db()
        self.assertEqual(self.attempt.state, AssessmentAttempt.State.SUBMITTED)
        self.assertEqual(self.attempt.coding_score, 10)
        self.assertEqual(self.attempt.total_score, 12)
        self.assertEqual(self.attempt.section_scores["PYTHON"]["score"], 10)
        self.assertEqual(self.attempt.section_scores["APTITUDE"]["score"], 2)

        # Live Sessions MUST report AUTO_EVALUATED & is_manual_evaluation_pending == False
        live_auto = self.admin_client.get(f"/api/csl-admin/attempts/live/?assessment_id={self.assessment.id}")
        self.assertEqual(live_auto.status_code, status.HTTP_200_OK)
        self.assertEqual(live_auto.data[0]["state"], AssessmentAttempt.State.SUBMITTED)
        self.assertEqual(live_auto.data[0]["coding_eval_status"], "AUTO_EVALUATED")
        self.assertFalse(live_auto.data[0]["is_manual_evaluation_pending"])

        # Attempt Review serializer MUST emit CODING card metadata (not MCQ options!)
        rev = self.admin_client.get(f"/api/csl-admin/attempts/{self.attempt.id}/review/")
        self.assertEqual(rev.status_code, status.HTTP_200_OK)
        self.assertEqual(rev.data["coding_eval_status"], "AUTO_EVALUATED")
        self.assertFalse(rev.data["is_manual_evaluation_pending"])
        q_by_id = {q["question_id"]: q for q in rev.data["questions"]}

        coding_snap = q_by_id[self.coding_q.id]
        self.assertEqual(coding_snap["question_type"], "CODING")
        self.assertIsNone(coding_snap["correct_option_key"])
        self.assertTrue(coding_snap["is_correct"])
        self.assertEqual(coding_snap["marks_awarded"], 10.0)
        self.assertTrue(coding_snap["coding_evaluation"]["has_submission"])
        self.assertEqual(coding_snap["coding_evaluation"]["evaluation_state"], "AUTO_EVALUATED")
        self.assertEqual(coding_snap["coding_evaluation"]["passed_test_cases"], 2)
        self.assertIn("print(sum", coding_snap["coding_evaluation"]["source_code"])

        mcq_snap_data = q_by_id[self.mcq_q.id]
        self.assertEqual(mcq_snap_data["question_type"], "MCQ")
        self.assertEqual(mcq_snap_data["marks_awarded"], 2.0)

    def test_evaluation_failed_forces_zero_score_and_failed_status(self):
        r_fail = self.cand_client.post(
            "/api/assessment/code/submit/",
            {
                "attempt_id": str(self.attempt.id),
                "question_id": self.coding_q.id,
                "language": "java",
                "source_code": "public class Solution {}",
                "evaluation_summary": {
                    "total_test_cases": 2,
                    "passed_count": 2,
                    "score_awarded": 10.0,
                    "verdict": "RUNTIME_LOAD_ERROR",
                    "compilation_errors": "TeaVM worker failed to boot",
                },
            },
            format="json",
        )
        self.assertEqual(r_fail.status_code, status.HTTP_201_CREATED)
        self.assertEqual(r_fail.data["review_status"], CodeSubmission.ReviewStatus.EVALUATION_FAILED)
        self.assertEqual(r_fail.data["evaluation_state"], "EVALUATION_FAILED")
        self.assertEqual(r_fail.data["score_awarded"], 0.0)

        live_res = self.admin_client.get(f"/api/csl-admin/attempts/live/?assessment_id={self.assessment.id}&coding_eval_status=EVALUATION_FAILED")
        self.assertEqual(live_res.status_code, status.HTTP_200_OK)
        self.assertEqual(len(live_res.data), 1)
        self.assertEqual(live_res.data[0]["coding_eval_status"], "EVALUATION_FAILED")


class PoolSectionInheritanceAndMappingTests(TestCase):
    def setUp(self):
        self.admin_user = User.objects.create_user(
            username="admin_p1",
            email="admin_p1@csl.test",
            password="StrongAdminPassword123!",
            is_staff=True,
            is_superuser=True,
        )
        self.client = APIClient()
        self.client.force_authenticate(user=self.admin_user)

        self.college = College.objects.create(name="Mapping College", code="MAP01", is_active=True, is_verified=True)
        self.sec_python = AssessmentSection.objects.create(name="Python", code="PYTHON", is_active=True)
        self.sec_java = AssessmentSection.objects.create(name="Java", code="JAVA", is_active=True)
        self.sec_dsa = AssessmentSection.objects.create(name="DSA", code="DSA", is_active=True)
        self.sec_a = AssessmentSection.objects.create(name="Section A", code="SECTION_A", is_active=True)
        self.sec_b = AssessmentSection.objects.create(name="Section B", code="SECTION_B", is_active=True)

        self.pool1 = QuestionPool.objects.create(
            name="Core Programming Pool",
            code="POOL_CORE_PROG",
            question_type="CODING",
            is_active=True,
        )
        self.pool2 = QuestionPool.objects.create(
            name="Shared Algorithms Pool",
            code="POOL_SHARED_ALG",
            question_type="CODING",
            is_active=True,
        )

        self.py_questions = []
        self.java_questions = []
        self.dsa_questions = []
        for idx in range(3):
            q_py = QuestionBank.objects.create(
                prompt=f"Python Problem {idx + 1}",
                section=self.sec_python,
                section_type="PYTHON",
                assessment_type="CODING",
                marks=10,
                is_active=True,
            )
            ProgrammingQuestion.objects.create(question=q_py, problem_statement=f"Py {idx + 1}", allowed_languages=["python"])
            QuestionPoolItem.objects.create(pool=self.pool1, question=q_py, order=idx + 1)
            self.py_questions.append(q_py)

            q_jv = QuestionBank.objects.create(
                prompt=f"Java Problem {idx + 1}",
                section=self.sec_java,
                section_type="JAVA",
                assessment_type="CODING",
                marks=10,
                is_active=True,
            )
            ProgrammingQuestion.objects.create(question=q_jv, problem_statement=f"Java {idx + 1}", allowed_languages=["java"])
            QuestionPoolItem.objects.create(pool=self.pool1, question=q_jv, order=idx + 10)
            self.java_questions.append(q_jv)

            q_dsa = QuestionBank.objects.create(
                prompt=f"DSA Problem {idx + 1}",
                section=self.sec_dsa,
                section_type="DSA",
                assessment_type="CODING",
                marks=10,
                is_active=True,
            )
            ProgrammingQuestion.objects.create(question=q_dsa, problem_statement=f"DSA {idx + 1}", allowed_languages=["python", "java"])
            QuestionPoolItem.objects.create(pool=self.pool1, question=q_dsa, order=idx + 20)
            QuestionPoolItem.objects.create(pool=self.pool2, question=q_dsa, order=idx + 1)  # Deliberate cross-pool overlap!
            self.dsa_questions.append(q_dsa)

    def test_pool_preserves_canonical_sections_and_supports_flexible_assessment_mapping(self):
        # 1. Pool breakdown preserves PYTHON (3), JAVA (3), DSA (3)
        pool_detail = self.client.get(f"/api/csl-admin/question-pools/{self.pool1.id}/")
        self.assertEqual(pool_detail.status_code, status.HTTP_200_OK)
        breakdown_codes = {b["section_code"]: b["question_count"] for b in pool_detail.data["section_breakdown"]}
        self.assertEqual(breakdown_codes, {"PYTHON": 3, "JAVA": 3, "DSA": 3})

        # 2. Assessment 1 maps Python + DSA -> Section A (need 5) and Java -> Section B (need 2), deduplicated across Pool 1 + Pool 2!
        a1 = Assessment.objects.create(
            code="MAP-TEST-1",
            title="Custom Section Mapping Test",
            status=Assessment.Status.DRAFT,
            delivery_mode=Assessment.DeliveryMode.CODING,
            total_marks=70,
            is_standalone=True,
        )
        a1.eligible_colleges.add(self.college)
        AssessmentSectionAllocation.objects.create(assessment=a1, section=self.sec_a, question_count=5, marks_per_question=10, order=1)
        AssessmentSectionAllocation.objects.create(assessment=a1, section=self.sec_b, question_count=2, marks_per_question=10, order=2)

        ps1 = self.client.post(
            f"/api/csl-admin/assessments/{a1.id}/pool-sources/",
            {
                "pool_id": str(self.pool1.id),
                "question_count": 7,
                "mappings": [
                    {"source_section_id": self.sec_python.id, "target_section_id": self.sec_a.id},
                    {"source_section_id": self.sec_dsa.id, "target_section_id": self.sec_a.id},
                    {"source_section_id": self.sec_java.id, "target_section_id": self.sec_b.id},
                ],
            },
            format="json",
        )
        self.assertEqual(ps1.status_code, status.HTTP_201_CREATED)

        # Link overlapping Pool 2 (DSA -> Section A) — shared DSA questions must NOT inflate Section A beyond 6 unique (3 Python + 3 DSA)!
        ps2 = self.client.post(
            f"/api/csl-admin/assessments/{a1.id}/pool-sources/",
            {
                "pool_id": str(self.pool2.id),
                "question_count": 2,
                "mappings": [
                    {"source_section_id": self.sec_dsa.id, "target_section_id": self.sec_a.id},
                ],
            },
            format="json",
        )
        self.assertEqual(ps2.status_code, status.HTTP_201_CREATED)

        ws = self.client.get(f"/api/csl-admin/assessments/{a1.id}/pool-mappings/")
        self.assertEqual(ws.status_code, status.HTTP_200_OK)
        sec_avail = {s["section_code"]: s["available_questions_count"] for s in ws.data["sections"]}
        self.assertEqual(sec_avail["SECTION_A"], 6)  # 3 Python + 3 unique DSA!
        self.assertEqual(sec_avail["SECTION_B"], 3)  # 3 Java!

        # Canonical QuestionBank sections inside pool remain untouched!
        self.assertEqual(QuestionBank.objects.get(id=self.py_questions[0].id).section_id, self.sec_python.id)
        self.assertEqual(QuestionBank.objects.get(id=self.dsa_questions[0].id).section_id, self.sec_dsa.id)

        # Open & deliver to candidate -> Section A gets 5 unique (Python/DSA), Section B gets 2 unique (Java), NO duplicates!
        open_res = self.client.post(f"/api/csl-admin/assessments/{a1.id}/open/", {}, format="json")
        self.assertEqual(open_res.status_code, status.HTTP_200_OK)
        a1.refresh_from_db()

        cand = Candidate.objects.create(
            full_name="Mapped Candidate",
            register_number="MAP202601",
            college=self.college.name,
            college_ref=self.college,
            email="map@csl.test",
            department="CSE",
            year_of_study="Final Year",
        )
        attempt = start_assessment_for_candidate(cand, assessment=a1)
        snaps = list(attempt.question_snapshots.all())
        self.assertEqual(len(snaps), 7)
        self.assertEqual(len({s.question_id for s in snaps}), 7)
        sec_a_snaps = [s for s in snaps if s.section_type == "SECTION_A"]
        sec_b_snaps = [s for s in snaps if s.section_type == "SECTION_B"]
        self.assertEqual(len(sec_a_snaps), 5)
        self.assertEqual(len(sec_b_snaps), 2)
        self.assertTrue({s.question_id for s in sec_b_snaps}.issubset({q.id for q in self.java_questions}))

    def test_pool_change_reconciliation_warns_without_deleting_allocations(self):
        a2 = Assessment.objects.create(
            code="MAP-RECON-1",
            title="Reconciliation Test",
            status=Assessment.Status.DRAFT,
            delivery_mode=Assessment.DeliveryMode.CODING,
            total_marks=30,
            is_standalone=True,
        )
        a2.eligible_colleges.add(self.college)
        AssessmentSectionAllocation.objects.create(assessment=a2, section=self.sec_python, question_count=2, marks_per_question=10, order=1)
        AssessmentSectionAllocation.objects.create(assessment=a2, section=self.sec_java, question_count=1, marks_per_question=10, order=2)
        self.client.post(
            f"/api/csl-admin/assessments/{a2.id}/pool-sources/",
            {"pool_id": str(self.pool1.id), "question_count": 3},
            format="json",
        )

        # Deactivate all Java questions in Pool 1 AFTER linking
        QuestionBank.objects.filter(id__in=[q.id for q in self.java_questions]).update(is_active=False)

        recon_preview = self.client.post(
            f"/api/csl-admin/assessments/{a2.id}/pool-mappings/",
            {"action": "reconcile", "confirm_destructive": False},
            format="json",
        )
        self.assertEqual(recon_preview.status_code, status.HTTP_409_CONFLICT)
        self.assertTrue(recon_preview.data["reconciliation"]["requires_confirmation"])
        # Existing section allocation MUST NOT be silently deleted!
        self.assertTrue(AssessmentSectionAllocation.objects.filter(assessment=a2, section=self.sec_java).exists())

        # Confirm reconciliation -> safely disables empty mapping without deleting allocation
        recon_apply = self.client.post(
            f"/api/csl-admin/assessments/{a2.id}/pool-mappings/",
            {"action": "reconcile", "confirm_destructive": True},
            format="json",
        )
        self.assertEqual(recon_apply.status_code, status.HTTP_200_OK)
        self.assertTrue(AssessmentSectionAllocation.objects.filter(assessment=a2, section=self.sec_java).exists())
        java_map = AssessmentPoolSectionMapping.objects.get(assessment=a2, source_section=self.sec_java)
        self.assertFalse(java_map.is_enabled)
