"""Local HTTP API on 127.0.0.1 only. Run with: python -m backend.server"""
import json
import hashlib
import logging
import re
import secrets as pysecrets
import sys
import tempfile
import threading
import uuid
from datetime import datetime, timedelta, timezone
from http.cookies import CookieError, SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, quote, urlparse, urlsplit

from . import VERSION, ai, auth, config, db, oauth, secrets_store, wordpress, youtube

log = logging.getLogger("socialai.backend")
TOKEN = pysecrets.token_urlsafe(32)
CONN = None  # set in serve()
WORKER = {"running": False, "heartbeat_at": None}
MAX_BODY = 200 * 1024 * 1024

FORBIDDEN_SQL = re.compile(r"\b(ATTACH|DETACH|LOAD_EXTENSION|VACUUM\s+INTO)\b", re.I)
PRAGMA_SQL = re.compile(r"^\s*PRAGMA\b", re.I)


def now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"


def _netloc_host(url: str) -> str:
    netloc = urlsplit(url).netloc.lower()
    if netloc.endswith(":443"):
        return netloc[:-4]
    if netloc.endswith(":80"):
        return netloc[:-3]
    return netloc


def check_sql(sql: str) -> None:
    if FORBIDDEN_SQL.search(sql):
        raise PermissionError("This SQL statement is not allowed through the local API.")
    if PRAGMA_SQL.match(sql) and not re.match(r"^\s*PRAGMA\s+(integrity_check|foreign_key_check|table_info)\b", sql, re.I):
        raise PermissionError("Only read-only PRAGMA checks are allowed.")


def rows_of(cur) -> list[dict]:
    return [dict(r) for r in cur.fetchall()] if cur.description else []


