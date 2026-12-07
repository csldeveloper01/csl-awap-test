import json
import sys
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parents[2]
RESULTS_DIR = BASE_DIR / "performance-testing" / "results"


def print_tags(tags):
    print(
        f"{'Tag':<22} | {'Prof':<5} | {'Reqs':>5} | {'RPS':>6} | {'Fail%':>5} | {'429':>4} | {'5xx':>3} | "
        f"{'p50':>7} | {'p95':>8} | {'p99':>8} | {'reg95':>7} | {'strt95':>7} | {'ans95':>7} | {'sub95':>7} | {'fin95':>7} | {'Py/Ja':>7} | {'RSS':>6}"
    )
    print("-" * 165)
    for tag in tags:
        p = RESULTS_DIR / tag / "suite_summary.json"
        if not p.exists():
            continue
        rows = json.loads(p.read_text())
        for r in rows:
            print(
                f"{tag:<22} | {r['profile']:<5} | {r['http_reqs']:>5} | {r['rps']:>6.1f} | {r['failed_checks_pct']:>5.2f} | "
                f"{r['http_429']:>4} | {r['http_5xx']:>3} | {r['p50_ms']:>7.1f} | {r['p95_ms']:>8.1f} | {r['p99_ms']:>8.1f} | "
                f"{r['reg_p95_ms']:>7.1f} | {r['start_p95_ms']:>7.1f} | {r['ans_p95_ms']:>7.1f} | {r['sub_p95_ms']:>7.1f} | "
                f"{r['fin_p95_ms']:>7.1f} | {r['py_completed']:>3}/{r['java_completed']:<3} | {r['rss_peak_mb']:>6.1f}"
            )


def print_sql_diff(base_path: Path, after_path: Path):
    b = json.loads(base_path.read_text())
    a = json.loads(after_path.read_text())
    print(f"\n{'Endpoint / Operation':<58} | {'Status':>6} | {'Base SQL':>8} | {'Opt SQL':>7} | {'Delta':>6} | {'Base ms':>7} | {'Opt ms':>7}")
    print("-" * 116)
    tot_b = 0
    tot_a = 0
    for r1, r2 in zip(b, a):
        d = r2["sql_queries_prod"] - r1["sql_queries_prod"]
        tot_b += r1["sql_queries_prod"]
        tot_a += r2["sql_queries_prod"]
        print(
            f"{r1['step']:<58} | {r2['status_code']:>6} | {r1['sql_queries_prod']:>8} | {r2['sql_queries_prod']:>7} | "
            f"{d:>+6} | {r1['total_ms']:>7.2f} | {r2['total_ms']:>7.2f}"
        )
    print("-" * 116)
    print(f"{'TOTAL PROFILED JOURNEY SQL':<58} | {'':>6} | {tot_b:>8} | {tot_a:>7} | {tot_a - tot_b:>+6} |")


if __name__ == "__main__":
    if len(sys.argv) > 1 and sys.argv[1] == "--sql":
        print_sql_diff(RESULTS_DIR / "endpoint_profile_baseline.json", RESULTS_DIR / "endpoint_profile_after.json")
    else:
        tags = sys.argv[1:] or ["baseline_render8", "baseline_render8_high", "baseline_nat_throttle", "baseline_scaled64"]
        print_tags(tags)
