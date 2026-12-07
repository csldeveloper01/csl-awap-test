"""
Isolated Local Multi-Threaded WSGI Benchmark Server for CSL Assessment Platform.
Faithfully serves config.wsgi.application over HTTP/1.1 keep-alive (or threaded sockets)
with configurable thread-pool size (default 8 = Render's 2 workers x 4 threads) on an
isolated temporary SQLite WAL database pre-seeded with Python & Java assessments.

Usage:
  python run_local_wsgi_benchmark.py --port 8010 --threads 8 --metrics-out results/server_baseline.json
"""

import argparse
import json
import os
import signal
import socket
import sys
import tempfile
import threading
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from wsgiref.handlers import SimpleHandler
from urllib.parse import unquote

BASE_DIR = Path(__file__).resolve().parents[2]
BACKEND_DIR = BASE_DIR / "csl-student-module" / "backend"
sys.path.insert(0, str(BACKEND_DIR))


def setup_environment(db_engine: str, db_path: Path, pg_cfg: dict, disable_throttles: bool):
    os.environ.setdefault("DJANGO_SETTINGS_MODULE", "config.settings")
    os.environ["DJANGO_DEBUG"] = "True"
    os.environ["CELERY_TASK_ALWAYS_EAGER"] = "True"
    os.environ["DJANGO_LOG_LEVEL"] = "WARNING"
    if disable_throttles:
        os.environ["DJANGO_THROTTLE_CANDIDATE_AUTH"] = "100000/min"
        os.environ["DJANGO_THROTTLE_CANDIDATE_LOGIN"] = "100000/min"
        os.environ["DJANGO_THROTTLE_CANDIDATE_RECOVERY"] = "100000/min"
        os.environ["DJANGO_THROTTLE_PUBLIC_READ"] = "100000/min"
        os.environ["DJANGO_THROTTLE_REGISTER_IDENT"] = "100000/min"
        os.environ["DJANGO_THROTTLE_LOGIN_IDENT"] = "100000/min"
        os.environ["DJANGO_THROTTLE_RECOVERY_IDENT"] = "100000/min"

    if db_engine == "postgres":
        os.environ.pop("DB_ENGINE", None)
        os.environ.pop("DATABASE_URL", None)
        os.environ["DATABASE_NAME"] = pg_cfg["db"]
        os.environ["DATABASE_USER"] = pg_cfg["user"]
        os.environ["DATABASE_PASSWORD"] = pg_cfg["password"]
        os.environ["DATABASE_HOST"] = pg_cfg["host"]
        os.environ["DATABASE_PORT"] = str(pg_cfg["port"])
        os.environ.setdefault("DATABASE_CONN_MAX_AGE", "60")

        import psycopg2
        from psycopg2.extensions import ISOLATION_LEVEL_AUTOCOMMIT

        conn = psycopg2.connect(
            dbname="postgres",
            user=pg_cfg["user"],
            password=pg_cfg["password"],
            host=pg_cfg["host"],
            port=pg_cfg["port"],
        )
        conn.set_isolation_level(ISOLATION_LEVEL_AUTOCOMMIT)
        with conn.cursor() as cur:
            cur.execute(f'DROP DATABASE IF EXISTS "{pg_cfg["db"]}" WITH (FORCE);')
            cur.execute(f'CREATE DATABASE "{pg_cfg["db"]}";')
        conn.close()
    else:
        os.environ["DB_ENGINE"] = "sqlite"

    import django
    django.setup()

    from django.conf import settings
    if db_engine == "sqlite":
        settings.DATABASES["default"]["NAME"] = str(db_path)
        settings.DATABASES["default"].setdefault("OPTIONS", {})["timeout"] = 30
        from django.db.backends.signals import connection_created
        from django.db.backends.sqlite3.base import DatabaseWrapper as SqliteDatabaseWrapper

        def _on_sqlite_connect(sender, connection, **kwargs):
            if connection.vendor == "sqlite":
                with connection.cursor() as cur:
                    cur.execute("PRAGMA journal_mode=WAL;")
                    cur.execute("PRAGMA synchronous=NORMAL;")
                    cur.execute("PRAGMA busy_timeout=30000;")

        connection_created.connect(_on_sqlite_connect, weak=False)

        def _immediate_begin(self):
            self.cursor().execute("BEGIN IMMEDIATE")

        SqliteDatabaseWrapper._start_transaction_under_autocommit = _immediate_begin
    settings.ALLOWED_HOSTS = ["*"]

    # Silence high-volume console request logs during high-VU benchmarks while retaining query metrics
    import logging
    logging.getLogger("api.perf").setLevel(logging.WARNING)
    logging.getLogger("apps.assessments").setLevel(logging.WARNING)
    logging.getLogger("django.request").setLevel(logging.ERROR)