class Handler(BaseHTTPRequestHandler):
    server_version = f"SocialAIStudio/{VERSION}"

    def log_message(self, fmt, *args):  # route to our logger, never log bodies
        log.info("%s %s", self.address_string(), fmt % args)

    def log_request(self, code="-", size="-"):
        # Never log query strings: the OAuth callback carries a one-time code.
        self.log_message(
            '"%s %s %s" %s %s',
            self.command,
            self.path.split("?")[0],
            self.request_version,
            code,
            size,
        )

    # ---------- security ----------
    def _origin_ok(self, allow_self: bool = False) -> bool:
        origin = self.headers.get("Origin")
        if origin is None or origin in config.ALLOWED_ORIGINS:
            return True
        if allow_self:
            host = (self.headers.get("Host") or "").lower()
            if origin in {f"http://{host}", f"https://{host}"}:
                return True
        return False

    def _host_ok(self, allow_callback_host: bool = False) -> bool:
        host = (self.headers.get("Host") or "").lower()
        if host.endswith(":443"):
            host = host[:-4]
        elif host.endswith(":80"):
            host = host[:-3]
        if host in config.ALLOWED_HOSTS:
            return True
        if not allow_callback_host:
            return False
        if _netloc_host(config.OAUTH_REDIRECT_URI) == host:
            return True
        # An HTTPS tunnel may forward a provider callback from a host that one of
        # the configured OAuth apps registered as its redirect URI. Only the
        # callback endpoint may use that host; session/data routes stay local.
        if not CONN:
            return False
        try:
            rows = CONN.execute("SELECT redirect_uri FROM social_oauth_apps WHERE redirect_uri <> ''").fetchall()
        except Exception:  # noqa: BLE001
            return False
        return any(_netloc_host(r["redirect_uri"]) == host for r in rows)

    def _cors(self):
        origin = self.headers.get("Origin")
        if origin and origin in config.ALLOWED_ORIGINS:
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Vary", "Origin")
            self.send_header("Access-Control-Allow-Credentials", "true")
            self.send_header("Access-Control-Allow-Headers", "Content-Type, X-SocialAI-Token, X-SocialAI-Session")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")

    def _send(self, code: int, payload, raw: bytes | None = None, ctype="application/json", headers: dict | None = None):
        body = raw if raw is not None else json.dumps(payload, default=str).encode()
        self.send_response(code)
        self._cors()
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        for key, value in (headers or {}).items():
            self.send_header(key, value)
        self.end_headers()
        self.wfile.write(body)

    def _err(self, code: int, msg: str):
        self._send(code, {"error": msg})

    def _auth_prelude(self) -> bool:
        """Host and Origin checks for auth endpoints (no session required)."""
        if not self._host_ok():
            self._err(403, "Bad host.")
            return False
        if not self._origin_ok(allow_self=True):
            self._err(403, "This page is not allowed to use the local backend.")
            return False
        return True

    def _session_token(self, allow_query: bool = False) -> str:
        header = (self.headers.get("X-SocialAI-Session") or "").strip()
        if header:
            return header
        raw_cookie = self.headers.get("Cookie")
        if raw_cookie:
            jar = SimpleCookie()
            try:
                jar.load(raw_cookie)
            except CookieError:
                jar = SimpleCookie()
            morsel = jar.get(auth.COOKIE_NAME)
            if morsel and morsel.value:
                return morsel.value
        if allow_query:
            # Media elements cannot attach headers; only /api/media accepts this.
            values = parse_qs(urlparse(self.path).query).get("session") or []
            if values:
                return values[0]
        return ""

    def _current_user(self, allow_query: bool = False) -> dict | None:
        token = self._session_token(allow_query)
        if not token:
            return None
        with db._lock:
            return auth.session_user(CONN, token)

    def _cookie_header(self, token: str, max_age: int | None) -> str:
        parts = [f"{auth.COOKIE_NAME}={token}", "Path=/", "HttpOnly", "SameSite=Lax"]
        proto = (self.headers.get("X-Forwarded-Proto") or "").lower()
        origin = (self.headers.get("Origin") or "").lower()
        if proto == "https" or origin.startswith("https://"):
            parts.append("Secure")
        if max_age is not None:
            parts.append(f"Max-Age={int(max_age)}")
        return "; ".join(parts)

    def _guard(self, need_token=True, need_session=True, allow_query_session=False) -> bool:
        if not self._host_ok():
            self._err(403, "Bad host.")
            return False
        if not self._origin_ok():
            self._err(403, "This page is not allowed to use the local backend.")
            return False
        if need_token and not pysecrets.compare_digest(self.headers.get("X-SocialAI-Token", ""), TOKEN):
            self._err(401, "Missing or wrong session token.")
            return False
        if need_session and not self._current_user(allow_query=allow_query_session):
            self._err(401, "Sign in required.")
            return False
        return True

    def _send_session(self, code: int, payload: dict, session_token: str) -> None:
        max_age = int(auth.SESSION_TTL.total_seconds())
        self._send(code, payload, headers={"Set-Cookie": self._cookie_header(session_token, max_age)})

    def _clear_session_cookie(self) -> dict:
        return {"Set-Cookie": self._cookie_header("", 0)}

    def _body(self) -> bytes:
        n = int(self.headers.get("Content-Length") or 0)
        if n > MAX_BODY:
            raise ValueError("Request too large.")
        return self.rfile.read(n) if n else b""

    def _json(self) -> dict:
        b = self._body()
        return json.loads(b.decode("utf-8")) if b else {}

    def _auth_post(self, path: str) -> None:
        if not self._auth_prelude():
            return
        try:
            d = self._json()
        except (ValueError, json.JSONDecodeError) as e:
            return self._err(400, f"Bad request: {e}")
        username = str(d.get("username") or "").strip()
        password = str(d.get("password") or "")
        if path == "/api/auth/setup":
            try:
                with db._lock:
                    if not auth.setup_required(CONN):
                        raise auth.AuthError("Setup is already complete. Sign in instead.", 409)
                    user = auth.create_user(
                        CONN,
                        username,
                        password,
                        str(d.get("display_name") or ""),
                        "owner",
                    )
                    token, _ = auth.create_session(CONN, user["id"])
            except auth.AuthError as e:
                return self._err(e.status, e.message)
            return self._send_session(200, {"ok": True, "user": user, "session": token}, token)
        if path == "/api/auth/login":
            if not username or not password:
                return self._err(400, "Username and password are required.")
            if auth.login_blocked(username):
                return self._err(429, "Too many failed attempts. Try again in a few minutes.")
            with db._lock:
                user = auth.authenticate(CONN, username, password)
                if user is None:
                    token = None
                else:
                    token, _ = auth.create_session(CONN, user["id"])
            if user is None or token is None:
                auth.note_login_failure(username)
                return self._err(401, "Incorrect username or password.")
            auth.clear_login_failures(username)
            return self._send_session(200, {"ok": True, "user": user, "session": token}, token)
        if path == "/api/auth/logout":
            token = self._session_token()
            with db._lock:
                auth.revoke_session(CONN, token)
            return self._send(200, {"ok": True}, headers=self._clear_session_cookie())
        if path == "/api/auth/change-password":
            user = self._current_user()
            if not user:
                return self._err(401, "Sign in required.")
            current = str(d.get("current_password") or "")
            new = str(d.get("new_password") or "")
            try:
                with db._lock:
                    auth.change_password(CONN, user["id"], current, new, keep_token=self._session_token())
            except auth.AuthError as e:
                return self._err(e.status, e.message)
            return self._send(200, {"ok": True})
        return self._err(404, "Not found.")

    # ---------- routes ----------
    def do_OPTIONS(self):
        if not self._origin_ok():
            return self._err(403, "Origin not allowed.")
        self.send_response(204)
        self._cors()
        self.end_headers()

    def do_GET(self):
        path = self.path.split("?")[0]
        if path == "/api/health":
            if not self._guard(need_token=False, need_session=False):
                return
            return self._send(200, {
                "ok": True, "version": VERSION, "db_path": str(config.DB_PATH), "schema": db.schema_version(CONN),
                "worker": WORKER, "time": now_iso(),
            })
        if path == "/api/auth/status":
            if not self._auth_prelude():
                return
            user = self._current_user()
            with db._lock:
                setup_required = auth.setup_required(CONN)
            return self._send(200, {
                "ok": True, "setup_required": setup_required, "authenticated": user is not None, "user": user,
            })
        if path == "/api/auth/me":
            if not self._auth_prelude():
                return
            user = self._current_user()
            if not user:
                return self._err(401, "Sign in required.")
            return self._send(200, {"ok": True, "user": user})
        if path == "/api/session":
            if not self._guard(need_token=False):
                return
            return self._send(200, {"token": TOKEN})
        if path == "/api/oauth/callback":
            # A top-level provider redirect carries no session token. The one-time
            # state parameter is the authorization proof, and Host/Origin stay guarded.
            if not self._host_ok(allow_callback_host=True):
                return self._err(403, "Bad host.")
            if not self._origin_ok():
                return self._err(403, "This page is not allowed to use the local backend.")
            params = {k: v[0] for k, v in parse_qs(urlparse(self.path).query).items() if v}
            try:
                code, page = oauth.complete(CONN, params)
            except oauth.OAuthError as e:
                code, page = 400, oauth.callback_page(False, "Could not complete the connection", str(e))
            except Exception:  # noqa: BLE001
                log.exception("oauth callback failed")
                code, page = 500, oauth.callback_page(
                    False, "Unexpected error", "The local backend could not complete the sign-in."
                )
            return self._send(
                code,
                None,
                raw=page.encode("utf-8"),
                ctype="text/html; charset=utf-8",
                headers={"Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'"},
            )
        if path == "/api/oauth/wordpress/select":
            # A one-time selection token in the URL authorizes this page, just like
            # the OAuth state authorizes the callback. No session token is needed.
            if not self._host_ok(allow_callback_host=True):
                return self._err(403, "Bad host.")
            if not self._origin_ok(allow_self=True):
                return self._err(403, "This page is not allowed to use the local backend.")
            params = {k: v[0] for k, v in parse_qs(urlparse(self.path).query).items() if v}
            try:
                code, page = oauth.select_wordpress_site(
                    CONN, str(params.get("token") or ""), str(params.get("site_id") or "")
                )
            except Exception:  # noqa: BLE001
                log.exception("WordPress site selection failed")
                code, page = 500, oauth.callback_page(
                    False, "Unexpected error", "The local backend could not save the selected site."
                )
            return self._send(
                code,
                None,
                raw=page.encode("utf-8"),
                ctype="text/html; charset=utf-8",
                headers={"Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'"},
            )
        if path.startswith("/api/media/"):
            # Media elements cannot attach the session header. A signed-in session is
            # still required (cookie or one-time media session query parameter), only
            # known ids from the local database are served, and the stored path is
            # confined to MEDIA_DIR.
            if not self._guard(need_token=False, allow_query_session=True):
                return
            media_id = path[len("/api/media/"):].strip()
            if not re.fullmatch(r"[A-Za-z0-9_-]{1,80}", media_id):
                return self._err(404, "Not found.")
            with db._lock:
                row = CONN.execute("SELECT filename, mime, path FROM media_assets WHERE id = ?", (media_id,)).fetchone()
            if not row:
                return self._err(404, "Not found.")
            try:
                file_path = youtube.media_path(row["path"])
            except youtube.PublishError:
                return self._err(404, "Media file is missing.")
            return self._send(
                200,
                None,
                raw=file_path.read_bytes(),
                ctype=row["mime"] or "application/octet-stream",
                headers={
                    "Content-Disposition": f"inline; filename*=UTF-8''{quote(row['filename'] or 'media')}",
                    "X-Content-Type-Options": "nosniff",
                },
            )
        if not self._guard():
            return
        if path == "/api/backup/download":
            with tempfile.TemporaryDirectory() as td:
                p = db.backup_to(CONN, Path(td) / "backup.sqlite")
                data = p.read_bytes()
            db.new_backup(CONN, "download")
            return self._send(200, None, raw=data, ctype="application/x-sqlite3")
        return self._err(404, "Not found.")

    def do_POST(self):
        path = self.path.split("?")[0]
        if path == "/api/oauth/wordpress/select":
            # One-time selection token authorizes this form; no session token.
            if not self._host_ok(allow_callback_host=True):
                return self._err(403, "Bad host.")
            if not self._origin_ok(allow_self=True):
                return self._err(403, "This page is not allowed to use the local backend.")
            length = int(self.headers.get("Content-Length") or 0)
            raw = self.rfile.read(length) if length else b""
            params = {k: v[0] for k, v in parse_qs(raw.decode("utf-8", "replace")).items() if v}
            try:
                code, page = oauth.select_wordpress_site(
                    CONN, str(params.get("token") or ""), str(params.get("site_id") or "")
                )
            except Exception:  # noqa: BLE001
                log.exception("wordpress site selection failed")
                code, page = 500, oauth.callback_page(
                    False, "Unexpected error", "The local backend could not select that WordPress.com site."
                )
            return self._send(
                code,
                None,
                raw=page.encode("utf-8"),
                ctype="text/html; charset=utf-8",
                headers={"Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'"},
            )
        if path in ("/api/auth/setup", "/api/auth/login", "/api/auth/logout", "/api/auth/change-password"):
            return self._auth_post(path)
        if not self._guard():
            return
        try:
            if path == "/api/db/query":
                d = self._json()
                check_sql(d["sql"])
                with db._lock:
                    cur = CONN.execute(d["sql"], d.get("params") or [])
                    rows = rows_of(cur)
                    return self._send(200, {"rows": rows, "changes": max(cur.rowcount, 0)})
            if path == "/api/db/batch":
                stmts = self._json().get("statements") or []
                for s in stmts:
                    check_sql(s["sql"])
                with db._lock:
                    CONN.execute("BEGIN")
                    try:
                        for s in stmts:
                            CONN.execute(s["sql"], s.get("params") or [])
                        CONN.execute("COMMIT")
                    except Exception:
                        CONN.execute("ROLLBACK")
                        raise
                return self._send(200, {"ok": True, "count": len(stmts)})
            if path == "/api/integrity":
                return self._send(200, {"result": db.integrity(CONN)})
            if path == "/api/backup/restore":
                data = self._body()
                with tempfile.NamedTemporaryFile(delete=False, suffix=".sqlite") as f:
                    f.write(data)
                    tmp = Path(f.name)
                try:
                    safety = db.restore_from(CONN, tmp)
                finally:
                    tmp.unlink(missing_ok=True)
                # The backup has no encrypted tokens; never show stale "connected".
                oauth.reconcile_connections(CONN)
                return self._send(200, {"ok": True, "safety_backup": str(safety)})
            if path == "/api/media/upload":
                filename = (parse_qs(urlparse(self.path).query).get("filename") or [""])[0]
                mime = (self.headers.get("Content-Type") or "").split(";")[0].strip().lower()
                data = self._body()
                if mime.startswith("image/") and len(data) > 20 * 1024 * 1024:
                    return self._err(400, "Images must be 20 MB or smaller.")
                media_id, relative = youtube.store_media(filename, mime, data)
                digest = hashlib.sha256(data).hexdigest()
                try:
                    with db._lock:
                        CONN.execute(
                            "INSERT INTO media_assets(id, filename, mime, bytes, sha256, path) VALUES (?,?,?,?,?,?)",
                            (media_id, Path(filename).name, mime, len(data), digest, relative),
                        )
                except Exception:
                    youtube.media_path(relative).unlink(missing_ok=True)
                    raise
                return self._send(
                    200,
                    {
                        "ok": True,
                        "asset": {
                            "id": media_id,
                            "filename": Path(filename).name,
                            "mime": mime,
                            "bytes": len(data),
                            "tags": "",
                            "folder": "",
                            "path": relative,
                            "sha256": digest,
                        },
                    },
                )
            if path == "/api/secrets":
                d = self._json()
                pid, key = str(d["provider_id"]), str(d.get("api_key") or "").strip()
                if len(key) > 500:
                    raise ValueError("Key too long.")
                secrets_store.set_key(pid, key)
                return self._send(200, {"ok": True, "hint": secrets_store.mask(key)})
            if path == "/api/oauth/app":
                return self._send(200, {"ok": True, "app": oauth.save_app(CONN, self._json())})
            if path == "/api/oauth/app/delete":
                d = self._json()
                return self._send(
                    200, oauth.delete_app(CONN, str(d.get("platform") or ""), d.get("client_id") or None)
                )
            if path == "/api/oauth/start":
                d = self._json()
                url = oauth.begin(CONN, str(d["connection_id"]))
                return self._send(200, {"ok": True, "authorize_url": url})
            if path == "/api/oauth/refresh":
                d = self._json()
                return self._send(200, oauth.refresh(CONN, str(d["connection_id"])))
            if path == "/api/oauth/test":
                d = self._json()
                return self._send(200, oauth.test_connection(CONN, str(d["connection_id"])))
            if path == "/api/oauth/disconnect":
                d = self._json()
                return self._send(200, oauth.disconnect(CONN, str(d["connection_id"])))
            if path == "/api/oauth/cleanup-client":
                d = self._json()
                removed = oauth.cleanup_client(CONN, str(d["client_id"]))
                return self._send(200, {"ok": True, "connections": removed})
            if path == "/api/wordpress/connect":
                d = self._json()
                result = oauth.connect_wordpress_basic(
                    CONN,
                    str(d.get("client_id") or ""),
                    str(d.get("site_url") or ""),
                    str(d.get("username") or ""),
                    str(d.get("app_password") or ""),
                )
                return self._send(200, result)
            if path == "/api/wordpress/test":
                d = self._json()
                result = oauth.test_wordpress_basic(
                    str(d.get("site_url") or ""),
                    str(d.get("username") or ""),
                    str(d.get("app_password") or ""),
                )
                return self._send(200, result)
            if path == "/api/wordpress/draft":
                d = self._json()
                return self._send(200, save_wordpress_draft(CONN, str(d.get("post_id") or "")))
            if path == "/api/wordpress/publish-now":
                d = self._json()
                return self._send(200, publish_wordpress_now(CONN, str(d.get("post_id") or "")))
            if path == "/api/posts/publish-all":
                d = self._json()
                raw = d.get("post_ids")
                if not isinstance(raw, list):
                    raise ValueError("post_ids must be a list.")
                ids: list[str] = []
                for value in raw:
                    pid = str(value or "").strip()
                    if pid and pid not in ids:
                        ids.append(pid)
                if len(ids) > 100:
                    raise ValueError("At most 100 posts can be published in one request.")
                results = []
                for pid in ids:
                    try:
                        results.append(publish_post_now(CONN, pid))
                    except Exception:  # noqa: BLE001 - one post must not abort the batch
                        log.exception("immediate publish failed for post %s", pid)
                        results.append(
                            {
                                "post_id": pid,
                                "platform": "",
                                "status": "failed",
                                "message": "Publishing failed unexpectedly. Check the activity log.",
                            }
                        )
                return self._send(200, {"ok": True, "results": results})
            if path == "/api/ai/models":
                d = self._json()
                row = CONN.execute("SELECT * FROM ai_providers WHERE id = ?", (d["provider_id"],)).fetchone()
                if not row:
                    return self._send(200, {"ok": False, "error": "Provider not found."})
                p = dict(row)
                key = secrets_store.get_key(p["id"])
                try:
                    models = ai.list_models(p, key)
                    return self._send(200, {"ok": True, "models": models})
                except ai.ProviderError as e:
                    return self._send(200, {"ok": False, "error": str(e), "kind": e.kind, "status": e.status})
            if path == "/api/ai/run":
                d = self._json()
                row = CONN.execute("SELECT * FROM ai_providers WHERE id = ?", (d["provider_id"],)).fetchone()
                if not row:
                    return self._send(200, {"ok": False, "error": "Provider not found."})
                p = dict(row)
                key = secrets_store.get_key(p["id"])
                try:
                    r = ai.run_text(p, key, str(d.get("system", ""))[:8000], str(d.get("user", ""))[:12000], bool(d.get("json")))
                    return self._send(200, {"ok": True, **r})
                except ai.ProviderError as e:
                    return self._send(200, {"ok": False, "error": str(e), "kind": e.kind, "status": e.status})
        except PermissionError as e:
            return self._err(403, str(e))
        except youtube.PublishError as e:
            return self._err(400, e.message)
        except wordpress.PublishError as e:
            return self._err(400, e.message)
        except oauth.OAuthError as e:
            return self._err(400, str(e))
        except __import__("sqlite3").IntegrityError as e:
            return self._err(409, f"Conflict: {e}")
        except (ValueError, KeyError, json.JSONDecodeError) as e:
            return self._err(400, f"Bad request: {e}")
        except Exception as e:  # noqa: BLE001
            log.exception("request failed")
            return self._err(500, f"Backend error: {e}")
        return self._err(404, "Not found.")


