#!/usr/bin/env python3
"""
Configuration B — Render Web Service Supervisor + Health Server.

Runs a single Celery worker subprocess (`celery -A config worker --loglevel=info --concurrency=1`)
alongside a lightweight HTTP server on 0.0.0.0:$PORT exposing GET /health/.

Guarantees:
- Returns HTTP 200 ONLY while the Celery worker process is alive.
- Returns HTTP 503 if the Celery worker exits unexpectedly (no silent healthy lies).
- Forwards SIGTERM/SIGINT cleanly to the Celery worker process group and prevents orphans.
- Enforces single-worker execution inside the container using an advisory file lock.
- Never exposes secrets or environment variables in HTTP responses or logs.
"""
import json
import logging
import os
import signal
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

try:
    import fcntl
except ImportError:  # Windows local inspection/testing fallback
    fcntl = None

logging.basicConfig(
    level=os.getenv("DJANGO_LOG_LEVEL", "INFO"),
    format="[%(asctime)s] %(levelname)s celery-supervisor: %(message)s",
)
logger = logging.getLogger("celery-supervisor")

SCRIPT_DIR = Path(__file__).resolve().parent
REPO_ROOT = SCRIPT_DIR.parent
BACKEND_DIR = REPO_ROOT / "csl-student-module" / "backend"
LOCK_FILE_PATH = Path(os.getenv("CELERY_SUPERVISOR_LOCK_FILE", "/tmp/csl_celery_worker.lock"))


class CeleryWorkerSupervisor:
    """Manages exactly one Celery worker child process cleanly across signals."""

    def __init__(self, backend_dir: Path):
        self.backend_dir = backend_dir
        self._proc: subprocess.Popen | None = None
        self._lock = threading.Lock()
        self._shutting_down = False
        self._lock_fd = None

    def acquire_instance_lock(self) -> None:
        if fcntl is None:
            return
        LOCK_FILE_PATH.parent.mkdir(parents=True, exist_ok=True)
        fd = open(LOCK_FILE_PATH, "w", encoding="utf-8")
        try:
            fcntl.flock(fd.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as exc:
            fd.close()
            raise RuntimeError("Another Celery supervisor worker instance already holds the lock.") from exc
        fd.write(str(os.getpid()))
        fd.flush()
        self._lock_fd = fd

    def release_instance_lock(self) -> None:
        if self._lock_fd is not None:
            try:
                if fcntl is not None:
                    fcntl.flock(self._lock_fd.fileno(), fcntl.LOCK_UN)
            except OSError:
                pass
            try:
                self._lock_fd.close()
            except OSError:
                pass
            self._lock_fd = None

    def start(self) -> None:
        if not self.backend_dir.is_dir():
            raise FileNotFoundError(f"Django backend directory not found: {self.backend_dir}")

        if not (os.getenv("CELERY_BROKER_URL", "").strip() or os.getenv("REDIS_URL", "").strip()):
            raise RuntimeError("REDIS_URL or CELERY_BROKER_URL must be configured.")

        with self._lock:
            if self._proc is not None and self._proc.poll() is None:
                logger.warning("Celery worker process already active (pid=%s); skipping duplicate spawn.", self._proc.pid)
                return

            cmd = [
                sys.executable,
                "-m",
                "celery",
                "-A",
                "config",
                "worker",
                "--loglevel=info",
                "--concurrency=1",
            ]
            popen_kwargs = {
                "cwd": str(self.backend_dir),
                "env": os.environ.copy(),
            }
            if os.name == "posix":
                popen_kwargs["start_new_session"] = True

            logger.info("Starting managed Celery worker subprocess in %s", self.backend_dir)
            self._proc = subprocess.Popen(cmd, **popen_kwargs)
            logger.info("Celery worker started with pid=%s", self._proc.pid)

    def status(self) -> tuple[bool, dict]:
        with self._lock:
            if self._shutting_down:
                return False, {"status": "shutting_down", "worker": "stopping"}
            if self._proc is None:
                return False, {"status": "unhealthy", "worker": "not_started"}
            code = self._proc.poll()
            if code is None:
                return True, {"status": "ok", "worker": "alive", "concurrency": 1}
            return False, {"status": "unhealthy", "worker": "exited", "exit_code": code}

    def stop(self, timeout_seconds: float = 20.0) -> None:
        with self._lock:
            self._shutting_down = True
            proc = self._proc

        if proc is None:
            self.release_instance_lock()
            return

        if proc.poll() is None:
            logger.info("Sending graceful SIGTERM to Celery worker (pid=%s)...", proc.pid)
            try:
                if os.name == "posix" and hasattr(os, "killpg"):
                    os.killpg(os.getpgid(proc.pid), signal.SIGTERM)
                else:
                    proc.terminate()
            except ProcessLookupError:
                pass
            except Exception as exc:
                logger.warning("SIGTERM delivery warning: %s", exc)

            deadline = time.monotonic() + timeout_seconds
            while proc.poll() is None and time.monotonic() < deadline:
                time.sleep(0.25)

            if proc.poll() is None:
                logger.error("Celery worker did not exit within %.1fs; forcing SIGKILL.", timeout_seconds)
                try:
                    if os.name == "posix" and hasattr(os, "killpg"):
                        os.killpg(os.getpgid(proc.pid), signal.SIGKILL)
                    else:
                        proc.kill()
                except ProcessLookupError:
                    pass
                proc.wait(timeout=5)

        logger.info("Celery worker stopped (exit_code=%s).", proc.returncode)
        self.release_instance_lock()


def make_handler(supervisor: CeleryWorkerSupervisor):
    class HealthHandler(BaseHTTPRequestHandler):
        def log_message(self, format: str, *args) -> None:  # noqa: A002
            if args and len(args) >= 2 and str(args[1]) != "200":
                logger.warning("HTTP %s", format % args)

        def do_GET(self) -> None:
            path = self.path.split("?", 1)[0]
            if path in ("/health/", "/health"):
                healthy, payload = supervisor.status()
                body = json.dumps(payload).encode("utf-8")
                self.send_response(200 if healthy else 503)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.send_header("Cache-Control", "no-store")
                self.end_headers()
                self.wfile.write(body)
                return

            body = json.dumps({"detail": "Not found"}).encode("utf-8")
            self.send_response(404)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

    return HealthHandler


def main() -> int:
    port = int(os.getenv("PORT", "10000"))
    supervisor = CeleryWorkerSupervisor(BACKEND_DIR)
    supervisor.acquire_instance_lock()
    supervisor.start()

    server = ThreadingHTTPServer(("0.0.0.0", port), make_handler(supervisor))
    shutdown_event = threading.Event()

    def handle_signal(signum, _frame):
        logger.info("Received signal %s; shutting down HTTP server and Celery worker cleanly...", signum)
        shutdown_event.set()
        threading.Thread(target=server.shutdown, daemon=True).start()

    signal.signal(signal.SIGTERM, handle_signal)
    signal.signal(signal.SIGINT, handle_signal)

    def watch_worker():
        while not shutdown_event.is_set():
            healthy, payload = supervisor.status()
            if not healthy and payload.get("worker") == "exited":
                logger.error(
                    "Managed Celery worker exited unexpectedly (exit_code=%s). Marking /health/ unhealthy.",
                    payload.get("exit_code"),
                )
                break
            shutdown_event.wait(2.0)

    threading.Thread(target=watch_worker, daemon=True).start()
    logger.info("Health server listening on 0.0.0.0:%s serving /health/", port)

    try:
        server.serve_forever()
    finally:
        supervisor.stop(timeout_seconds=20.0)
        server.server_close()

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
