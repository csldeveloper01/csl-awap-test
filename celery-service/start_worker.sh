#!/usr/bin/env bash
# Configuration A — Render Background Worker entrypoint
# Runs Celery directly with exec so SIGTERM triggers graceful warm shutdown.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
BACKEND_DIR="${REPO_ROOT}/csl-student-module/backend"

if [[ -z "${CELERY_BROKER_URL:-${REDIS_URL:-}}" ]]; then
  echo "ERROR: REDIS_URL or CELERY_BROKER_URL must be set before starting Celery worker." >&2
  exit 1
fi

cd "${BACKEND_DIR}"

exec celery -A config worker --loglevel=info --concurrency=1