def _record_publish_attempt(
    conn,
    post_id: str,
    kind: str,
    status: str,
    *,
    error_kind: str | None = None,
    error_message: str | None = None,
    http_status: int | None = None,
    external_id: str | None = None,
) -> str:
    """Record one upload/status-sync attempt. Never stores tokens or headers."""
    attempt_id = uuid.uuid4().hex
    with db._lock:
        row = conn.execute(
            "SELECT COALESCE(MAX(attempt_no), 0) AS n FROM publish_attempts WHERE post_id = ?",
            (post_id,),
        ).fetchone()
        attempt_no = int(row["n"] or 0) + 1
        conn.execute(
            "INSERT INTO publish_attempts(id, post_id, kind, attempt_no, status, error_kind, error_message, http_status, external_id) "
            "VALUES (?,?,?,?,?,?,?,?,?)",
            (
                attempt_id,
                post_id,
                kind,
                attempt_no,
                status,
                error_kind,
                (error_message or "")[:1000] or None,
                http_status,
                external_id,
            ),
        )
    return attempt_id


def _finish_publish_attempt(
    conn,
    attempt_id: str,
    status: str,
    *,
    error_kind: str | None = None,
    error_message: str | None = None,
    http_status: int | None = None,
    external_id: str | None = None,
) -> None:
    with db._lock:
        conn.execute(
            "UPDATE publish_attempts SET status = ?, error_kind = ?, error_message = ?, http_status = ?, external_id = ? "
            "WHERE id = ?",
            (
                status,
                error_kind,
                (error_message or "")[:1000] or None,
                http_status,
                external_id,
                attempt_id,
            ),
        )