def seed_benchmark_db(db_engine: str, preseed_candidates: int = 0):
    from django.core.cache import cache
    from django.core.management import call_command
    from django.db import connection
    from apps.assessments.models import (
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

    call_command("migrate", verbosity=0, interactive=False)
    if db_engine == "sqlite":
        with connection.cursor() as cur:
            cur.execute("PRAGMA journal_mode=WAL;")
            cur.execute("PRAGMA synchronous=NORMAL;")
            cur.execute("PRAGMA busy_timeout=30000;")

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
    primary = colleges[0]
    dept = Department.objects.create(college=primary, name="Computer Science", code="CSE", is_active=True)
    sec = CollegeSection.objects.create(department=dept, name="A", is_active=True)

    sec_mcq, _ = AssessmentSection.objects.get_or_create(code="APTITUDE", defaults={"name": "Aptitude", "order": 1})
    sec_py, _ = AssessmentSection.objects.get_or_create(code="PYTHON", defaults={"name": "Python Coding", "order": 2})
    sec_java, _ = AssessmentSection.objects.get_or_create(code="JAVA", defaults={"name": "Java Coding", "order": 3})

    mcqs = [
        QuestionBank.objects.create(
            section=sec_mcq,
            section_type="APTITUDE",
            category="Quantitative",
            difficulty=["EASY", "MEDIUM", "HARD"][i % 3],
            prompt=f"MCQ Benchmark {i + 1}: Compute {i + 3} * 2",
            option_a=str((i + 3) * 2),
            option_b=str((i + 3) * 2 + 1),
            option_c=str((i + 3) * 2 + 2),
            option_d=str((i + 3) * 2 + 3),
            correct_option="A",
            marks=1,
            is_active=True,
        )
        for i in range(10)
    ]

    def make_coding(lang, idx, sec_obj):
        q = QuestionBank.objects.create(
            section=sec_obj,
            section_type=sec_obj.code,
            category=lang.upper(),
            difficulty="MEDIUM",
            prompt=f"{lang.title()} Benchmark Problem {idx + 1}: Sum of two integers",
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
            problem_statement=f"Given integers a and b, print a + b ({lang} #{idx + 1}).",
            constraints="1 <= a, b <= 10^6",
            input_format="a b",
            output_format="a + b",
            allowed_languages=[lang],
            boilerplate_code={lang: f"// {lang} code"},
            time_limit_seconds=2.0,
            memory_limit_mb=256,
        )
        for tc_idx in range(4):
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
        return q

    py_qs = [make_coding("python", i, sec_py) for i in range(3)]
    java_qs = [make_coding("java", i, sec_java) for i in range(3)]

    pool = QuestionPool.objects.create(name="Benchmark Pool", code="POOL_BENCH", question_type="MIXED", is_active=True)
    for idx, q in enumerate(mcqs + py_qs + java_qs):
        QuestionPoolItem.objects.create(pool=pool, question=q, order=idx + 1)

    def make_assess(code, title, sec_coding):
        a = Assessment.objects.create(
            code=code,
            title=title,
            description=f"Benchmark {title}",
            status=Assessment.Status.OPEN,
            delivery_mode=Assessment.DeliveryMode.MCQ,
            duration_minutes=60,
            total_marks=25,
            max_attempts=3,
            is_standalone=True,
        )
        a.eligible_colleges.add(primary)
        AssessmentPoolSource.objects.create(assessment=a, pool=pool, question_count=0, randomize=True)
        AssessmentSectionAllocation.objects.create(assessment=a, section=sec_mcq, question_count=5, marks_per_question=1, order=1)
        AssessmentSectionAllocation.objects.create(assessment=a, section=sec_coding, question_count=2, marks_per_question=10, order=2)
        return a

    py_a = make_assess("PERF-PY-01", "Python Coding Track", sec_py)
    java_a = make_assess("PERF-JAVA-01", "Java Coding Track", sec_java)

    for k in range(3):
        ex = Assessment.objects.create(
            code=f"PERF-EX-0{k + 1}",
            title=f"Extra Track {k + 1}",
            status=Assessment.Status.OPEN,
            delivery_mode=Assessment.DeliveryMode.MCQ,
            duration_minutes=45,
            total_marks=5,
            max_attempts=2,
            is_standalone=True,
        )
        ex.eligible_colleges.add(primary)
        AssessmentSectionAllocation.objects.create(assessment=ex, section=sec_mcq, question_count=5, marks_per_question=1, order=1)

    if preseed_candidates > 0:
        from apps.assessments.models import Candidate
        cands = [
            Candidate(
                full_name=f"Preseeded Candidate {i + 1}",
                register_number=f"PRE{i + 1:05d}",
                college=primary.name,
                college_ref=primary,
                department=dept.name,
                department_ref=dept,
                section_ref=sec,
                email=f"pre{i + 1}@campus.edu",
                year_of_study="3rd Year",
                phone_number=f"98000{i + 1:05d}",
                is_active=True,
            )
            for i in range(preseed_candidates)
        ]
        Candidate.objects.bulk_create(cands, batch_size=250)

    from django.db import connections
    connections.close_all()

    return {
        "college_id": primary.id,
        "college_name": primary.name,
        "department_id": dept.id,
        "section_id": sec.id,
        "python_assessment_id": str(py_a.id),
        "java_assessment_id": str(java_a.id),
        "preseeded_candidates": preseed_candidates,
    }


class ThreadPoolWSGIHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, format, *args):
        return  # Keep benchmark stdio clean

    def _build_environ(self):
        path, _, query = self.path.partition("?")
        environ = {
            "REQUEST_METHOD": self.command,
            "SCRIPT_NAME": "",
            "PATH_INFO": unquote(path),
            "QUERY_STRING": query,
            "CONTENT_TYPE": self.headers.get("Content-Type", ""),
            "CONTENT_LENGTH": self.headers.get("Content-Length", "0"),
            "SERVER_NAME": self.server.server_name,
            "SERVER_PORT": str(self.server.server_port),
            "SERVER_PROTOCOL": self.request_version,
            "REMOTE_ADDR": self.client_address[0],
            "wsgi.version": (1, 0),
            "wsgi.url_scheme": "http",
            "wsgi.input": self.rfile,
            "wsgi.errors": sys.stderr,
            "wsgi.multithread": True,
            "wsgi.multiprocess": False,
            "wsgi.run_once": False,
        }
        for k, v in self.headers.items():
            key = "HTTP_" + k.upper().replace("-", "_")
            if key not in ("HTTP_CONTENT_TYPE", "HTTP_CONTENT_LENGTH"):
                environ[key] = v
        return environ

    def _handle_wsgi(self):
        self.close_connection = True
        if self.path == "/__bench_shutdown" and self.command == "POST":
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", "11")
            self.send_header("Connection", "close")
            self.end_headers()
            self.wfile.write(b'{"ok":true}')
            threading.Thread(target=self.server.shutdown, daemon=True).start()
            return

        from django.db import close_old_connections
        close_old_connections()
        environ = self._build_environ()
        status_holder = []
        headers_holder = []

        def start_response(status_str, response_headers, exc_info=None):
            status_holder.append(int(status_str.split(" ", 1)[0]))
            headers_holder.extend(response_headers)
            return lambda data: None

        body_chunks = []
        try:
            result = self.server.wsgi_app(environ, start_response)
            try:
                for chunk in result:
                    body_chunks.append(chunk)
            finally:
                if hasattr(result, "close"):
                    result.close()
        except Exception:
            status_holder = [500]
            body_chunks = [b'{"detail":"Internal benchmark server error"}']
            headers_holder = [("Content-Type", "application/json")]
        finally:
            close_old_connections()

        body = b"".join(body_chunks)
        code = status_holder[0] if status_holder else 500
        self.send_response(code)
        has_len = False
        for hk, hv in headers_holder:
            if hk.lower() in ("connection", "transfer-encoding"):
                continue
            if hk.lower() == "content-length":
                has_len = True
            self.send_header(hk, hv)
        if not has_len:
            self.send_header("Content-Length", str(len(body)))
        self.send_header("Connection", "close")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    do_GET = _handle_wsgi
    do_POST = _handle_wsgi
    do_PUT = _handle_wsgi
    do_PATCH = _handle_wsgi
    do_DELETE = _handle_wsgi
    do_OPTIONS = _handle_wsgi


