# Celery & Upstash Redis Deployment Notes (Render)

## 1. Service Comparison: Background Worker vs. Web Service

| Aspect | Configuration A: Render Background Worker | Configuration B: Render Web Service (`health_server.py`) |
|---|---|---|
| Render Service Type | `Background Worker` (`type: worker`) | `Web Service` (`type: web`) |
| Pricing Tier | **Paid only** (Render Background Workers are NOT available on the Free plan) | Free tier available, or Paid Starter+ |
| Sleep / Spin-down | Never sleeps on inactivity | Free tier spins down after ~15 min without inbound HTTP traffic (delayed task processing until woken) |
| Port / Health Check | No port, no HTTP server, no `/health/` endpoint | Listens on `$PORT`; Render polls `GET /health/` |
| Shutdown Handling | Direct `SIGTERM` sent to Celery main process | Supervisor traps `SIGTERM`/`SIGINT`, forwards to worker process group, waits cleanly before exit |

---

## 2. Upstash Redis Environment Variables

Copy your Upstash TLS URL (`rediss://default:<PASSWORD>@<HOST>:<PORT>`) into Render environment variables **without hardcoding credentials in Git**:

### Main Django Web Service (`csl-backend`)
Do **not** change `csl-backend`'s existing startCommand (`gunicorn config.wsgi:application ...`).

| Variable | Value |
|---|---|
| `REDIS_URL` | `rediss://default:<UPSTASH_PASSWORD>@<HOST>:<PORT>` |
| `CELERY_BROKER_URL` | Same `rediss://...` URL (or leave unset to inherit `REDIS_URL`) |
| `CELERY_RESULT_BACKEND` | Same `rediss://...` URL (or leave unset to inherit `CELERY_BROKER_URL`) |
| `CELERY_TASK_ALWAYS_EAGER` | `"True"` initially; switch to `"False"` only **after** Celery worker is live |

### Celery Service (Config A or Config B)
Share the same database, secret, and Redis variables (`DATABASE_URL`, `DJANGO_SECRET_KEY`, `DJANGO_SETTINGS_MODULE=config.settings`, `DJANGO_DEBUG=False`, `REDIS_URL`, `CELERY_BROKER_URL`, `CELERY_RESULT_BACKEND`, `CELERY_TASK_ALWAYS_EAGER=False`).

---

## 3. Exact Render Setup Steps

### Option A — Background Worker (Paid)
1. Render Dashboard -> **New +** -> **Background Worker**.
2. Connect `csldeveloper01/csl-awap-test` (`phase-1-testing` for testing).
3. **Root Directory:** `csl-student-module/backend`
4. **Build Command:** `pip install -r requirements.txt`
5. **Start Command:** `celery -A config worker --loglevel=info --concurrency=1`
6. Add environment variables listed above (`CELERY_TASK_ALWAYS_EAGER=False` on the worker).

### Option B — Web Service with `/health/` Supervisor
1. Render Dashboard -> **New +** -> **Web Service**.
2. Connect `csldeveloper01/csl-awap-test` (`phase-1-testing` for testing).
3. **Root Directory:** *(leave blank / `.`)*
4. **Build Command:** `pip install -r csl-student-module/backend/requirements.txt`
5. **Start Command:** `bash celery-service/start_web_service.sh`
6. **Health Check Path:** `/health/`

---

## 4. Verifying Redis & Celery in Render Logs

1. Deploy the Celery service first and inspect **Logs**:
   - Look for: `celery@<host> ready.`
   - Confirm transport is `rediss://...:***@...` with TLS enabled (no connection/SSL handshake errors).
   - For Option B, also verify `Health server listening on 0.0.0.0:... serving /health/` and HTTP `200` health probe status in Render Events.
2. Verify Django `/health/` returns `"database": "healthy"` and `"redis": "ok"` (never exposes URLs or credentials).
3. Only after step 1 & 2 succeed, update `CELERY_TASK_ALWAYS_EAGER=False` on `csl-backend` and trigger a heavy export/analytics background action to confirm `[...]: Task apps.assessments.tasks.* succeeded` in Celery logs.
4. Keep `CELERY_TASK_ALWAYS_EAGER=True` whenever no worker service is active so background endpoints fall back safely to synchronous execution.