def _mark_youtube_failed(
    conn,
    post_id: str,
    failure: youtube.PublishError,
    attempt_id: str | None = None,
    kind: str = "upload",
) -> None:
    # Transient failures keep the post scheduled so the next worker pass retries.
    # Auth, quota, and permanent failures need a person to fix something.
    transient = failure.kind == "transient"
    with db._lock:
        conn.execute(
            "UPDATE posts SET status = ?, fail_reason = ?, external_status = ?, external_checked_at = ?, updated_at = ? "
            "WHERE id = ? AND status = 'scheduled'",
            (
                "scheduled" if transient else "failed",
                failure.message,
                "retrying" if transient else "failed",
                now_iso(),
                now_iso(),
                post_id,
            ),
        )
    if attempt_id:
        _finish_publish_attempt(
            conn,
            attempt_id,
            "failed",
            error_kind=failure.kind,
            error_message=failure.message,
            http_status=failure.http_status,
        )
    else:
        _record_publish_attempt(
            conn,
            post_id,
            kind,
            "failed",
            error_kind=failure.kind,
            error_message=failure.message,
            http_status=failure.http_status,
        )


def _mark_youtube_failed_message(
    conn,
    post_id: str,
    kind: str,
    message: str,
    attempt_id: str | None = None,
    attempt_kind: str = "upload",
) -> None:
    _mark_youtube_failed(conn, post_id, youtube.PublishError(kind, message), attempt_id, attempt_kind)


def _parse_tags(raw) -> list[str]:
    if isinstance(raw, list):
        return [str(v) for v in raw]
    try:
        value = json.loads(raw or "[]")
    except (TypeError, ValueError):
        return []
    if isinstance(value, list):
        return [str(v) for v in value]
    return []


def _recently_checked(value: str | None, now: datetime, seconds: int) -> bool:
    if not value:
        return False
    try:
        checked = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except ValueError:
        return False
    return (now - checked).total_seconds() < seconds


def _upload_youtube_post(conn, post: dict, scheduled: datetime, current: datetime) -> None:
    post_id = post["id"]
    if not post.get("connection_id") or post.get("connection_status") != "connected":
        _mark_youtube_failed_message(
            conn,
            post_id,
            "auth",
            "No connected YouTube account for this client. Connect the channel, then reschedule the post.",
        )
        return
    try:
        video_path = youtube.media_path(post.get("media_path"))
    except youtube.PublishError as e:
        _mark_youtube_failed(conn, post_id, e)
        return
    tags = _parse_tags(post.get("tags")) or _parse_tags(post.get("hashtags"))
    title = str(post.get("title") or post.get("topic") or "")
    description = str(post.get("description") or post.get("body") or "")
    privacy = str(post.get("privacy") or "private")
    publish_at = youtube.native_schedule_time(scheduled, current)
    try:
        access = oauth.valid_youtube_access(conn, str(post["connection_id"]))
    except oauth.OAuthError as e:
        _mark_youtube_failed_message(conn, post_id, "auth", str(e))
        return
    try:
        youtube.validate_metadata(title, description, tags, privacy)
    except youtube.PublishError as e:
        _mark_youtube_failed(conn, post_id, e)
        return

    attempt_id = _record_publish_attempt(conn, post_id, "upload", "started")
    try:
        result = youtube.upload_video(
            access["access_token"],
            video_path,
            access["channel_id"],
            title,
            description,
            tags,
            privacy,
            publish_at,
        )
    except youtube.PublishError as e:
        _mark_youtube_failed(conn, post_id, e, attempt_id)
        return
    except Exception:  # noqa: BLE001 - never surface raw provider/token details
        log.exception("YouTube upload failed for post %s", post_id)
        _mark_youtube_failed(
            conn,
            post_id,
            youtube.PublishError("transient", "YouTube upload failed unexpectedly. This will be retried."),
            attempt_id,
        )
        return

    external_status = "native_scheduled" if publish_at else "uploaded"
    with db._lock:
        changed = conn.execute(
            "UPDATE posts SET external_post_id = ?, external_status = ?, external_checked_at = ?, "
            "fail_reason = NULL, privacy = ?, updated_at = ? WHERE id = ? AND external_post_id IS NULL",
            (result["video_id"], external_status, now_iso(), privacy, now_iso(), post_id),
        ).rowcount
    _finish_publish_attempt(
        conn,
        attempt_id,
        "scheduled" if publish_at else "uploaded",
        external_id=result["video_id"],
    )
    if changed:
        log.info(
            "YouTube video %s stored for post %s (%s)",
            result["video_id"],
            post_id,
            "native schedule" if publish_at else "immediate upload",
        )


