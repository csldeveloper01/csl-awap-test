"""
Deterministic SQL Query & Server Latency Profiler for CSL Assessment Platform.
Measures exact DB query count, production SQL count (excluding test savepoints),
SQL time, response size, and total server latency across the full candidate journey
using an isolated temporary SQLite database.
"""

import argparse
import json
import os
import sys
import tempfile
import time
import uuid
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parents[2]
BACKEND_DIR = BASE_DIR / "csl-student-module" / "backend"
sys.path.insert(0, str(BACKEND_DIR))

_parser = argparse.ArgumentParser(add_help=False)
_parser.add_argument("--db-engine", choices=["sqlite", "postgres"], default="sqlite")
_parser.add_argument("--pg-host", default="127.0.0.1")
_parser.add_argument("--pg-port", type=int, default=5439)
_parser.add_argument("--pg-user", default="csl_test")
_parser.add_argument("--pg-db", default="csl_prof_db")
_parser.add_argument("--output", default="")
_args, _rest = _parser.parse_known_args()
if not _args.output and _rest and not _rest[0].startswith("-"):
    _args.output = _rest[0]

TMP_DB = Path(tempfile.gettempdir()) / f"csl_profile_{uuid.uuid4().hex[:8]}.sqlite3"
os.environ.setdefault("DJANGO_SETTINGS_MODULE", "config.settings")
if _args.db_engine == "postgres":
    os.environ.pop("DB_ENGINE", None)
    os.environ.pop("DATABASE_URL", None)
    os.environ["DATABASE_NAME"] = _args.pg_db
    os.environ["DATABASE_USER"] = _args.pg_user
    os.environ["DATABASE_PASSWORD"] = ""
    os.environ["DATABASE_HOST"] = _args.pg_host
    os.environ["DATABASE_PORT"] = str(_args.pg_port)
    import psycopg2
    from psycopg2.extensions import ISOLATION_LEVEL_AUTOCOMMIT

    _pg_conn = psycopg2.connect(
        dbname="postgres",
        user=_args.pg_user,
        password="",
        host=_args.pg_host,
        port=_args.pg_port,
    )
    _pg_conn.set_isolation_level(ISOLATION_LEVEL_AUTOCOMMIT)
    with _pg_conn.cursor() as _cur:
        _cur.execute(f'DROP DATABASE IF EXISTS "{_args.pg_db}" WITH (FORCE);')
        _cur.execute(f'CREATE DATABASE "{_args.pg_db}";')
    _pg_conn.close()
else:
    os.environ["DB_ENGINE"] = "sqlite"

os.environ["DJANGO_DEBUG"] = "True"
os.environ["CELERY_TASK_ALWAYS_EAGER"] = "True"
os.environ["DJANGO_THROTTLE_CANDIDATE_AUTH"] = "100000/min"
os.environ["DJANGO_THROTTLE_CANDIDATE_LOGIN"] = "100000/min"
os.environ["DJANGO_THROTTLE_CANDIDATE_RECOVERY"] = "100000/min"
os.environ["DJANGO_THROTTLE_PUBLIC_READ"] = "100000/min"
os.environ["DJANGO_THROTTLE_REGISTER_IDENT"] = "100000/min"
os.environ["DJANGO_THROTTLE_LOGIN_IDENT"] = "100000/min"
os.environ["DJANGO_THROTTLE_RECOVERY_IDENT"] = "100000/min"

import django  # noqa: E402
django.setup()

from django.conf import settings  # noqa: E402
if _args.db_engine == "sqlite":
    settings.DATABASES["default"]["NAME"] = str(TMP_DB)

from django.core.cache import cache  # noqa: E402
from django.core.management import call_command  # noqa: E402
from django.db import connection  # noqa: E402
from django.test.utils import CaptureQueriesContext  # noqa: E402
from rest_framework.test import APIClient  # noqa: E402

