import hashlib
import os
from rest_framework.throttling import SimpleRateThrottle


def _client_ident(request):
    """
    Extract client IP safely without trusting attacker-spoofable leftmost X-Forwarded-For entries.
    Behind a reverse proxy (DJANGO_TRUSTED_PROXY_COUNT >= 1, default 1), uses the proxy-appended
    rightmost hop (parts[-trusted_hops]); when disabled (=0), uses REMOTE_ADDR directly.
    """
    try:
        trusted_hops = int(os.getenv("DJANGO_TRUSTED_PROXY_COUNT", "1"))
    except ValueError:
        trusted_hops = 1
    remote = (request.META.get("REMOTE_ADDR") or "unknown").strip()[:64]
    if trusted_hops > 0:
        xff = request.META.get("HTTP_X_FORWARDED_FOR", "")
        if xff:
            parts = [p.strip() for p in xff.split(",") if p.strip()]
            if parts:
                idx = max(0, len(parts) - trusted_hops)
                return parts[idx][:64]
    return remote


def _hash_identity(raw_val: str) -> str:
    return hashlib.sha256(raw_val.encode("utf-8")).hexdigest()[:24]


class CandidateAuthBurstThrottle(SimpleRateThrottle):
    """Per-IP ceiling for candidate registration / code-resolve / institution-request."""
    scope = "candidate_auth"

    def get_cache_key(self, request, view):
        return self.cache_format % {
            "scope": self.scope,
            "ident": _client_ident(request),
        }

    def get_rate(self):
        return os.getenv("DJANGO_THROTTLE_CANDIDATE_AUTH", "300/min")


class CandidateRegisterIdentityThrottle(SimpleRateThrottle):
    """Per-identity ceiling preventing duplicate registration spam for one email/regno regardless of IP."""
    scope = "candidate_register_ident"

    def get_cache_key(self, request, view):
        data = getattr(request, "data", None) or {}
        if not isinstance(data, dict):
            return None
        email = (data.get("email") or "").strip().lower()
        reg_no = (data.get("register_number") or "").strip().upper()
        key_raw = email or reg_no
        if not key_raw:
            return None
        return self.cache_format % {
            "scope": self.scope,
            "ident": _hash_identity(key_raw),
        }

    def get_rate(self):
        return os.getenv("DJANGO_THROTTLE_REGISTER_IDENT", "10/min")


class CandidateLoginThrottle(SimpleRateThrottle):
    """Per-IP burst limit for candidate logins sized for campus NAT exam cohorts."""
    scope = "candidate_login"

    def get_cache_key(self, request, view):
        return self.cache_format % {
            "scope": self.scope,
            "ident": _client_ident(request),
        }

    def get_rate(self):
        return os.getenv("DJANGO_THROTTLE_CANDIDATE_LOGIN", "300/min")


class CandidateLoginIdentityThrottle(SimpleRateThrottle):
    """Strict per-account brute-force protection on login regardless of campus NAT or IP."""
    scope = "candidate_login_ident"

    def get_cache_key(self, request, view):
        data = getattr(request, "data", None) or {}
        if not isinstance(data, dict):
            return None
        reg_no = (data.get("register_number") or "").strip().upper()
        ident = (data.get("identifier") or data.get("email") or "").strip().lower()
        target = reg_no or ident
        if not target:
            return None
        return self.cache_format % {
            "scope": self.scope,
            "ident": _hash_identity(target),
        }

    def get_rate(self):
        return os.getenv("DJANGO_THROTTLE_LOGIN_IDENT", "12/min")


class CandidateRecoveryThrottle(SimpleRateThrottle):
    """Per-IP burst limit for attempt recovery, isolated from login traffic."""
    scope = "candidate_recovery"

    def get_cache_key(self, request, view):
        return self.cache_format % {
            "scope": self.scope,
            "ident": _client_ident(request),
        }

    def get_rate(self):
        return os.getenv("DJANGO_THROTTLE_CANDIDATE_RECOVERY", "180/min")


class CandidateRecoveryIdentityThrottle(SimpleRateThrottle):
    """Strict per-candidate recovery rate limit preventing verification-factor brute-forcing."""
    scope = "candidate_recovery_ident"

    def get_cache_key(self, request, view):
        data = getattr(request, "data", None) or {}
        if not isinstance(data, dict):
            return None
        reg_no = (data.get("register_number") or "").strip().upper()
        if not reg_no:
            return None
        return self.cache_format % {
            "scope": self.scope,
            "ident": _hash_identity(reg_no),
        }

    def get_rate(self):
        return os.getenv("DJANGO_THROTTLE_RECOVERY_IDENT", "8/min")


class CandidatePublicReadThrottle(SimpleRateThrottle):
    """
    Distinguishes authenticated candidate reads (`cand:{id}`) from unauthenticated
    public directory lookups (`ip:{client_ip}`) so campus cohorts share directory reads
    without triggering false 429 cascades on authenticated exam navigation.
    """
    scope = "candidate_public_read"

    def get_cache_key(self, request, view):
        cand = getattr(request, "candidate", None)
        ident = f"cand:{cand.id}" if cand else f"ip:{_client_ident(request)}"
        return self.cache_format % {
            "scope": self.scope,
            "ident": ident,
        }

    def get_rate(self):
        return os.getenv("DJANGO_THROTTLE_PUBLIC_READ", "750/min")


class AdminLoginThrottle(SimpleRateThrottle):
    """Per-IP brute-force protection for the administrator login endpoint."""
    scope = "admin_login"

    def get_cache_key(self, request, view):
        return self.cache_format % {
            "scope": self.scope,
            "ident": _client_ident(request),
        }

    def get_rate(self):
        return os.getenv("DJANGO_THROTTLE_ADMIN_LOGIN", "20/min")