def _sync_youtube_status(conn, post: dict, scheduled: datetime, current: datetime) -> None:
    post_id = post["id"]
    try:
        access = oauth.valid_youtube_access(conn, str(post["connection_id"]))
    except oauth.OAuthError as e:
        _mark_youtube_failed_message(conn, post_id, "auth", str(e), attempt_kind="status_sync")
        return
    try:
        status = youtube.fetch_video_status(access["access_token"], str(post["external_post_id"]))
    except youtube.PublishError as e:
        _mark_youtube_failed(conn, post_id, e, kind="status_sync")
        return
    except Exception:  # noqa: BLE001
        log.exception("YouTube status read failed for post %s", post_id)
        _mark_youtube_failed(
            conn,
            post_id,
            youtube.PublishError("transient", "Could not read the YouTube video status. This will be retried."),
            kind="status_sync",
        )
        return

    failure = status.get("failure_reason") or status.get("rejection_reason")
    upload_status = status.get("upload_status") or ""
    processing_status = status.get("processing_status") or ""
    if failure or upload_status in {"failed", "rejected", "deleted"}:
        reason = failure or f"YouTube reported the video as {upload_status}."
        _mark_youtube_failed(conn, post_id, youtube.PublishError("permanent", reason), kind="status_sync")
        return

    processed = upload_status == "processed" or processing_status == "succeeded"
    if processed and post.get("external_status") == "native_scheduled" and scheduled > current:
        with db._lock:
            conn.execute(
                "UPDATE posts SET external_status = 'processed', external_checked_at = ?, fail_reason = NULL, updated_at = ? "
                "WHERE id = ? AND status = 'scheduled'",
                (now_iso(), now_iso(), post_id),
            )
        return
    if processed:
        with db._lock:
            conn.execute(
                "UPDATE posts SET status = 'published', published_at = ?, external_status = 'processed', "
                "external_checked_at = ?, fail_reason = NULL, updated_at = ? WHERE id = ? AND status = 'scheduled'",
                (now_iso(), now_iso(), now_iso(), post_id),
            )
        _record_publish_attempt(conn, post_id, "status_sync", "published", external_id=post.get("external_post_id"))
        log.info("YouTube video %s published for post %s", post.get("external_post_id"), post_id)
        return
    with db._lock:
        conn.execute(
            "UPDATE posts SET external_status = ?, external_checked_at = ?, fail_reason = NULL, updated_at = ? "
            "WHERE id = ? AND status = 'scheduled'",
            (upload_status or processing_status or "processing", now_iso(), now_iso(), post_id),
        )


def _wordpress_context(conn, post_id: str) -> dict:
    with db._lock:
        row = conn.execute(
            "SELECT p.*, cl.timezone AS client_timezone, "
            "       sc.id AS connection_id, sc.status AS connection_status, sc.external_id AS site_id, "
            "       sc.handle AS site_url, sc.display_name AS site_name, "
            "       ma.path AS media_path, ma.mime AS media_mime "
            "FROM posts p "
            "LEFT JOIN clients cl ON cl.id = p.client_id "
            "LEFT JOIN social_connections sc ON sc.client_id = p.client_id AND sc.platform = 'wordpress' "
            "LEFT JOIN media_assets ma ON ma.id = p.media_asset_id "
            "WHERE p.id = ? LIMIT 1",
            (post_id,),
        ).fetchone()
    if not row:
        raise wordpress.PublishError("permanent", "That post no longer exists.")
    post = dict(row)
    if str(post.get("platform") or "") != "wordpress":
        raise wordpress.PublishError("permanent", "That post is not a WordPress post.")
    return post


def _wordpress_access(conn, post: dict) -> dict:
    if not post.get("connection_id") or post.get("connection_status") != "connected":
        raise wordpress.PublishError(
            "auth",
            "No connected WordPress account for this client. Connect WordPress.com or a self-hosted site, then try again.",
        )
    try:
        return oauth.valid_wordpress_access(conn, str(post["connection_id"]))
    except oauth.OAuthError as e:
        raise wordpress.PublishError("auth", str(e)) from None


def _wordpress_article(post: dict) -> dict:
    title = str(post.get("title") or post.get("topic") or "").strip()
    content = str(post.get("description") or post.get("body") or "").strip()
    excerpt = str(post.get("excerpt") or "").strip()
    slug = str(post.get("slug") or "").strip()
    if not slug and title:
        slug = re.sub(r"[^a-z0-9]+", "-", title.lower()).strip("-")[:120]
    return {
        "title": title,
        "content": content,
        "excerpt": excerpt,
        "slug": slug,
        "tags": _parse_tags(post.get("tags")) or _parse_tags(post.get("hashtags")),
        "categories": _parse_tags(post.get("categories")),
    }


def _wordpress_featured_media(post: dict, access: dict) -> dict:
    relative = post.get("media_path")
    if not relative:
        return {"media_id": None, "url": ""}
    mime = str(post.get("media_mime") or "").lower()
    if mime and not mime.startswith("image/"):
        raise wordpress.PublishError("permanent", "WordPress featured media must be an image.")
    path = youtube.media_path(relative)
    uploaded = wordpress.upload_media(access, path, mime)
    return {"media_id": uploaded["media_id"], "url": uploaded.get("url") or ""}


