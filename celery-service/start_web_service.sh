#!/usr/bin/env bash
# Configuration B — Render Web Service entrypoint
# Supervises single Celery worker process and serves /health/ on $PORT.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

exec python3 "${SCRIPT_DIR}/health_server.py"
