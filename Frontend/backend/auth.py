"""Local password hashing (PBKDF2) and owner sign-in sessions. No default production password."""
import hashlib
import os
import re
import secrets
import sqlite3
import threading
from datetime import datetime, timedelta, timezone

COOKIE_NAME = "socialai_session"
SESSION_TTL = timedelta(hours=24)
USERNAME_RE = re.compile(r"^[A-Za-z0-9._-]{3,64}$")
_MAX_FAILURES = 10
_LOCKOUT = timedelta(minutes=5)
_FAILURES: dict[str, list[datetime]] = {}
_FAIL_LOCK = threading.Lock()


class AuthError(Exception):
    def __init__(self, message: str, status: int = 400):
        super().__init__(message)
        self.message = message
        self.status = status


def hash_password(password: str, salt: bytes | None = None) -> str:
    if len(password) < 10:
        raise ValueError("Password must be at least 10 characters.")
    salt = salt or os.urandom(16)
    dk = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, 200_000)
    return f"pbkdf2$200000${salt.hex()}${dk.hex()}"


def verify_password(password: str, stored: str) -> bool:
    try:
        algo, rounds, salt_hex, hash_hex = stored.split("$")
        if algo != "pbkdf2":
            return False
        dk = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), bytes.fromhex(salt_hex), int(rounds))
        return secrets.compare_digest(dk.hex(), hash_hex)
    except Exception:
        return False


_DUMMY_HASH: str | None = None
_DUMMY_LOCK = threading.Lock()


def _dummy_hash() -> str:
    # Verify against a real hash when the username is unknown, so a miss is not
    # measurably faster than a wrong password.
    global _DUMMY_HASH
    with _DUMMY_LOCK:
        if _DUMMY_HASH is None:
            _DUMMY_HASH = hash_password("dummy-password-for-timing")
        return _DUMMY_HASH


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _iso(value: datetime) -> str:
    return value.strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"


def validate_username(username: str) -> str:
    name = (username or "").strip()
    if not USERNAME_RE.fullmatch(name):
        raise AuthError(
            "Username must be 3-64 characters using letters, numbers, dots, dashes or underscores."
        )
    return name


def setup_required(conn) -> bool:
    return int(conn.execute("SELECT COUNT(*) FROM users").fetchone()[0]) == 0


def _public_user(row) -> dict:
    return {
        "id": row["id"],
        "username": row["username"],
        "display_name": row["display_name"] or row["username"],
        "role": row["role"],
    }


def create_user(conn, username: str, password: str, display_name: str = "", role: str = "owner") -> dict:
    name = validate_username(username)
    if len(password or "") < 10:
        raise AuthError("Password must be at least 10 characters.")
    password_hash = hash_password(password)
    user_id = "usr_" + secrets.token_hex(8)
    now = _iso(_now())
    try:
        conn.execute(
            "INSERT INTO users(id, username, display_name, password_hash, role, created_at, updated_at) "
            "VALUES (?,?,?,?,?,?,?)",
            (user_id, name, (display_name or "").strip() or name, password_hash, role, now, now),
        )
    except sqlite3.IntegrityError:
        raise AuthError("That username is already taken.", 409) from None
    row = conn.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
    return _public_user(row)


def authenticate(conn, username: str, password: str) -> dict | None:
    row = conn.execute("SELECT * FROM users WHERE username = ?", ((username or "").strip(),)).fetchone()
    if row is None:
        verify_password(password or "", _dummy_hash())
        return None
    if not verify_password(password or "", row["password_hash"]):
        return None
    return _public_user(row)


def _token_hash(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def create_session(conn, user_id: str, ttl: timedelta = SESSION_TTL) -> tuple[str, str]:
    token = secrets.token_urlsafe(32)
    now = _now()
    expires_at = _iso(now + ttl)
    conn.execute(
        "INSERT INTO auth_sessions(id, user_id, token_hash, created_at, expires_at, last_seen_at) "
        "VALUES (?,?,?,?,?,?)",
        ("ses_" + secrets.token_hex(8), user_id, _token_hash(token), _iso(now), expires_at, _iso(now)),
    )
    return token, expires_at


def session_user(conn, token: str | None) -> dict | None:
    if not token or len(token) > 512:
        return None
    now = _iso(_now())
    row = conn.execute(
        "SELECT u.id, u.username, u.display_name, u.role, s.id AS session_id "
        "FROM auth_sessions s JOIN users u ON u.id = s.user_id "
        "WHERE s.token_hash = ? AND s.revoked_at IS NULL AND s.expires_at > ?",
        (_token_hash(token), now),
    ).fetchone()
    if row is None:
        return None
    conn.execute("UPDATE auth_sessions SET last_seen_at = ? WHERE id = ?", (now, row["session_id"]))
    return _public_user(row)


def revoke_session(conn, token: str | None) -> None:
    if not token:
        return
    conn.execute(
        "UPDATE auth_sessions SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL",
        (_iso(_now()), _token_hash(token)),
    )


def prune_expired_sessions(conn) -> int:
    cur = conn.execute("DELETE FROM auth_sessions WHERE expires_at <= ?", (_iso(_now()),))
    return max(cur.rowcount, 0)


def change_password(conn, user_id: str, current_password: str, new_password: str, keep_token: str | None = None) -> None:
    row = conn.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
    if row is None or not verify_password(current_password or "", row["password_hash"]):
        raise AuthError("Current password is incorrect.", 403)
    if len(new_password or "") < 10:
        raise AuthError("New password must be at least 10 characters.")
    if current_password == new_password:
        raise AuthError("Choose a password different from the current one.")
    now = _iso(_now())
    conn.execute(
        "UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?",
        (hash_password(new_password), now, user_id),
    )
    if keep_token:
        conn.execute(
            "UPDATE auth_sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL AND token_hash <> ?",
            (now, user_id, _token_hash(keep_token)),
        )
    else:
        conn.execute(
            "UPDATE auth_sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL",
            (now, user_id),
        )


def bootstrap_owner_from_env(conn) -> dict | None:
    """Create the first owner from SOCIALAI_OWNER_* only when no account exists yet."""
    if not setup_required(conn):
        return None
    username = os.environ.get("SOCIALAI_OWNER_USERNAME", "").strip()
    password = os.environ.get("SOCIALAI_OWNER_PASSWORD", "")
    if not username or not password:
        return None
    display_name = os.environ.get("SOCIALAI_OWNER_DISPLAY_NAME", "") or username
    return create_user(conn, username, password, display_name)


def login_blocked(username: str) -> bool:
    key = (username or "").strip().lower()
    cutoff = _now() - _LOCKOUT
    with _FAIL_LOCK:
        recent = [t for t in _FAILURES.get(key, []) if t > cutoff]
        if recent:
            _FAILURES[key] = recent
        else:
            _FAILURES.pop(key, None)
        return len(recent) >= _MAX_FAILURES


def note_login_failure(username: str) -> None:
    key = (username or "").strip().lower()
    with _FAIL_LOCK:
        _FAILURES.setdefault(key, []).append(_now())


def clear_login_failures(username: str) -> None:
    with _FAIL_LOCK:
        _FAILURES.pop((username or "").strip().lower(), None)