from apps.assessments.models import (  # noqa: E402
    Assessment,
    AssessmentConfig,
    AssessmentPoolSource,
    AssessmentSection,
    AssessmentSectionAllocation,
    College,
    Department,
    CollegeSection,
    ProgrammingQuestion,
    ProgrammingTestCase,
    QuestionBank,
    QuestionPool,
    QuestionPoolItem,
)


def seed_isolated_environment():
    call_command("migrate", verbosity=0, interactive=False)
    cache.clear()
    AssessmentConfig.objects.create(
        title="Perf Benchmark Config",
        duration_minutes=60,
        total_marks=50,
        aptitude_count=25,
        coding_count=25,
        is_active=True,
    )

    colleges = []
    for i in range(10):
        c = College.objects.create(
            name=f"Benchmark Institute {i + 1}",
            code=f"PERF{i + 1:02d}",
            location="Coimbatore",
            is_active=True,
            is_verified=True,
        )
        colleges.append(c)
    primary_college = colleges[0]
    dept = Department.objects.create(college=primary_college, name="Computer Science", code="CSE", is_active=True)
    CollegeSection.objects.create(department=dept, name="A", is_active=True)

    sec_mcq, _ = AssessmentSection.objects.get_or_create(code="APTITUDE", defaults={"name": "Aptitude", "order": 1})
    sec_py, _ = AssessmentSection.objects.get_or_create(code="PYTHON", defaults={"name": "Python Coding", "order": 2})
    sec_java, _ = AssessmentSection.objects.get_or_create(code="JAVA", defaults={"name": "Java Coding", "order": 3})

    mcq_questions = []
    for i in range(10):
        mcq_questions.append(
            QuestionBank.objects.create(
                section=sec_mcq,
                section_type="APTITUDE",
                category="Quantitative",
                difficulty=["EASY", "MEDIUM", "HARD"][i % 3],
                prompt=f"MCQ Benchmark Question {i + 1}: What is {i + 2} + {i + 3}?",
                option_a=str(i + 5),
                option_b=str(i + 6),
                option_c=str(i + 7),
                option_d=str(i + 8),
                correct_option="A",
                marks=1,
                is_active=True,
            )
        )

    def create_coding_question(lang, idx, sec):
        q = QuestionBank.objects.create(
            section=sec,
            section_type=sec.code,
            category=lang.upper(),
            difficulty="MEDIUM",
            prompt=f"{lang.title()} Benchmark Problem {idx + 1}: Sum two integers",
            option_a="",
            option_b="",
            option_c="",
            option_d="",
            correct_option="A",
            marks=10,
            is_active=True,
        )
        pq = ProgrammingQuestion.objects.create(
            question=q,
            problem_statement=f"Read two integers a and b and output a + b ({lang} #{idx + 1}).",
            constraints="1 <= a, b <= 10^6",
            input_format="Two space-separated integers",
            output_format="Single integer sum",
            allowed_languages=[lang],
            boilerplate_code={lang: f"// {lang} starter"},
            time_limit_seconds=2.0,
            memory_limit_mb=256,
        )
        tcs = []
        for tc_idx in range(4):
            tcs.append(
                ProgrammingTestCase.objects.create(
                    programming_question=pq,
                    is_public=(tc_idx == 0),
                    visibility_scope="SAMPLE" if tc_idx == 0 else "HIDDEN",
                    input_text=f"{tc_idx + 1} {tc_idx + 2}",
                    expected_output=str(2 * tc_idx + 3),
                    marks_weightage=1.0,
                    order=tc_idx,
                    is_active=True,
                )
            )
        return q, pq, tcs

    py_qs = [create_coding_question("python", i, sec_py) for i in range(3)]
    java_qs = [create_coding_question("java", i, sec_java) for i in range(3)]

    pool = QuestionPool.objects.create(
        name="Benchmark Mixed Pool",
        code="POOL_PERF_2026",
        question_type="MIXED",
        is_active=True,
    )
    for idx, q in enumerate(mcq_questions + [x[0] for x in py_qs + java_qs]):
        QuestionPoolItem.objects.create(pool=pool, question=q, order=idx + 1)

    def make_assessment(code, title, sec_coding, total_marks):
        a = Assessment.objects.create(
            code=code,
            title=title,
            description=f"Benchmark assessment {title}",
            status=Assessment.Status.OPEN,
            delivery_mode=Assessment.DeliveryMode.MCQ,
            duration_minutes=60,
            total_marks=total_marks,
            max_attempts=3,
            is_standalone=True,
        )
        a.eligible_colleges.add(primary_college)
        AssessmentPoolSource.objects.create(assessment=a, pool=pool, question_count=0, randomize=True)
        AssessmentSectionAllocation.objects.create(
            assessment=a, section=sec_mcq, question_count=5, marks_per_question=1, order=1
        )
        AssessmentSectionAllocation.objects.create(
            assessment=a, section=sec_coding, question_count=2, marks_per_question=10, order=2
        )
        return a

    py_assessment = make_assessment("PERF-PY-01", "Benchmark Python Track", sec_py, 25)
    java_assessment = make_assessment("PERF-JAVA-01", "Benchmark Java Track", sec_java, 25)

    # Create 3 additional open assessments so CandidateEligibleAssessmentsView reflects realistic N=5 list
    extra_assessments = []
    for k in range(3):
        ex = Assessment.objects.create(
            code=f"PERF-EXTRA-0{k + 1}",
            title=f"Extra Assessment {k + 1}",
            status=Assessment.Status.OPEN,
            delivery_mode=Assessment.DeliveryMode.MCQ,
            duration_minutes=45,
            total_marks=5,
            max_attempts=2,
            is_standalone=True,
        )
        ex.eligible_colleges.add(primary_college)
        AssessmentSectionAllocation.objects.create(
            assessment=ex, section=sec_mcq, question_count=5, marks_per_question=1, order=1
        )
        extra_assessments.append(ex)

    return primary_college, dept, CollegeSection.objects.first(), py_assessment, java_assessment