def _wordpress_create_remote(
    conn,
    post: dict,
    access: dict,
    *,
    status: str,
    scheduled: datetime | None = None,
    attempt_kind: str = "create",
) -> dict:
    article = _wordpress_article(post)
    post_id = post["id"]
    attempt_id = _record_publish_attempt(conn, post_id, attempt_kind, "started")
    try:
        featured = _wordpress_featured_media(post, access)
        result = wordpress.create_post(
            access,
            title=article["title"],
            content=article["content"],
            excerpt=article["excerpt"],
            slug=article["slug"],
            tags=article["tags"],
            categories=article["categories"],
            status=status,
            date_gmt=wordpress.date_gmt_for(scheduled) if status == "future" and scheduled else None,
            featured_media=featured["media_id"],
            featured_image_url=featured["url"],
        )
    except wordpress.PublishError as e:
        _finish_publish_attempt(
            conn, attempt_id, "failed", error_kind=e.kind, error_message=e.message, http_status=e.http_status
        )
        raise
    _finish_publish_attempt(
        conn,
        attempt_id,
        "draft" if status == "draft" else "scheduled" if status == "future" else "published",
        external_id=result["post_id"],
    )
    return result


def _wordpress_update_remote(conn, post: dict, access: dict, *, status: str, scheduled: datetime | None = None) -> dict:
    article = _wordpress_article(post)
    post_id = post["id"]
    attempt_id = _record_publish_attempt(conn, post_id, "status_sync", "started")
    try:
        featured = _wordpress_featured_media(post, access)
        image_url = featured["url"]
        featured_id = featured["media_id"]
        if not image_url and post.get("external_post_id"):
            existing = wordpress.existing_post_media(access, str(post["external_post_id"]))
            image_url = existing["image_url"]
            if not featured_id:
                featured_id = existing["featured_media"]
        result = wordpress.update_post(
            access,
            str(post["external_post_id"]),
            status=status,
            title=article["title"],
            content=article["content"],
            excerpt=article["excerpt"],
            slug=article["slug"],
            tags=article["tags"],
            categories=article["categories"],
            date_gmt=wordpress.date_gmt_for(scheduled) if status == "future" and scheduled else None,
            featured_media=featured_id,
            featured_image_url=image_url,
        )
    except wordpress.PublishError as e:
        _finish_publish_attempt(
            conn, attempt_id, "failed", error_kind=e.kind, error_message=e.message, http_status=e.http_status
        )
        raise
    _finish_publish_attempt(
        conn,
        attempt_id,
        "scheduled" if status == "future" else "published",
        external_id=result.get("post_id") or post["external_post_id"],
    )
    return result


def _apply_wordpress_result(conn, post: dict, result: dict, *, status: str, scheduled: datetime | None = None) -> None:
    post_id = post["id"]
    external_status = "published" if status == "publish" else "future" if status == "future" else "draft"
    published_at = now_iso() if status == "publish" else None
    local_status = "published" if status == "publish" else None
    with db._lock:
        conn.execute(
            "UPDATE posts SET external_post_id = ?, external_status = ?, external_checked_at = ?, "
            "fail_reason = NULL, status = COALESCE(?, status), "
            "published_at = COALESCE(?, published_at), updated_at = ? WHERE id = ?",
            (
                result.get("post_id") or post.get("external_post_id"),
                external_status,
                now_iso(),
                local_status,
                published_at,
                now_iso(),
                post_id,
            ),
        )


def _mark_wordpress_failed(
    conn,
    post_id: str,
    failure: wordpress.PublishError,
    attempt_id: str | None = None,
    *,
    kind: str = "create",
    only_scheduled: bool = True,
) -> None:
    transient = failure.kind == "transient"
    where = "WHERE id = ? AND status = 'scheduled'" if only_scheduled else "WHERE id = ?"
    with db._lock:
        conn.execute(
            f"UPDATE posts SET status = ?, fail_reason = ?, external_status = ?, external_checked_at = ?, updated_at = ? {where}",
            (
                "scheduled" if transient and only_scheduled else "failed",
                failure.message,
                "retrying" if transient else "failed",
                now_iso(),
                now_iso(),
                post_id,
            ),
        )
    if attempt_id:
        _finish_publish_attempt(
            conn,
            attempt_id,
            "failed",
            error_kind=failure.kind,
            error_message=failure.message,
            http_status=failure.http_status,
        )
    else:
        _record_publish_attempt(
            conn,
            post_id,
            kind,
            "failed",
            error_kind=failure.kind,
            error_message=failure.message,
            http_status=failure.http_status,
        )


def _create_due_wordpress_post(conn, post: dict, scheduled: datetime, current: datetime) -> None:
    post_id = post["id"]
    status = "future" if scheduled > current else "publish"
    try:
        access = _wordpress_access(conn, post)
        result = _wordpress_create_remote(conn, post, access, status=status, scheduled=scheduled)
    except wordpress.PublishError as e:
        _mark_wordpress_failed(conn, post_id, e)
        return
    except Exception:  # noqa: BLE001 - never surface raw tokens or provider internals
        log.exception("WordPress create failed for post %s", post_id)
        _mark_wordpress_failed(
            conn,
            post_id,
            wordpress.PublishError("transient", "WordPress publishing failed unexpectedly. This will be retried."),
        )
        return
    _apply_wordpress_result(conn, post, result, status=status, scheduled=scheduled)
    log.info("WordPress post %s created for post %s (%s)", result.get("post_id"), post_id, status)


def _sync_wordpress_status(conn, post: dict, scheduled: datetime, current: datetime) -> None:
    post_id = post["id"]
    try:
        access = _wordpress_access(conn, post)
        remote = wordpress.fetch_post_status(access, str(post["external_post_id"]))
    except wordpress.PublishError as e:
        _mark_wordpress_failed(conn, post_id, e, kind="status_sync")
        return
    except Exception:  # noqa: BLE001
        log.exception("WordPress status read failed for post %s", post_id)
        _mark_wordpress_failed(
            conn,
            post_id,
            wordpress.PublishError("transient", "Could not read the WordPress post status. This will be retried."),
            kind="status_sync",
        )
        return

    status = remote["status"]
    if status == "published":
        with db._lock:
            conn.execute(
                "UPDATE posts SET status = 'published', published_at = COALESCE(published_at, ?), "
                "external_status = 'published', external_checked_at = ?, fail_reason = NULL, updated_at = ? "
                "WHERE id = ? AND status = 'scheduled'",
                (now_iso(), now_iso(), now_iso(), post_id),
            )
        if status == "published":
            _record_publish_attempt(conn, post_id, "status_sync", "published", external_id=post.get("external_post_id"))
        log.info("WordPress post %s published for post %s", post.get("external_post_id"), post_id)
        return
    if status == "future":
        with db._lock:
            conn.execute(
                "UPDATE posts SET external_status = 'future', external_checked_at = ?, fail_reason = NULL, updated_at = ? "
                "WHERE id = ? AND status = 'scheduled'",
                (now_iso(), now_iso(), post_id),
            )
        return
    if status == "draft":
        # A locally scheduled post must not stay a remote draft forever: promote it
        # as soon as it is due (or give WordPress the future date).
        promote = "publish" if scheduled <= current else "future"
        try:
            result = _wordpress_update_remote(conn, post, access, status=promote, scheduled=scheduled)
        except wordpress.PublishError as e:
            _mark_wordpress_failed(conn, post_id, e, kind="status_sync")
            return
        _apply_wordpress_result(conn, post, result, status=promote, scheduled=scheduled)
        return
    if status == "deleted":
        _mark_wordpress_failed(
            conn,
            post_id,
            wordpress.PublishError("permanent", "The WordPress post was deleted or moved to trash. Create it again."),
            kind="status_sync",
        )
        return
    with db._lock:
        conn.execute(
            "UPDATE posts SET external_status = ?, external_checked_at = ?, fail_reason = NULL, updated_at = ? "
            "WHERE id = ? AND status = 'scheduled'",
            (status or "unknown", now_iso(), now_iso(), post_id),
        )


