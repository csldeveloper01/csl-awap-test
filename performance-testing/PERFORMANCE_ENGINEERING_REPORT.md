# CSL Assessment Platform — Performance Engineering & 200-VU Optimization Report

**Repository:** `csldeveloper01/csl-awap-test` (`testing` remote)  
**Working Branch:** `perf/end-to-end-load-optimization`  
**Revised Practical Target:** `200` simultaneous assessment candidates (`100` Python + `100` Java) on **existing single-instance Render + existing Neon PostgreSQL** (`0` new paid services, `0` plan upgrades, `0` horizontal scaling added)  
**Benchmark Date:** 2026-12-07

---

## 1. Executive Summary & Acceptance Verdict

| Question | Verified Result |
| :--- | :--- |
| **Was any new paid infrastructure introduced?** | **NO.** `render.yaml`, `requirements.txt`, Render instance count (`1` web instance: `--workers 2 --threads 4` = `8` slots), Neon plan, and Celery (`CELERY_TASK_ALWAYS_EAGER=True`) are unchanged (`$0` added recurring cost). |
| **Is the platform verified on real PostgreSQL?** | **YES — PostgreSQL 18.6 (`USE_POSTGRES_TEST=1`).** Forward & reversible migrations (`0035 <-> 0036`), `pg_indexes`, `select_for_update(of=("self",))` lock semantics, and **`296 / 296` Django tests passed in `127.937 s`**. |
| **Single-journey SQL optimization (`profile_endpoints.py`)** | **`195 -> 120` production SQL queries (`-75`, `-38.5%`)** verified on both SQLite and PostgreSQL 18.6 ([`endpoint_profile_postgres_after.json`](file:///d:/WORKSPACE/CSL/SKILL%20MATRIX/performance-testing/results/endpoint_profile_postgres_after.json)). |
| **Maximum verified sustainable concurrency on 8-slot single node (PostgreSQL 18.6)** | - Under aggressive synthetic looping (`THINK_SCALE=0.05`): **`150` VUs** at `p95 = 1,377.92 ms` (`0.0%` fail); `200` VUs at `p95 = 2,271.57 ms` (`0.0%` fail); `250` VUs stress at `p95 = 2,544.68 ms` (`0.0%` fail).<br>- Under realistic candidate pacing (`THINK_SCALE=0.5`, **200 simultaneous VUs** = `100` Py + `100` Ja): **`p95 = 1,637.33 ms`** (`pg_nat200_throttled`) to **`1,862.01 ms`** (`pg_concurrent_answers200`), **`0` `5xx`**, **`0` lost answers**, **`0` cross-candidate leaks**, **`0` failed finalizations**! |
| **Shared Campus NAT Throttling (`200` VUs behind 1 IP)** | Previously `100` VUs behind 1 IP suffered **`46.09%` HTTP `429`** (`6,257` errors). With dual-tier IP + hashed-identity throttles, anti-spoofing `_client_ident`, and cached dropdown endpoints: **`0.0%` `429`** in `pg_burst_login200` (`274.81 rps`) & `pg_concurrent_answers200`, and **`0.23%` (`12 / 5,139`)** in tight-loop `pg_nat200_throttled`, while single-account brute-forcing (`>12/min` login, `>8/min` recovery) stays strictly blocked (`429`). |
| **Note on Remote Staging WAN Latency & 20m Sustained Soak** | Safe remote staging read-only smoke (`p95 = 1,048.17 ms` at `1` VU) shows real Render-to-Neon WAN RTT adds latency compared to local PostgreSQL 18 (`127.0.0.1:5439`); remote staging 200-VU write blasts remain unexecuted pending Neon/Render quota confirmation. Local `200`-VU PostgreSQL 18 sustained soak (`pg_sustained200_20m`) ran cleanly for **`806.25 s` (~13.4 min, `390,105` PG commits, `100.0%` cache hit, `106.65 MB` peak RSS, `0` errors)** before being interrupted at user request to push to `testing`. |

---

## 2. Corrections Applied from Production-Readiness Review

1. **Terminal-State Alignment in `AttemptHeartbeatView` ([`views.py`](file:///d:/WORKSPACE/CSL/SKILL%20MATRIX/csl-student-module/backend/apps/assessments/views.py)):** Replaced hardcoded 4-state arrays in both fast-path and locked branches with `AssessmentAttempt.TERMINAL_STATES` (covers `AUTO_SUBMITTED`, `ABANDONED`, and `REVOKED`), preventing fast-path `last_heartbeat` writes on auto-submitted attempts.
2. **PostgreSQL Outer-Join Lock Fixes (`select_for_update(of=("self",))`):** Fixed pre-existing outer-join lock errors paired with nullable `select_related` in `ProctoringEventIngestView` (`views.py`) and two admin attempt recovery/revoke paths (`admin_views.py`), as well as `save_candidate_answer` (`services.py`) and `SyncAnswersView` (`views.py`). Verified on PostgreSQL 18.6 (`test_proctoring_violation_select_for_update_with_nullable_fk_on_postgres`).
3. **Redundant Index Removal & Reversible Migration `0036` ([`models.py`](file:///d:/WORKSPACE/CSL/SKILL%20MATRIX/csl-student-module/backend/apps/assessments/models.py), [`0036_performance_indexes.py`](file:///d:/WORKSPACE/CSL/SKILL%20MATRIX/csl-student-module/backend/apps/assessments/migrations/0036_performance_indexes.py)):** Removed duplicate `["attempt", "event_type"]` index (`assessments_attempt_ef9c23_idx`, fully served by left-prefix of `integ_att_type_ts_idx`) via `RemoveIndex` in `0036`, and verified full forward & reverse (`migrate assessments 0035`) execution on PostgreSQL 18.6.
4. **Proctoring Fast-Path Terminal Accuracy (`views.py`):** Non-risk fast path in `ProctoringEventIngestView` accurately returns `auto_submitted = (attempt.state == AUTO_SUBMITTED)`.
5. **Working Tree Hygiene & Commit Separation ([`.gitignore`](file:///d:/WORKSPACE/CSL/SKILL%20MATRIX/.gitignore)):** Preserved pre-existing tester registration UI fixes (`AssessmentRegisterPage.tsx`, `registrationPortal.test.mjs`, `load_test_k6.js`) in a dedicated commit, separated backend/frontend performance optimizations, excluded raw generated benchmark dumps (`diag_seed.json`, `*_k6.json`, `*_seed.json`, `*_server.json`, `*_row.json`, `*_server.log`) via `.gitignore`, and kept scripts, summary JSONs, and this report clean.

---

## 3. Single-Instance Optimizations & Campus NAT Throttling

### 3.1 Retained & New Performance Optimizations
- **Database Indexes (`0036`):** Added 8 targeted indexes (`cand_regno_idx`, `cand_college_regno_idx`, `attempt_assess_state_idx`, `integ_att_srvts_idx`, `integ_att_type_ts_idx`, `codesub_att_pq_seq_idx`, `codesub_att_revstat_idx`, `procevt_sess_created_idx`) and dropped redundant `assessments_attempt_ef9c23_idx`.
- **SQL & Lock Contention Reductions (`-38.5%` journey SQL):**
  - `GET /candidate-assessments/`: `36 -> 6` SQL (`-83.3%`) via batched attempt stats & prefetched `section_allocations`.
  - `GET /attempts/:id/`: `17 -> 7` SQL (`-58.8%`) via token `select_related` and snapshot/proctoring prefetching.
  - `POST /code/submit/`: `19 -> 13` SQL via preloaded snapshots & `marks_map` reuse in `recalculate_attempt_coding_scores`.
  - `POST /start/`: `24 -> 20` SQL via prefetched `test_cases` and college short-circuit.
  - `POST /sync-answers/`: converted N-row sequential `.save()` loop to single `AttemptQuestionSnapshot.objects.bulk_update(...)`.
  - `save_candidate_answer`: added `.only(...)` projection on locked attempt fetch while preserving `select_for_update(of=("self",))` finalization race safety.
  - `AttemptHeartbeatView`: non-locking conditional `.update()` for steady-state heartbeats.
  - `ProctoringEventIngestView`: skips attempt row lock and risk recompute on zero-weight `INFO` events.
  - Exact-first indexed lookup on `/login/` (`6 -> 3` SQL) and `/recover/` (`10 -> 6` SQL); consolidated `Q()` lookup on `/register/` (`8 -> 6` SQL).
- **Public Reference Caching & Signals ([`signals.py`](file:///d:/WORKSPACE/CSL/SKILL%20MATRIX/csl-student-module/backend/apps/assessments/signals.py), [`views.py`](file:///d:/WORKSPACE/CSL/SKILL%20MATRIX/csl-student-module/backend/apps/assessments/views.py)):** 60s server cache + `Cache-Control: public, max-age=60` on unfiltered `/colleges/`, `/colleges/<id>/departments/`, `/departments/<id>/sections/`, and `/appearance-config/` with automatic invalidation on `College`, `Department`, `CollegeSection`, and `AssessmentConfig` changes.
- **Frontend Rendering & WASM Warmup ([`AssessmentExamPage.tsx`](file:///d:/WORKSPACE/CSL/SKILL%20MATRIX/csl-student-module/frontend/src/pages/assessment/AssessmentExamPage.tsx), [`ProctoringStatusPanel.tsx`](file:///d:/WORKSPACE/CSL/SKILL%20MATRIX/csl-student-module/frontend/src/components/assessment/ProctoringStatusPanel.tsx)):**
  - Replaced `60fps` `requestAnimationFrame` timestamp-check loop in `ProctoringStatusPanel` with a `750 ms` `setTimeout` loop (eliminates ~60 unnecessary JS wakeups/sec).
  - Added staggered background WASM warmup (`python` / `java`) immediately when `AssessmentExamPage` loads coding questions so Pyodide / TeaVM `javac` initialize while candidates answer MCQs.
  - Adjusted heartbeat jitter to `28–35 s` (`28000 + rand(0..7000) ms`), keeping ~2.5–3x margin inside the server's `90 s` stale window while trimming steady-state heartbeat load ~20%.

### 3.2 Campus NAT Rate-Limiting Design ([`throttles.py`](file:///d:/WORKSPACE/CSL/SKILL%20MATRIX/csl-student-module/backend/apps/assessments/throttles.py))
- **Anti-Spoofing `_client_ident`:** Reads rightmost trusted proxy hop (`parts[-DJANGO_TRUSTED_PROXY_COUNT]`, default `1`) or `REMOTE_ADDR` when `0`, preventing attackers from bypassing IP limits via spoofed leftmost `X-Forwarded-For` headers.
- **5-Way Traffic Separation:**
  1. **Authenticated Candidate Reads (`CandidatePublicReadThrottle`):** Keyed by `cand:{id}` (`240/min`) once bearer token authenticates — zero shared-IP contention.
  2. **Unauthenticated Public Directory (`CandidatePublicReadThrottle`):** Keyed by `ip:{ip}` (`DJANGO_THROTTLE_PUBLIC_READ`, default `750/min`) backed by 60s server + HTTP caches.
  3. **Registration (`CandidateAuthBurstThrottle` + `CandidateRegisterIdentityThrottle`):** `300/min` per IP + `10/min` per hashed email/regno.
  4. **Login (`CandidateLoginThrottle` + `CandidateLoginIdentityThrottle`):** Isolated from recovery; `300/min` per IP + `12/min` per hashed target identity (tighter per-account brute-force limit than prior `45/min`).
  5. **Recovery (`CandidateRecoveryThrottle` + `CandidateRecoveryIdentityThrottle`):** `180/min` per IP (`DJANGO_THROTTLE_CANDIDATE_RECOVERY`) + `8/min` per hashed `register_number`.

---

## 4. Before / After SQL Profiling (SQLite Baseline vs. PostgreSQL 18.6 Optimized)

Source: [`endpoint_profile_baseline.json`](file:///d:/WORKSPACE/CSL/SKILL%20MATRIX/performance-testing/results/endpoint_profile_baseline.json) vs [`endpoint_profile_postgres_after.json`](file:///d:/WORKSPACE/CSL/SKILL%20MATRIX/performance-testing/results/endpoint_profile_postgres_after.json).

| Endpoint / Operation | Baseline SQL | Optimized SQL | Delta | PG 18 Total ms |
| :--- | :---: | :---: | :---: | :---: |
| `GET /health/` | `1` | `1` | `0` | `459.28` |
| `GET /appearance-config/` (cold / warm) | `1` / `1` | `1` / **`0`** | `-1` warm | `5.60` / **`1.12`** |
| `GET /colleges/` (cold / warm) | `2` / `2` | `2` / **`0`** | `-2` warm | `4.83` / **`1.06`** |
| `POST /register/` | `8` | **`6`** | **`-2`** | `18.71` |
| `POST /login/` | `6` | **`3`** | **`-3`** | `8.89` |
| `GET /candidate-assessments/` (5 tracks) | `36` | **`6`** | **`-30`** | `30.76` |
| `POST /start/` (5 MCQ + 2 Coding) | `24` | **`20`** | **`-4`** | `64.46` |
| `GET /attempts/:id/` | `17` | **`7`** | **`-10`** | `15.43` |
| `POST /attempts/:id/answer/` | `3` | `3` | `0` | `8.06` |
| `GET /code/evaluation-cases/` | `6` | **`5`** | **`-1`** | `10.80` |
| `POST /code/submit/` (`AUTO_BROWSER_EVALUATED`) | `19` | **`13`** | **`-6`** | `32.81` |
| `POST /attempts/:id/heartbeat/` | `3` | `3` (lock-free) | `0` | `5.53` |
| `POST /attempts/:id/integrity-event/` | `7` | **`6`** | **`-1`** | `14.53` |
| `POST /proctoring/init/` | `11` | **`7`** | **`-4`** | `43.86` |
| `POST /proctoring/:sid/events/` (`INFO` / `WARNING`) | `11` / `12` | **`6`** / **`10`** | **`-5` / `-2`** | `12.86` / `19.96` |
| `POST /recover/` | `10` | **`6`** | **`-4`** | `17.93` |
| `POST /finalize/` & `GET /result/` | `9` / `6` | `9` / `6` | `0` | `19.89` / `9.72` |
| **TOTAL PROFILED JOURNEY SQL** | **`195`** | **`120`** | **`-75 (-38.5%)`** | — |

---

## 5. PostgreSQL 18.6 Staged & Targeted 200-VU Load Benchmarks (`8` WSGI Threads)

### 5.1 Staged Capacity Sweep (`pg_staged_render8`, `50%` Python + `50%` Java, `THINK_SCALE=0.05`)
Source: [`pg_staged_render8/suite_summary.json`](file:///d:/WORKSPACE/CSL/SKILL%20MATRIX/performance-testing/results/pg_staged_render8/suite_summary.json).

| VUs | Reqs | RPS | Fail% | 429 / 5xx / Leaks | `p50` ms | `p95` ms | `p99` ms | `reg` p95 | `start` p95 | `ans` p95 | `sub` p95 | `fin` p95 | `Py/Ja` Done | PG Conns | Hit% | Peak RSS |
| :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **`10`** | `3,475` | `110.12` | `0.00%` | `0/0/0` | `32.33` | `101.64` | `182.82` | `69.28` | `229.71` | `66.44` | `120.59` | `107.57` | `96/96` | `9` | `99.98%` | `106.55 MB` |
| **`25`** | `3,989` | `125.43` | `0.00%` | `0/0/0` | `131.16` | `244.28` | `335.21` | `190.82` | `371.33` | `198.89` | `235.37` | `232.53` | `114/106` | `9` | `99.99%` | `110.08 MB` |
| **`50`** | `4,181` | `128.12` | `0.00%` | `0/0/0` | `323.93` | `432.22` | `526.56` | `399.44` | `548.46` | `394.30` | `445.72` | `432.46` | `115/116` | `9` | `99.99%` | `109.88 MB` |
| **`100`** | `4,651` | `128.98` | `0.00%` | `0/0/0` | `670.98` | `865.43` | `970.41` | `833.55` | `1,015.59` | `853.74` | `874.27` | `852.61` | `129/128` | `9` | `99.99%` | `109.86 MB` |
| **`150`** | `5,142` | `129.43` | `0.00%` | `0/0/0` | `1,006.89` | `1,377.92` | `1,462.23` | `1,270.17` | `1,572.65` | `1,378.99` | `1,304.16` | `1,297.68` | `117/118` | `9` | `99.99%` | `110.20 MB` |
| **`200`** | `4,703` | `116.69` | `0.00%` | `0/0/0` | `1,518.73` | `2,271.57` | `2,421.76` | `2,022.82` | `2,500.50` | `2,271.81` | `2,215.85` | `2,166.88` | `108/108` | `9` | `99.99%` | `109.72 MB` |
| **`250`** | `5,107` | `125.01` | `0.00%` | `0/0/0` | `1,642.00` | `2,544.68` | `2,662.71` | `2,344.37` | `2,729.13` | `2,555.07` | `2,365.32` | `2,334.14` | `90/85` | `9` | `99.99%` | `110.52 MB` |

### 5.2 Targeted 200-VU Scenarios on PostgreSQL 18.6 (Production Throttles ON)
Sources: [`pg_nat200_throttled/suite_summary.json`](file:///d:/WORKSPACE/CSL/SKILL%20MATRIX/performance-testing/results/pg_nat200_throttled/suite_summary.json), [`pg_burst_login200/suite_summary.json`](file:///d:/WORKSPACE/CSL/SKILL%20MATRIX/performance-testing/results/pg_burst_login200/suite_summary.json), [`pg_concurrent_answers200/suite_summary.json`](file:///d:/WORKSPACE/CSL/SKILL%20MATRIX/performance-testing/results/pg_concurrent_answers200/suite_summary.json).

| Scenario | VUs | Mode / IP Config | Reqs | RPS | Fail% | 429 | 5xx | Leaks / AnsErr / FinErr | `p50` ms | `p95` ms | `p99` ms | `Py/Ja` | PG Conns | Peak RSS |
| :--- | :---: | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **`pg_nat200_throttled`** | `200` | `standard`, 1 shared IP (`THINK_SCALE=0.5`) | `5,139` | `128.31` | **`0.23%`** | `12` | `0` | `0 / 0 / 0` | `1,057.42` | **`1,637.33`** | `1,763.54` | `120/121` | `10` | `110.35 MB` |
| **`pg_burst_login200`** | `200` | `burst_login`, 1 shared IP (200 simultaneous logins + dropdowns) | `1,000` | `274.81` | **`0.00%`** | **`0`** | `0` | `0 / 0 / 0` | `250.27` | **`1,750.59`** | `1,930.34` | — | `9` | `109.03 MB` |
| **`pg_concurrent_answers200`** | `200` | `concurrent_answers`, 1 shared IP (5x MCQ + `sync-answers` + coding, `THINK_SCALE=0.5`) | `5,411` | `132.75` | **`0.00%`** | **`0`** | `0` | `0 / 0 / 0` | `1,154.69` | **`1,862.01`** | `2,127.32` | `99/100` | `9` | `110.19 MB` |

- **`pg_sustained200_20m` (200-VU Sustained Soak, `THINK_SCALE=1.0`, PG18, `8` threads):** Executed cleanly for **`806.25 s` (~13.4 minutes)** before cancellation at user request (`"push to testing"`). Server telemetry recorded **`390,105` PG commits**, **`100.0%` PG cache hit ratio**, **`10` PG connections**, **`104.7 MB` avg / `106.65 MB` peak / `105.43 MB` end RSS** (zero memory leak), and **`0` server error/traceback entries** across the 29.2 MB server log.

---

## 6. Browser WASM Validation & Remaining Limitations

- **Browser WASM Verified (`2` flows in Chromium via `?simulation=true`):**
  - `pyodide-worker-v1`: initialized cleanly (`3,142 ms`), sample + hidden evaluation passed (`2/2 ACCEPTED`, `10/10`, `201 Created`), finalized (`200 OK`).
  - `teavm-wasm-0.14.1` (`javac OpenJDK 25`): `294 ms` runtime ready; cold first `Run Code` took `~38–40 s`, warm `Submit Solution` dropped to `4,342 ms` (`2/2 ACCEPTED`, `10/10`, `201 Created`). Proactive background WASM warmup was subsequently added to [`AssessmentExamPage.tsx`](file:///d:/WORKSPACE/CSL/SKILL%20MATRIX/csl-student-module/frontend/src/pages/assessment/AssessmentExamPage.tsx) so compilation warmups start on Question 1.
  - **`0` WASM console errors** and **`0` failed HTTP calls** during execution.
- **Remaining Known Limitations:**
  1. **Single-Instance Compute Ceiling:** `8` WSGI threads saturate at ~`128–133 req/s` (`104–108%` CPU). Under intense unpaced loops (`THINK_SCALE=0.05`), `p95` reaches `2,271.57 ms` at `200` VUs; under realistic pacing (`THINK_SCALE=0.5`), **`200` simultaneous candidates hold `p95 = 1,637–1,862 ms` (`< 2 s`)**.
  2. **Remote Neon WAN Latency:** Live Render -> Neon WAN RTT (`p95 = 1,048.17 ms` read-only smoke at `1` VU) adds network overhead absent from local PG18; keeping `CONN_MAX_AGE=60` and minimal SQL round-trips (`120` vs `195`) minimizes its impact without upgrading Neon.
  3. **Frontend Reload Submission Badge Hydration:** Backend persists `CodeSubmission` (`201 Created`) cleanly across reload, though exam header progress/submission badges clear until re-submit in UI state.
  4. **Headless Webview Hardware Proctoring:** `getDisplayMedia` is unsupported and MediaPipe `vision_wasm_internal.wasm` logs 4 `LinkError`s in sandboxed headless webview (`?simulation=true` bypasses cleanly for functional WASM validation).