def measure_step(name, fn):
    with CaptureQueriesContext(connection) as ctx:
        t0 = time.perf_counter()
        resp = fn()
        elapsed_ms = (time.perf_counter() - t0) * 1000.0
    sqls = [q for q in ctx.captured_queries]
    non_tx = [
        q for q in sqls
        if not q["sql"].strip().startswith(("SAVEPOINT", "RELEASE", "BEGIN", "COMMIT"))
    ]
    sql_ms = sum(float(q.get("time", 0.0) or 0.0) * 1000.0 for q in sqls)
    payload_bytes = len(resp.content) if hasattr(resp, "content") else 0
    return {
        "step": name,
        "status_code": resp.status_code,
        "total_ms": round(elapsed_ms, 2),
        "sql_queries_total": len(sqls),
        "sql_queries_prod": len(non_tx),
        "sql_time_ms": round(sql_ms, 2),
        "payload_bytes": payload_bytes,
    }, resp


def run_profile():
    college, dept, sec, py_assess, java_assess = seed_isolated_environment()
    client = APIClient()
    results = []

    # Health & public reads (cold then warm)
    r_health, _ = measure_step("GET /health/", lambda: client.get("/health/"))
    results.append(r_health)

    r_app_cold, _ = measure_step("GET /api/assessment/appearance-config/ (cold)", lambda: client.get("/api/assessment/appearance-config/"))
    r_app_warm, _ = measure_step("GET /api/assessment/appearance-config/ (warm)", lambda: client.get("/api/assessment/appearance-config/"))
    results.extend([r_app_cold, r_app_warm])

    r_col_cold, _ = measure_step("GET /api/assessment/colleges/ (cold)", lambda: client.get("/api/assessment/colleges/"))
    r_col_warm, _ = measure_step("GET /api/assessment/colleges/ (warm)", lambda: client.get("/api/assessment/colleges/"))
    results.extend([r_col_cold, r_col_warm])

    # Register
    reg_payload = {
        "full_name": "Profiler Candidate",
        "register_number": "PROF2026001",
        "email": "profiler.candidate@perf.edu",
        "phone_number": "9876543210",
        "college_id": college.id,
        "college": college.name,
        "department_id": dept.id,
        "department": dept.name,
        "section_id": sec.id,
        "year_of_study": "3rd Year",
    }
    r_reg, reg_resp = measure_step("POST /api/assessment/register/", lambda: client.post("/api/assessment/register/", reg_payload, format="json"))
    results.append(r_reg)
    token = reg_resp.json()["assessment_token"]
    auth_hdr = {"HTTP_AUTHORIZATION": f"Bearer {token}"}

    # Login
    r_login, _ = measure_step(
        "POST /api/assessment/login/",
        lambda: client.post("/api/assessment/login/", {"register_number": "PROF2026001", "email": "profiler.candidate@perf.edu"}, format="json"),
    )
    results.append(r_login)

    # Candidate assessments list (5 open assessments)
    r_elig, _ = measure_step(
        "GET /api/assessment/candidate-assessments/ (5 assessments)",
        lambda: client.get("/api/assessment/candidate-assessments/", **auth_hdr),
    )
    results.append(r_elig)

    # Start Python Assessment
    r_start, start_resp = measure_step(
        "POST /api/assessment/start/ (Python: 5 MCQ + 2 Coding)",
        lambda: client.post("/api/assessment/start/", {"assessment_id": str(py_assess.id)}, format="json", **auth_hdr),
    )
    results.append(r_start)
    start_data = start_resp.json()
    attempt_id = start_data["id"]
    attempt_token = start_data["assessment_token"]
    att_hdr = {"HTTP_AUTHORIZATION": f"Bearer {attempt_token}"}

    # Attempt state retrieval
    r_state, _ = measure_step(
        "GET /api/assessment/attempts/:id/",
        lambda: client.get(f"/api/assessment/attempts/{attempt_id}/", **att_hdr),
    )
    results.append(r_state)

    # Save MCQ answer
    r_ans, _ = measure_step(
        "POST /api/assessment/attempts/:id/answer/",
        lambda: client.post(
            f"/api/assessment/attempts/{attempt_id}/answer/",
            {"question_order": 1, "selected_option": "A"},
            format="json",
            **att_hdr,
        ),
    )
    results.append(r_ans)

    # Find coding question
    coding_q = next(q for q in start_data["questions"] if q.get("programming_details"))
    qid = coding_q["question_id"]

    # Fetch evaluation cases
    r_cases, cases_resp = measure_step(
        "GET /api/assessment/code/evaluation-cases/",
        lambda: client.get(f"/api/assessment/code/evaluation-cases/?attempt_id={attempt_id}&question_id={qid}", **att_hdr),
    )
    results.append(r_cases)
    cases = cases_resp.json().get("test_cases", [])

    # Submit code
    submit_payload = {
        "attempt_id": attempt_id,
        "question_id": qid,
        "language": "python",
        "source_code": "a, b = map(int, input().split())\nprint(a + b)\n",
        "engine_version": "pyodide-worker-v1",
        "evaluation_summary": {
            "verdict": "ACCEPTED",
            "total_test_cases": len(cases),
            "passed_count": len(cases),
            "score_awarded": 10.0,
            "execution_time_ms": 24.5,
            "comparison_mode": "TRIMMED",
            "engine_version": "pyodide-worker-v1",
        },
        "test_case_results": [
            {
                "test_case_id": tc["id"],
                "status": "ACCEPTED",
                "passed": True,
                "actual_output": tc["expected_output"],
                "execution_time_ms": 4.2,
            }
            for tc in cases
        ],
    }
    r_submit, _ = measure_step(
        "POST /api/assessment/code/submit/ (AUTO_BROWSER_EVALUATED)",
        lambda: client.post("/api/assessment/code/submit/", submit_payload, format="json", **att_hdr),
    )
    results.append(r_submit)

    # Heartbeat
    r_hb, _ = measure_step(
        "POST /api/assessment/attempts/:id/heartbeat/",
        lambda: client.post(f"/api/assessment/attempts/{attempt_id}/heartbeat/", {}, format="json", **att_hdr),
    )
    results.append(r_hb)

    # Integrity event
    r_int, _ = measure_step(
        "POST /api/assessment/attempts/:id/integrity-event/ (TAB_VISIBLE)",
        lambda: client.post(
            f"/api/assessment/attempts/{attempt_id}/integrity-event/",
            {"event_type": "TAB_VISIBLE", "event_id": "prof-evt-1", "metadata": {}},
            format="json",
            **att_hdr,
        ),
    )
    results.append(r_int)

    # Proctoring init & telemetry events (INFO vs WARNING)
    r_pinit, pinit_resp = measure_step(
        "POST /api/assessment/proctoring/init/",
        lambda: client.post("/api/assessment/proctoring/init/", {"attempt_id": attempt_id}, format="json", **att_hdr),
    )
    results.append(r_pinit)
    psession_id = pinit_resp.json()["id"]

    r_pevt_info, _ = measure_step(
        "POST /api/assessment/proctoring/:sid/events/ (FACE_DETECTED INFO)",
        lambda: client.post(
            f"/api/assessment/proctoring/{psession_id}/events/",
            {"event_type": "FACE_DETECTED", "severity": "INFO", "event_id": "p-info-1", "metadata": {}},
            format="json",
            **att_hdr,
        ),
    )
    results.append(r_pevt_info)

    r_pevt_warn, _ = measure_step(
        "POST /api/assessment/proctoring/:sid/events/ (TAB_SWITCHED WARNING)",
        lambda: client.post(
            f"/api/assessment/proctoring/{psession_id}/events/",
            {"event_type": "TAB_SWITCHED", "severity": "WARNING", "event_id": "p-warn-1", "metadata": {}},
            format="json",
            **att_hdr,
        ),
    )
    results.append(r_pevt_warn)

    # Session recovery
    r_rec, _ = measure_step(
        "POST /api/assessment/recover/",
        lambda: client.post(
            "/api/assessment/recover/",
            {"register_number": "PROF2026001", "verification_factor": "profiler.candidate@perf.edu", "attempt_id": attempt_id},
            format="json",
        ),
    )
    results.append(r_rec)

    # Finalize
    r_fin, _ = measure_step(
        "POST /api/assessment/attempts/:id/finalize/",
        lambda: client.post(f"/api/assessment/attempts/{attempt_id}/finalize/", {}, format="json", **att_hdr),
    )
    results.append(r_fin)

    # Result retrieval
    r_res, _ = measure_step(
        "GET /api/assessment/attempts/:id/result/",
        lambda: client.get(f"/api/assessment/attempts/{attempt_id}/result/", **att_hdr),
    )
    results.append(r_res)

    default_name = f"endpoint_profile_{_args.db_engine}.json"
    out_path = Path(_args.output) if _args.output else (BASE_DIR / "performance-testing" / "results" / default_name)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(results, indent=2))

    print(f"\n[{'PostgreSQL' if _args.db_engine == 'postgres' else 'SQLite'} PROFILE]")
    print(f"{'Endpoint / Operation':<58} | {'Status':>6} | {'Prod SQL':>8} | {'All SQL':>7} | {'SQL ms':>7} | {'Total ms':>8} | {'Bytes':>7}")
    print("-" * 118)
    for row in results:
        print(
            f"{row['step']:<58} | {row['status_code']:>6} | {row['sql_queries_prod']:>8} | {row['sql_queries_total']:>7} | "
            f"{row['sql_time_ms']:>7.2f} | {row['total_ms']:>8.2f} | {row['payload_bytes']:>7}"
        )

    from django.db import connections
    connections.close_all()
    if _args.db_engine == "sqlite":
        try:
            if TMP_DB.exists():
                TMP_DB.unlink()
        except Exception:
            pass


if __name__ == "__main__":
    run_profile()
