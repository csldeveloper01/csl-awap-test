"""
Automated Staged k6 Benchmark Orchestrator.
Starts an isolated WSGI benchmark server, runs k6 across requested concurrency
profiles, captures k6 summary JSONs + server CPU/RAM telemetry, and prints
a comparative table.
"""

import argparse
import json
import signal
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parents[2]
PERF_DIR = BASE_DIR / "performance-testing"
K6_SCRIPT = PERF_DIR / "k6" / "staged_load_test.js"
SERVER_SCRIPT = PERF_DIR / "scripts" / "run_local_wsgi_benchmark.py"


def wait_for_health(url: str, timeout_s: float = 20.0):
    deadline = time.time() + timeout_s
    while time.time() < deadline:
        try:
            with urllib.request.urlopen(f"{url}/health/", timeout=2.0) as resp:
                if resp.status == 200:
                    return True
        except Exception:
            pass
        time.sleep(0.25)
    raise RuntimeError(f"Benchmark server did not become healthy at {url}")


def extract_metric_stats(summary: dict, key: str):
    m = summary.get("metrics", {}).get(key, {})
    vals = m.get("values", m)
    return vals


def run_single_profile(
    profile: str,
    threads: int,
    port: int,
    tag: str,
    disable_throttles: bool,
    distribute_ip: bool,
    think_scale: float,
    db_engine: str = "sqlite",
    pg_port: int = 5439,
    pg_db: str = "csl_bench_db",
    mode: str = "standard",
    hold_duration: str = "20m",
    preseed_candidates: int = 0,
):
    results_dir = PERF_DIR / "results" / tag
    results_dir.mkdir(parents=True, exist_ok=True)
    seed_file = results_dir / f"{profile}_seed.json"
    server_metrics_file = results_dir / f"{profile}_server.json"
    k6_summary_file = results_dir / f"{profile}_k6.json"
    server_log_file = results_dir / f"{profile}_server.log"

    cmd_srv = [
        sys.executable,
        str(SERVER_SCRIPT),
        "--port",
        str(port),
        "--threads",
        str(threads),
        "--db-engine",
        db_engine,
        "--pg-port",
        str(pg_port),
        "--pg-db",
        pg_db,
        "--seed-out",
        str(seed_file),
        "--metrics-out",
        str(server_metrics_file),
    ]
    if preseed_candidates > 0:
        cmd_srv.extend(["--preseed-candidates", str(preseed_candidates)])
    if disable_throttles:
        cmd_srv.append("--disable-throttles")

    srv_log_handle = open(server_log_file, "w", encoding="utf-8")
    srv_proc = subprocess.Popen(
        cmd_srv,
        stdout=srv_log_handle,
        stderr=subprocess.STDOUT,
        text=True,
    )
    target_url = f"http://127.0.0.1:{port}"
    try:
        wait_for_health(target_url, timeout_s=45.0)
        seed = json.loads(seed_file.read_text())

        cmd_k6 = [
            "k6",
            "run",
            "--summary-trend-stats=avg,min,med,max,p(90),p(95),p(99)",
            "--summary-export",
            str(k6_summary_file),
            "-e",
            f"TARGET_URL={target_url}",
            "-e",
            f"PROFILE={profile}",
            "-e",
            f"MODE={mode}",
            "-e",
            f"HOLD_DURATION={hold_duration}",
            "-e",
            f"COLLEGE_ID={seed['college_id']}",
            "-e",
            f"DEPARTMENT_ID={seed['department_id']}",
            "-e",
            f"SECTION_ID={seed['section_id']}",
            "-e",
            f"PYTHON_ASSESSMENT_ID={seed['python_assessment_id']}",
            "-e",
            f"JAVA_ASSESSMENT_ID={seed['java_assessment_id']}",
            "-e",
            f"THINK_SCALE={think_scale}",
            "-e",
            f"DISTRIBUTE_IP={'1' if distribute_ip else '0'}",
            str(K6_SCRIPT),
        ]
        t0 = time.time()
        k6_proc = subprocess.run(cmd_k6, capture_output=True, text=True, check=False)
        elapsed = time.time() - t0
    finally:
        # Ask benchmark WSGI server to shut down gracefully so CPU/RSS metrics flush
        try:
            req = urllib.request.Request(f"{target_url}/__bench_shutdown", data=b"{}", method="POST")
            urllib.request.urlopen(req, timeout=3.0).read()
            srv_proc.wait(timeout=8)
        except Exception:
            try:
                srv_proc.terminate()
                srv_proc.wait(timeout=3)
            except Exception:
                srv_proc.kill()
                srv_proc.wait(timeout=3)
        srv_log_handle.close()

    summary = json.loads(k6_summary_file.read_text()) if k6_summary_file.exists() else {}
    srv_metrics = json.loads(server_metrics_file.read_text()) if server_metrics_file.exists() else {}

    dur = extract_metric_stats(summary, "http_req_duration")
    reqs = extract_metric_stats(summary, "http_reqs")
    fail_rate = extract_metric_stats(summary, "failed_requests")
    http_fail = extract_metric_stats(summary, "http_req_failed")
    dropped = extract_metric_stats(summary, "dropped_iterations")
    reg_d = extract_metric_stats(summary, "registration_duration")
    start_d = extract_metric_stats(summary, "assessment_start_duration")
    ans_d = extract_metric_stats(summary, "save_answer_duration")
    sub_d = extract_metric_stats(summary, "code_submit_duration")
    fin_d = extract_metric_stats(summary, "finalize_duration")
    c_429 = extract_metric_stats(summary, "http_429_throttled")
    c_5xx = extract_metric_stats(summary, "http_5xx_errors")
    c_py = extract_metric_stats(summary, "python_journeys_completed")
    c_java = extract_metric_stats(summary, "java_journeys_completed")
    c_func = extract_metric_stats(summary, "functional_integrity_errors")
    c_leak = extract_metric_stats(summary, "cross_candidate_leaks")
    c_ans_err = extract_metric_stats(summary, "answer_save_errors")
    c_fin_err = extract_metric_stats(summary, "finalize_errors")
    c_rec_err = extract_metric_stats(summary, "recovery_errors")
    login_d = extract_metric_stats(summary, "auth_login_duration")
    rec_d = extract_metric_stats(summary, "session_recovery_duration")
    hb_d = extract_metric_stats(summary, "heartbeat_duration")

    row = {
        "profile": profile,
        "mode": mode,
        "db_engine": db_engine,
        "threads": threads,
        "duration_s": round(elapsed, 2),
        "k6_exit_code": k6_proc.returncode,
        "http_reqs": int(reqs.get("count", 0)),
        "rps": round(float(reqs.get("rate", 0.0)), 2),
        "failed_checks_pct": round(float(fail_rate.get("value", fail_rate.get("rate", 0.0))) * 100.0, 2),
        "http_req_failed_pct": round(float(http_fail.get("value", http_fail.get("rate", 0.0))) * 100.0, 2),
        "http_429": int(c_429.get("count", 0)),
        "http_5xx": int(c_5xx.get("count", 0)),
        "dropped_iters": int(dropped.get("count", 0)),
        "func_errors": int(c_func.get("count", 0)),
        "cross_candidate_leaks": int(c_leak.get("count", 0)),
        "answer_save_errors": int(c_ans_err.get("count", 0)),
        "finalize_errors": int(c_fin_err.get("count", 0)),
        "recovery_errors": int(c_rec_err.get("count", 0)),
        "py_completed": int(c_py.get("count", 0)),
        "java_completed": int(c_java.get("count", 0)),
        "p50_ms": round(float(dur.get("med", 0.0)), 2),
        "p90_ms": round(float(dur.get("p(90)", 0.0)), 2),
        "p95_ms": round(float(dur.get("p(95)", 0.0)), 2),
        "p99_ms": round(float(dur.get("p(99)", 0.0)), 2),
        "reg_p95_ms": round(float(reg_d.get("p(95)", 0.0)), 2),
        "login_p95_ms": round(float(login_d.get("p(95)", 0.0)), 2),
        "start_p95_ms": round(float(start_d.get("p(95)", 0.0)), 2),
        "ans_p95_ms": round(float(ans_d.get("p(95)", 0.0)), 2),
        "hb_p95_ms": round(float(hb_d.get("p(95)", 0.0)), 2),
        "sub_p95_ms": round(float(sub_d.get("p(95)", 0.0)), 2),
        "rec_p95_ms": round(float(rec_d.get("p(95)", 0.0)), 2),
        "fin_p95_ms": round(float(fin_d.get("p(95)", 0.0)), 2),
        "rss_peak_mb": srv_metrics.get("rss_peak_mb", 0.0),
        "cpu_pct": srv_metrics.get("avg_cpu_utilization_pct", 0.0),
        "pg_peak_active_conns": srv_metrics.get("pg_peak_active_conns", 0),
        "pg_peak_total_conns": srv_metrics.get("pg_peak_total_conns", 0),
        "pg_xact_commit": srv_metrics.get("pg_xact_commit", 0),
        "pg_xact_rollback": srv_metrics.get("pg_xact_rollback", 0),
        "pg_cache_hit_pct": srv_metrics.get("pg_cache_hit_pct", 0.0),
    }

    (results_dir / f"{profile}_row.json").write_text(json.dumps(row, indent=2))
    return row


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--tag", required=True)
    parser.add_argument("--profiles", default="10,25,50,100,150,200,250")
    parser.add_argument("--threads", type=int, default=8)
    parser.add_argument("--port", type=int, default=8010)
    parser.add_argument("--db-engine", choices=["sqlite", "postgres"], default="sqlite")
    parser.add_argument("--pg-port", type=int, default=5439)
    parser.add_argument("--pg-db", default="csl_bench_db")
    parser.add_argument("--mode", default="standard")
    parser.add_argument("--hold-duration", default="20m")
    parser.add_argument("--preseed-candidates", type=int, default=0)
    parser.add_argument("--disable-throttles", action="store_true")
    parser.add_argument("--distribute-ip", action="store_true")
    parser.add_argument("--think-scale", type=float, default=0.05)
    args = parser.parse_args()

    profiles = [p.strip() for p in args.profiles.split(",") if p.strip()]
    all_rows = []
    for p in profiles:
        print(f"\n>>> Running [{args.tag}] db={args.db_engine} mode={args.mode} profile={p} threads={args.threads} ...", flush=True)
        row = run_single_profile(
            profile=p,
            threads=args.threads,
            port=args.port,
            tag=args.tag,
            disable_throttles=args.disable_throttles,
            distribute_ip=args.distribute_ip,
            think_scale=args.think_scale,
            db_engine=args.db_engine,
            pg_port=args.pg_port,
            pg_db=args.pg_db,
            mode=args.mode,
            hold_duration=args.hold_duration,
            preseed_candidates=args.preseed_candidates,
        )
        all_rows.append(row)
        print(
            f"    Reqs={row['http_reqs']} ({row['rps']} rps) | Fail={row['failed_checks_pct']}% | "
            f"429={row['http_429']} 5xx={row['http_5xx']} leaks={row['cross_candidate_leaks']} | "
            f"p50={row['p50_ms']}ms p90={row['p90_ms']}ms p95={row['p95_ms']}ms p99={row['p99_ms']}ms | "
            f"RSS={row['rss_peak_mb']}MB CPU={row['cpu_pct']}% PGconns={row['pg_peak_total_conns']} | Py={row['py_completed']} Java={row['java_completed']}",
            flush=True,
        )

    out_summary = PERF_DIR / "results" / args.tag / "suite_summary.json"
    out_summary.write_text(json.dumps(all_rows, indent=2))
    print(f"\nSaved suite summary to {out_summary}")


if __name__ == "__main__":
    main()
