# CSL Assessment Platform — Dedicated Celery Worker Service

This directory packages the standalone Celery worker deployment options for the CSL Assessment Platform without modifying the main Django web service start command (`csl-backend`).

## Repository Layout

```text
csl-student-module/backend/   # Django project root (config.celery:app)
celery-service/
├── README.md                 # Service overview & quickstart
├── deployment_notes.md       # Detailed Render deployment instructions & caveats
├── health_server.py          # Config B Python supervisor + /health/ endpoint
├── start_worker.sh           # Config A Background Worker startup script
└── start_web_service.sh      # Config B Web Service startup script
```

## Two Deployment Options

### Configuration A — Render Background Worker (Recommended for dedicated steady processing)
- **Root Directory:** `csl-student-module/backend` (or repository root using `bash celery-service/start_worker.sh`)
- **Build Command:** `pip install -r csl-student-module/backend/requirements.txt` (or `pip install -r requirements.txt` if `rootDir: csl-student-module/backend`)
- **Start Command:** `celery -A config worker --loglevel=info --concurrency=1`
- No HTTP server, no open port, no health endpoint required.
- Note: Render Background Workers are paid instances (there is no free tier for `type: worker`).

### Configuration B — Render Web Service + Managed Health Endpoint
- **Root Directory:** `.` (repository root)
- **Build Command:** `pip install -r csl-student-module/backend/requirements.txt`
- **Start Command:** `bash celery-service/start_web_service.sh` (runs `python3 celery-service/health_server.py`)
- **Health Check Path:** `/health/`
- Starts a single managed Celery worker child process and exposes HTTP `/health/` on `$PORT`, returning `200` only while the Celery worker process is alive and `503` if it exits.
- Uses an advisory lock + process group supervision (`SIGTERM`/`SIGINT` forwarding) to prevent duplicate or orphaned worker processes.

## Important Safety Note

By default in Django (`config/settings.py`), `CELERY_TASK_ALWAYS_EAGER` defaults to `True` so configuring `REDIS_URL` alone does **not** queue production jobs into an unstarted worker. Only set `CELERY_TASK_ALWAYS_EAGER=False` on `csl-backend` after confirming this worker service is running and healthy in Render logs.