class BoundedPoolHTTPServer(HTTPServer):
    allow_reuse_address = True
    request_queue_size = 512

    def __init__(self, server_address, handler_cls, wsgi_app, max_workers: int):
        self.wsgi_app = wsgi_app
        self.pool = ThreadPoolExecutor(max_workers=max_workers)
        super().__init__(server_address, handler_cls)

    def process_request(self, request, client_address):
        self.pool.submit(self._process_in_pool, request, client_address)

    def _process_in_pool(self, request, client_address):
        try:
            self.finish_request(request, client_address)
        except Exception:
            self.handle_error(request, client_address)
        finally:
            self.shutdown_request(request)

    def server_close(self):
        super().server_close()
        self.pool.shutdown(wait=False)


def get_process_memory_mb():
    try:
        import ctypes
        import ctypes.wintypes

        class PROCESS_MEMORY_COUNTERS(ctypes.Structure):
            _fields_ = [
                ("cb", ctypes.wintypes.DWORD),
                ("PageFaultCount", ctypes.wintypes.DWORD),
                ("PeakWorkingSetSize", ctypes.c_size_t),
                ("WorkingSetSize", ctypes.c_size_t),
                ("QuotaPeakPagedPoolUsage", ctypes.c_size_t),
                ("QuotaPagedPoolUsage", ctypes.c_size_t),
                ("QuotaPeakNonPagedPoolUsage", ctypes.c_size_t),
                ("QuotaNonPagedPoolUsage", ctypes.c_size_t),
                ("PagefileUsage", ctypes.c_size_t),
                ("PeakPagefileUsage", ctypes.c_size_t),
            ]

        counters = PROCESS_MEMORY_COUNTERS()
        counters.cb = ctypes.sizeof(PROCESS_MEMORY_COUNTERS)
        k32 = ctypes.windll.kernel32
        k32.GetCurrentProcess.restype = ctypes.c_void_p
        k32.K32GetProcessMemoryInfo.argtypes = [ctypes.c_void_p, ctypes.c_void_p, ctypes.wintypes.DWORD]
        k32.K32GetProcessMemoryInfo.restype = ctypes.wintypes.BOOL
        handle = k32.GetCurrentProcess()
        if k32.K32GetProcessMemoryInfo(handle, ctypes.byref(counters), counters.cb):
            return round(counters.WorkingSetSize / (1024 * 1024), 2), round(counters.PeakWorkingSetSize / (1024 * 1024), 2)
    except Exception:
        pass
    return 0.0, 0.0