def _process_due_wordpress(conn, current: datetime) -> None:
    with db._lock:
        rows = conn.execute(
            "SELECT p.*, cl.timezone AS client_timezone, "
            "       sc.id AS connection_id, sc.status AS connection_status, sc.external_id AS site_id, "
            "       sc.handle AS site_url, sc.display_name AS site_name, "
            "       ma.path AS media_path, ma.mime AS media_mime "
            "FROM posts p "
            "LEFT JOIN clients cl ON cl.id = p.client_id "
            "LEFT JOIN social_connections sc ON sc.client_id = p.client_id AND sc.platform = 'wordpress' "
            "LEFT JOIN media_assets ma ON ma.id = p.media_asset_id "
            "WHERE p.platform = 'wordpress' AND p.status = 'scheduled' "
            "ORDER BY p.scheduled_at",
        ).fetchall()
    for raw in rows:
        post = dict(raw)
        try:
            scheduled = youtube.scheduled_utc(post.get("scheduled_at"), post.get("client_timezone"))
        except youtube.PublishError as e:
            _mark_wordpress_failed(
                conn, post["id"], wordpress.PublishError(e.kind, e.message, e.http_status)
            )
            continue
        if post.get("external_post_id"):
            if _recently_checked(post.get("external_checked_at"), current, 60):
                continue
            _sync_wordpress_status(conn, post, scheduled, current)
        else:
            if post.get("external_status") == "retrying" and _recently_checked(
                post.get("external_checked_at"), current, 60
            ):
                continue
            _create_due_wordpress_post(conn, post, scheduled, current)


def _wordpress_result(post_id: str, result: dict, *, local_status: str) -> dict:
    return {
        "ok": True,
        "post_id": post_id,
        "external_post_id": str(result.get("post_id") or ""),
        "external_status": str(result.get("status") or local_status),
        "url": str(result.get("url") or ""),
        "local_status": local_status,
    }


def save_wordpress_draft(conn, post_id: str) -> dict:
    """Create a WordPress draft for a locally saved article. Idempotent."""
    post = _wordpress_context(conn, post_id)
    if post.get("external_post_id"):
        if post.get("external_status") == "draft":
            return _wordpress_result(
                post_id,
                {"post_id": post["external_post_id"], "status": "draft", "url": ""},
                local_status=str(post.get("status") or "draft"),
            )
        raise wordpress.PublishError(
            "permanent",
            "This article already has a WordPress post. Saving it as a draft would overwrite that post.",
        )
    try:
        access = _wordpress_access(conn, post)
        result = _wordpress_create_remote(conn, post, access, status="draft", attempt_kind="draft")
    except wordpress.PublishError as e:
        _mark_wordpress_failed(conn, post_id, e, kind="draft", only_scheduled=False)
        raise
    _apply_wordpress_result(conn, post, result, status="draft")
    return _wordpress_result(post_id, result, local_status="draft")


def publish_wordpress_now(conn, post_id: str) -> dict:
    """Publish an article immediately or promote a saved draft, without duplicates."""
    post = _wordpress_context(conn, post_id)
    try:
        access = _wordpress_access(conn, post)
        if post.get("external_post_id"):
            if post.get("external_status") == "published":
                with db._lock:
                    conn.execute(
                        "UPDATE posts SET status = 'published', published_at = COALESCE(published_at, ?), "
                        "external_checked_at = ?, fail_reason = NULL, updated_at = ? WHERE id = ?",
                        (now_iso(), now_iso(), now_iso(), post_id),
                    )
                return _wordpress_result(
                    post_id,
                    {"post_id": post["external_post_id"], "status": "publish", "url": ""},
                    local_status="published",
                )
            result = _wordpress_update_remote(conn, post, access, status="publish")
        else:
            result = _wordpress_create_remote(conn, post, access, status="publish")
    except wordpress.PublishError as e:
        _mark_wordpress_failed(conn, post_id, e, kind="create", only_scheduled=False)
        raise
    _apply_wordpress_result(conn, post, result, status="publish")
    return _wordpress_result(post_id, result, local_status="published")


def publish_post_now(conn, post_id: str) -> dict:
    """Publish one post immediately where a real adapter exists.

    Returns a per-platform result: `published`, `uploaded`, `skipped`, or
    `failed`. Platforms without an adapter are reported honestly as skipped and
    never marked published.
    """
    with db._lock:
        row = conn.execute(
            "SELECT p.*, cl.timezone AS client_timezone, "
            "       sc.id AS connection_id, sc.status AS connection_status, "
            "       ma.path AS media_path "
            "FROM posts p "
            "LEFT JOIN clients cl ON cl.id = p.client_id "
            "LEFT JOIN social_connections sc ON sc.client_id = p.client_id AND sc.platform = p.platform "
            "LEFT JOIN media_assets ma ON ma.id = p.media_asset_id "
            "WHERE p.id = ? LIMIT 1",
            (post_id,),
        ).fetchone()
    if not row:
        return {"post_id": post_id, "platform": "", "status": "failed", "message": "That post no longer exists."}
    post = dict(row)
    platform = str(post.get("platform") or "")
    our_status = str(post.get("status") or "")
    if our_status == "published":
        return {"post_id": post_id, "platform": platform, "status": "skipped", "message": "Already published."}
    if our_status == "rejected":
        return {"post_id": post_id, "platform": platform, "status": "skipped", "message": "Rejected posts are not published."}

    if platform == "wordpress":
        try:
            result = publish_wordpress_now(conn, post_id)
        except wordpress.PublishError as e:
            return {"post_id": post_id, "platform": platform, "status": "failed", "message": e.message}
        message = "Published to WordPress"
        if result.get("url"):
            message = f"{message}: {result['url']}"
        return {"post_id": post_id, "platform": platform, "status": "published", "message": message}

    if platform == "youtube":
        current = datetime.now(timezone.utc)
        try:
            scheduled = youtube.scheduled_utc(post.get("scheduled_at"), post.get("client_timezone"))
        except youtube.PublishError:
            scheduled = current
        # Upload immediately: min(scheduled, current) disables native scheduling.
        with db._lock:
            conn.execute(
                "UPDATE posts SET status = 'scheduled', updated_at = ? WHERE id = ? AND status != 'published'",
                (now_iso(), post_id),
            )
        _upload_youtube_post(conn, post, min(scheduled, current), current)
        with db._lock:
            fresh = conn.execute(
                "SELECT status, external_post_id, external_status, fail_reason, privacy FROM posts WHERE id = ?",
                (post_id,),
            ).fetchone()
        if fresh and fresh["external_post_id"]:
            return {
                "post_id": post_id,
                "platform": platform,
                "status": "uploaded",
                "message": f"Uploaded to YouTube ({fresh['privacy'] or 'private'}) — the worker confirms publication shortly.",
            }
        reason = (fresh["fail_reason"] if fresh else None) or "YouTube upload did not start. Check the post for details."
        return {"post_id": post_id, "platform": platform, "status": "failed", "message": reason}

    reason = f"No real publishing adapter for {platform or 'this platform'} yet — not published."
    with db._lock:
        conn.execute(
            "UPDATE posts SET status = 'failed', fail_reason = ?, updated_at = ? WHERE id = ?",
            (reason, now_iso(), post_id),
        )
    return {"post_id": post_id, "platform": platform, "status": "skipped", "message": reason}


