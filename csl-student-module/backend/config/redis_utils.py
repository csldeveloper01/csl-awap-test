"""
Safe Upstash Redis & Celery configuration helpers.
Handles TLS (rediss://) certificate verification, connection timeouts,
key prefix separation, temporary unavailability logging, and credential redaction.
"""
import importlib.util
import logging
import ssl
from urllib.parse import urlsplit, urlunsplit

logger = logging.getLogger(__name__)


def redact_url_credentials(url: str) -> str:
    """Return connection URL with password/credentials masked for safe logging."""
    raw = (url or "").strip()
    if not raw:
        return ""
    try:
        parsed = urlsplit(raw)
        if parsed.password is None and parsed.username is None:
            return raw
        host_port = parsed.hostname or ""
        if parsed.port:
            host_port = f"{host_port}:{parsed.port}"
        auth = ""
        if parsed.username:
            auth = f"{parsed.username}:***@"
        else:
            auth = "***@"
        netloc = f"{auth}{host_port}"
        return urlunsplit((parsed.scheme, netloc, parsed.path, parsed.query, parsed.fragment))
    except Exception:
        return "<redacted-redis-url>"


def get_ca_certs_path():
    """Return system CA bundle path via certifi if installed, else None."""
    try:
        if importlib.util.find_spec("certifi") is not None:
            import certifi

            return certifi.where()
    except Exception:
        pass
    return None


def build_redis_ssl_options(url: str) -> dict:
    """
    Return TLS verification options for rediss:// connections (e.g., Upstash Redis).
    Certificate verification is always enforced (ssl.CERT_REQUIRED).
    """
    if not (url or "").strip().lower().startswith("rediss://"):
        return {}
    ssl_opts = {"ssl_cert_reqs": ssl.CERT_REQUIRED}
    ca_certs = get_ca_certs_path()
    if ca_certs:
        ssl_opts["ssl_ca_certs"] = ca_certs
    return ssl_opts


def build_django_cache_config(redis_url: str, key_prefix: str = "csl_cache") -> dict:
    """
    Build Django CACHES['default'] configuration cleanly isolated by key_prefix
    so Upstash single-database (db 0) cache keys never conflict with Celery keys.
    Falls back to LocMemCache if REDIS_URL is not configured.
    """
    url = (redis_url or "").strip()
    if not url:
        return {
            "default": {
                "BACKEND": "django.core.cache.backends.locmem.LocMemCache",
                "LOCATION": "csl-locmem-cache",
                "TIMEOUT": 300,
                "KEY_PREFIX": key_prefix,
            }
        }

    ssl_opts = build_redis_ssl_options(url)
    has_django_redis = importlib.util.find_spec("django_redis") is not None

    if has_django_redis:
        pool_kwargs = {
            "socket_timeout": 5,
            "socket_connect_timeout": 5,
            "retry_on_timeout": True,
            "health_check_interval": 30,
            **ssl_opts,
        }
        return {
            "default": {
                "BACKEND": "django_redis.cache.RedisCache",
                "LOCATION": url,
                "TIMEOUT": 300,
                "KEY_PREFIX": key_prefix,
                "OPTIONS": {
                    "CLIENT_CLASS": "django_redis.client.DefaultClient",
                    "SOCKET_CONNECT_TIMEOUT": 5,
                    "SOCKET_TIMEOUT": 5,
                    "CONNECTION_POOL_KWARGS": pool_kwargs,
                    "IGNORE_EXCEPTIONS": True,
                    "LOG_IGNORED_EXCEPTIONS": True,
                },
            }
        }

    # Built-in Django 5 RedisCache backend fallback
    return {
        "default": {
            "BACKEND": "django.core.cache.backends.redis.RedisCache",
            "LOCATION": url,
            "TIMEOUT": 300,
            "KEY_PREFIX": key_prefix,
            "OPTIONS": {
                "socket_timeout": 5,
                "socket_connect_timeout": 5,
                "retry_on_timeout": True,
                "health_check_interval": 30,
                **ssl_opts,
            },
        }
    }


def check_redis_connection(redis_url: str, timeout_seconds: float = 3.0) -> tuple[bool, str]:
    """
    Safely verify Redis connectivity without exposing credentials in logs or errors.
    Returns (is_healthy, diagnostic_status).
    """
    url = (redis_url or "").strip()
    if not url:
        return False, "disabled"

    if importlib.util.find_spec("redis") is None:
        return False, "client_missing"

    import redis as redis_lib

    ssl_opts = build_redis_ssl_options(url)
    try:
        client = redis_lib.Redis.from_url(
            url,
            socket_timeout=timeout_seconds,
            socket_connect_timeout=timeout_seconds,
            retry_on_timeout=True,
            **ssl_opts,
        )
        pong = client.ping()
        return bool(pong), "ok" if pong else "unexpected_ping"
    except Exception as exc:
        logger.warning(
            "Redis health ping failed for %s (%s)",
            redact_url_credentials(url),
            exc.__class__.__name__,
        )
        return False, f"unavailable:{exc.__class__.__name__}"