def sample_pg_stats(pg_cfg: dict):
    try:
        import psycopg2

        conn = psycopg2.connect(
            dbname=pg_cfg["db"],
            user=pg_cfg["user"],
            password=pg_cfg["password"],
            host=pg_cfg["host"],
            port=pg_cfg["port"],
            connect_timeout=2,
        )
        with conn.cursor() as cur:
            cur.execute(
                "SELECT count(*) FILTER (WHERE state = 'active'), count(*) FROM pg_stat_activity WHERE datname = %s;",
                (pg_cfg["db"],),
            )
            active_c, total_c = cur.fetchone()
            cur.execute(
                "SELECT xact_commit, xact_rollback, blks_hit, blks_read FROM pg_stat_database WHERE datname = %s;",
                (pg_cfg["db"],),
            )
            xact_c, xact_r, b_hit, b_read = cur.fetchone()
        conn.close()
        return {
            "active_conns": int(active_c or 0),
            "total_conns": int(total_c or 0),
            "xact_commit": int(xact_c or 0),
            "xact_rollback": int(xact_r or 0),
            "blks_hit": int(b_hit or 0),
            "blks_read": int(b_read or 0),
        }
    except Exception:
        return None


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8010)
    parser.add_argument("--threads", type=int, default=8, help="Concurrent worker threads (Render default: 8)")
    parser.add_argument("--db-engine", choices=["sqlite", "postgres"], default="sqlite")
    parser.add_argument("--pg-host", default="127.0.0.1")
    parser.add_argument("--pg-port", type=int, default=5439)
    parser.add_argument("--pg-user", default="csl_test")
    parser.add_argument("--pg-password", default="")
    parser.add_argument("--pg-db", default="csl_bench_db")
    parser.add_argument("--preseed-candidates", type=int, default=0)
    parser.add_argument("--disable-throttles", action="store_true", help="Raise DRF throttles for high-VU local DB/app isolation tests")
    parser.add_argument("--seed-out", default="")
    parser.add_argument("--metrics-out", default="")
    args = parser.parse_args()

    pg_cfg = {
        "host": args.pg_host,
        "port": args.pg_port,
        "user": args.pg_user,
        "password": args.pg_password,
        "db": args.pg_db,
    }
    tmp_db = Path(tempfile.gettempdir()) / f"csl_wsgi_bench_{uuid.uuid4().hex[:8]}.sqlite3"
    setup_environment(args.db_engine, tmp_db, pg_cfg, args.disable_throttles)
    seed_info = seed_benchmark_db(args.db_engine, preseed_candidates=args.preseed_candidates)
    if args.seed_out:
        seed_path = Path(args.seed_out)
        seed_path.parent.mkdir(parents=True, exist_ok=True)
        seed_path.write_text(json.dumps(seed_info, indent=2))

    from config.wsgi import application

    server = BoundedPoolHTTPServer((args.host, args.port), ThreadPoolWSGIHandler, application, max_workers=args.threads)
    pg_base = sample_pg_stats(pg_cfg) if args.db_engine == "postgres" else None
    stats = {
        "rss_samples_mb": [],
        "cpu_start": time.process_time(),
        "wall_start": time.perf_counter(),
        "pg_peak_active_conns": 0,
        "pg_peak_total_conns": 0,
        "pg_latest": pg_base,
    }
    stop_evt = threading.Event()

    def write_metrics():
        if not args.metrics_out:
            return
        rss_now, rss_peak = get_process_memory_mb()
        wall_elapsed = time.perf_counter() - stats["wall_start"]
        cpu_elapsed = time.process_time() - stats["cpu_start"]
        pg_last = stats.get("pg_latest") or {}
        commits = (pg_last.get("xact_commit", 0) - pg_base.get("xact_commit", 0)) if pg_base else 0
        rollbacks = (pg_last.get("xact_rollback", 0) - pg_base.get("xact_rollback", 0)) if pg_base else 0
        hits = (pg_last.get("blks_hit", 0) - pg_base.get("blks_hit", 0)) if pg_base else 0
        reads = (pg_last.get("blks_read", 0) - pg_base.get("blks_read", 0)) if pg_base else 0
        cache_hit_pct = round((hits / max(1, hits + reads)) * 100.0, 2) if pg_base else 0.0
        m_path = Path(args.metrics_out)
        m_path.parent.mkdir(parents=True, exist_ok=True)
        m_path.write_text(
            json.dumps(
                {
                    "db_engine": args.db_engine,
                    "threads": args.threads,
                    "wall_seconds": round(wall_elapsed, 2),
                    "process_cpu_seconds": round(cpu_elapsed, 2),
                    "avg_cpu_utilization_pct": round((cpu_elapsed / max(0.01, wall_elapsed)) * 100.0, 2),
                    "rss_end_mb": rss_now,
                    "rss_peak_mb": rss_peak,
                    "rss_avg_mb": round(sum(stats["rss_samples_mb"]) / len(stats["rss_samples_mb"]), 2) if stats["rss_samples_mb"] else rss_now,
                    "pg_peak_active_conns": stats["pg_peak_active_conns"],
                    "pg_peak_total_conns": stats["pg_peak_total_conns"],
                    "pg_xact_commit": commits,
                    "pg_xact_rollback": rollbacks,
                    "pg_cache_hit_pct": cache_hit_pct,
                },
                indent=2,
            )
        )

    def sample_loop():
        while not stop_evt.is_set():
            rss, _ = get_process_memory_mb()
            if rss > 0:
                stats["rss_samples_mb"].append(rss)
            if args.db_engine == "postgres":
                pg_snap = sample_pg_stats(pg_cfg)
                if pg_snap:
                    stats["pg_latest"] = pg_snap
                    stats["pg_peak_active_conns"] = max(stats["pg_peak_active_conns"], pg_snap["active_conns"])
                    stats["pg_peak_total_conns"] = max(stats["pg_peak_total_conns"], pg_snap["total_conns"])
            write_metrics()
            stop_evt.wait(1.0)

    sampler = threading.Thread(target=sample_loop, daemon=True)
    sampler.start()

    print(
        f"WSGI_BENCHMARK_READY url=http://{args.host}:{args.port} db={args.db_engine} threads={args.threads} "
        f"throttles={'disabled' if args.disable_throttles else 'default'} "
        f"py_id={seed_info['python_assessment_id']} java_id={seed_info['java_assessment_id']}",
        flush=True,
    )

    def handle_sig(signum, frame):
        raise KeyboardInterrupt()

    signal.signal(signal.SIGINT, handle_sig)
    signal.signal(signal.SIGTERM, handle_sig)

    try:
        server.serve_forever(poll_interval=0.25)
    except KeyboardInterrupt:
        pass
    finally:
        stop_evt.set()
        if args.db_engine == "postgres":
            pg_snap = sample_pg_stats(pg_cfg)
            if pg_snap:
                stats["pg_latest"] = pg_snap
        write_metrics()
        server.server_close()
        from django.db import connections
        connections.close_all()
        if args.db_engine == "sqlite":
            for suffix in ("", "-wal", "-shm"):
                p = Path(str(tmp_db) + suffix)
                try:
                    if p.exists():
                        p.unlink()
                except Exception:
                    pass


if __name__ == "__main__":
    main()