def process_due_posts(conn=None):
    """Publish due YouTube videos and WordPress articles. Other platforms
    still fail honestly because their adapters are not enabled."""
    c = conn or CONN
    if c is None:
        return
    current = datetime.now(timezone.utc)
    with db._lock:
        rows = c.execute(
            "SELECT p.*, cl.timezone AS client_timezone, "
            "       sc.id AS connection_id, sc.status AS connection_status, ma.path AS media_path "
            "FROM posts p "
            "LEFT JOIN clients cl ON cl.id = p.client_id "
            "LEFT JOIN social_connections sc ON sc.client_id = p.client_id AND sc.platform = 'youtube' "
            "LEFT JOIN media_assets ma ON ma.id = p.media_asset_id "
            "WHERE p.platform = 'youtube' AND p.status = 'scheduled' "
            "ORDER BY p.scheduled_at",
        ).fetchall()
    for raw in rows:
        post = dict(raw)
        try:
            scheduled = youtube.scheduled_utc(post.get("scheduled_at"), post.get("client_timezone"))
        except youtube.PublishError as e:
            _mark_youtube_failed(c, post["id"], e)
            continue
        if post.get("external_post_id"):
            interval = 300 if scheduled > current and post.get("external_status") == "native_scheduled" else 60
            if _recently_checked(post.get("external_checked_at"), current, interval):
                continue
            if post.get("external_status") == "processed" and scheduled > current:
                continue
            if not post.get("connection_id") or post.get("connection_status") != "connected":
                _mark_youtube_failed_message(
                    c,
                    post["id"],
                    "auth",
                    "The YouTube connection for this client is not connected. Reconnect the channel.",
                    attempt_kind="status_sync",
                )
                continue
            _sync_youtube_status(c, post, scheduled, current)
        else:
            if post.get("external_status") == "retrying" and _recently_checked(post.get("external_checked_at"), current, 60):
                continue
            _upload_youtube_post(c, post, scheduled, current)

    _process_due_wordpress(c, current)

    # Other platforms have no real adapter. Do not pretend they published.
    with db._lock:
        due = c.execute(
            "SELECT p.id, p.platform, sc.status AS connection_status "
            "FROM posts p LEFT JOIN social_connections sc "
            "  ON sc.client_id = p.client_id AND sc.platform = p.platform "
            "WHERE p.status = 'scheduled' AND p.platform NOT IN ('youtube','wordpress') "
            "AND p.scheduled_at IS NOT NULL AND p.scheduled_at <= ?",
            (now_iso(),),
        ).fetchall()
        for r in due:
            if r["connection_status"] == "connected":
                reason = f"OAuth for {r['platform'] or 'this platform'} is connected, but automatic publishing is not enabled yet."
            else:
                reason = f"No OAuth connection for {r['platform'] or 'this platform'}. Connect the client's account before this post can publish."
            c.execute(
                "UPDATE posts SET status='failed', fail_reason=?, updated_at=? WHERE id=?",
                (reason, now_iso(), r["id"]),
            )


def refresh_expiring_connections():
    """Renew tokens that expire soon. Failures are surfaced, never hidden."""
    soon = (datetime.now(timezone.utc) + timedelta(minutes=10)).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"
    with db._lock:
        rows = CONN.execute(
            "SELECT id FROM social_connections WHERE status = 'connected' "
            "AND expires_at IS NOT NULL AND expires_at <= ?",
            (soon,),
        ).fetchall()
    for r in rows:
        try:
            oauth.refresh(CONN, r["id"])
            log.info("refreshed OAuth token for connection %s", r["id"])
        except Exception:  # noqa: BLE001
            log.warning("OAuth token refresh failed for connection %s", r["id"], exc_info=True)


def worker_loop(stop: threading.Event):
    """Heartbeat plus due-post processing. Publishing requires real platform APIs."""
    WORKER["running"] = True
    while not stop.is_set():
        ts = now_iso()
        try:
            process_due_posts()
            refresh_expiring_connections()
            with db._lock:
                auth.prune_expired_sessions(CONN)
                CONN.execute(
                    "INSERT INTO scheduler_jobs(id, name, heartbeat_at, last_status) VALUES ('worker','worker',?, 'ok') "
                    "ON CONFLICT(name) DO UPDATE SET heartbeat_at = excluded.heartbeat_at, last_status = 'ok'",
                    (ts,),
                )
            WORKER["heartbeat_at"] = ts
        except Exception:  # noqa: BLE001
            log.exception("worker heartbeat failed")
        stop.wait(15)
    WORKER["running"] = False


def serve():
    global CONN
    config.ensure_dirs()
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s %(levelname)s %(name)s: %(message)s",
        handlers=[logging.FileHandler(config.LOG_DIR / "backend.log", encoding="utf-8"), logging.StreamHandler(sys.stdout)],
    )
    CONN = db.connect()
    applied = db.migrate(CONN)
    log.info("database %s ready (applied: %s)", config.DB_PATH, applied or "none")
    owner = auth.bootstrap_owner_from_env(CONN)
    if owner:
        log.info("owner account %s created from environment", owner["username"])
    stale = oauth.reconcile_connections(CONN)
    if stale:
        log.warning("marked %s OAuth connection(s) as needing reconnection (tokens absent)", stale)
    # Startup catch-up: a post scheduled while the app was closed must still upload.
    try:
        process_due_posts()
    except Exception:  # noqa: BLE001
        log.exception("startup publishing pass failed")
    stop = threading.Event()
    threading.Thread(target=worker_loop, args=(stop,), daemon=True).start()
    httpd = ThreadingHTTPServer((config.HOST, config.PORT), Handler)
    log.info("backend listening on http://%s:%s (origins: %s)", config.HOST, config.PORT, ", ".join(sorted(config.ALLOWED_ORIGINS)))
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        stop.set()
        httpd.server_close()
        CONN.close()
        log.info("backend stopped")


if __name__ == "__main__":
    serve()
