"""Run: python -m unittest discover -s backend/tests -v"""
import json
import os
import sys
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
from pathlib import Path
from unittest.mock import patch

TMP = tempfile.mkdtemp(prefix="socialai-test-")
os.environ["SOCIALAI_DATA_DIR"] = TMP
os.environ["SOCIALAI_BACKEND_PORT"] = "8799"
sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from backend import auth, config, db, secrets_store, server  # noqa: E402

BASE = "http://127.0.0.1:8799"
ORIGIN = "http://localhost:8080"

SESSION_COOKIE: str | None = None
LAST_HEADERS: dict[str, str] = {}

_SERVER_LOCK = threading.Lock()
_SERVER_STARTED = False


def ensure_server():
    global _SERVER_STARTED
    with _SERVER_LOCK:
        if _SERVER_STARTED:
            return
        threading.Thread(target=server.serve, daemon=True).start()
        for _ in range(50):
            try:
                urllib.request.urlopen(BASE + "/api/health", timeout=0.5)
                break
            except Exception:  # noqa: BLE001
                time.sleep(0.1)
        _SERVER_STARTED = True


def call(path, body=None, token=None, origin=ORIGIN, raw=None, ctype="application/json", host=None, send_cookie=True):
    global SESSION_COOKIE
    data = raw if raw is not None else (json.dumps(body).encode() if body is not None else None)
    req = urllib.request.Request(BASE + path, data=data, method="POST" if data is not None else "GET")
    if origin:
        req.add_header("Origin", origin)
    if token:
        req.add_header("X-SocialAI-Token", token)
    if host:
        req.add_header("Host", host)
    if send_cookie and SESSION_COOKIE is not None:
        req.add_header("Cookie", f"socialai_session={SESSION_COOKIE}")
    if data is not None:
        req.add_header("Content-Type", ctype)

    def remember(headers):
        global SESSION_COOKIE
        LAST_HEADERS.clear()
        LAST_HEADERS.update({k: v for k, v in headers.items()})
        sc = headers.get("Set-Cookie")
        if sc:
            first = sc.split(";")[0]
            if first.startswith("socialai_session="):
                value = first.split("=", 1)[1]
                SESSION_COOKIE = value or None

    try:
        with urllib.request.urlopen(req, timeout=5) as r:
            remember(r.headers)
            b = r.read()
            return r.status, (json.loads(b) if r.headers.get("Content-Type") == "application/json" else b)
    except urllib.error.HTTPError as e:
        remember(e.headers)
        body = e.read()
        if e.headers.get("Content-Type") == "application/json":
            return e.code, json.loads(body or b"{}")
        return e.code, body


class BackendTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        ensure_server()
        code, setup = call("/api/auth/setup", {
            "username": "owner",
            "password": "correct-horse-battery-staple",
            "display_name": "Studio Owner",
        }, send_cookie=False)
        assert code == 200, setup
        cls.token = call("/api/session")[1]["token"]

    def test_health_reports_schema_and_worker(self):
        code, h = call("/api/health")
        self.assertEqual(code, 200)
        self.assertIn(h["schema"], (
            "001_init", "002_content", "003_provider_comments", "004_clients",
            "005_client_calendars", "006_global_calendar", "007_client_event_ownership",
            "008_topic_calendar", "009_client_social_handles", "010_social_oauth",
            "011_youtube_publishing", "012_post_media_required", "013_wordpress_publishing",
            "014_wordpress_connection_kinds", "015_auth", "016_post_attachments",
        ))
        self.assertTrue(h["worker"]["running"])

    def test_other_websites_are_refused(self):
        code, _ = call("/api/session", origin="https://evil.example")
        self.assertEqual(code, 403)

    def test_token_required_for_data(self):
        code, _ = call("/api/db/query", {"sql": "SELECT 1", "params": []})
        self.assertEqual(code, 401)

    def test_data_requires_signed_in_session(self):
        # A valid per-run token alone must not open data routes without a session.
        code, _ = call("/api/session", token=self.token, send_cookie=False)
        self.assertEqual(code, 401)
        code, _ = call("/api/db/query", {"sql": "SELECT 1", "params": []}, self.token, send_cookie=False)
        self.assertEqual(code, 401)

    def test_query_and_transaction_rollback(self):
        t = self.token
        call("/api/db/query", {"sql": "INSERT INTO calendars(id,name) VALUES ('c1','Med')", "params": []}, t)
        code, _ = call("/api/db/batch", {"statements": [
            {"sql": "INSERT INTO events(id,calendar_id,name,start_date,end_date) VALUES ('e1','c1','A','2027-01-01','2027-01-01')", "params": []},
            {"sql": "INSERT INTO events(id,calendar_id,name,start_date,end_date) VALUES ('e2','c1','a','2027-01-01','2027-01-01')", "params": []},
        ]}, t)
        self.assertEqual(code, 409)  # duplicate -> whole batch rolled back
        _, r = call("/api/db/query", {"sql": "SELECT COUNT(*) AS n FROM events", "params": []}, t)
        self.assertEqual(r["rows"][0]["n"], 0)

    def test_dangerous_sql_blocked(self):
        code, _ = call("/api/db/query", {"sql": "ATTACH DATABASE 'x.db' AS x", "params": []}, self.token)
        self.assertEqual(code, 403)
        code, _ = call("/api/db/query", {"sql": "PRAGMA writable_schema = 1", "params": []}, self.token)
        self.assertEqual(code, 403)

    def test_api_keys_are_never_returned(self):
        code, r = call("/api/secrets", {"provider_id": "p1", "api_key": "sk-test-1234567890ABCD"}, self.token)
        self.assertEqual(code, 200)
        self.assertEqual(r["hint"], "••••ABCD")
        self.assertNotIn("1234567890", config.SECRETS_PATH.read_text())  # stored encoded, not plain
        self.assertEqual(secrets_store.get_key("p1"), "sk-test-1234567890ABCD")

    def test_backup_download_and_restore(self):
        t = self.token
        call("/api/db/query", {"sql": "INSERT OR IGNORE INTO calendars(id,name) VALUES ('keep','Keep me')", "params": []}, t)
        code, data = call("/api/backup/download", token=t)
        self.assertEqual(code, 200)
        self.assertTrue(data.startswith(b"SQLite format 3"))
        call("/api/db/query", {"sql": "DELETE FROM calendars WHERE id='keep'", "params": []}, t)
        code, r = call("/api/backup/restore", token=t, raw=data, ctype="application/octet-stream")
        self.assertEqual(code, 200)
        self.assertTrue(Path(r["safety_backup"]).exists())
        _, q = call("/api/db/query", {"sql": "SELECT name FROM calendars WHERE id='keep'", "params": []}, t)
        self.assertEqual(q["rows"][0]["name"], "Keep me")

    def test_restore_rejects_non_sqlite(self):
        code, _ = call("/api/backup/restore", token=self.token, raw=b"not a db" * 10, ctype="application/octet-stream")
        self.assertEqual(code, 400)

    def test_media_upload_is_stored_and_served_safely(self):
        payload = b"\x00\x00\x00\x18ftypmp42fake-video"
        code, r = call("/api/media/upload?filename=clip.mp4", token=self.token, raw=payload, ctype="video/mp4")
        self.assertEqual(code, 200)
        asset = r["asset"]
        stored = config.MEDIA_DIR / asset["path"]
        self.assertTrue(stored.is_file())
        self.assertEqual(stored.read_bytes(), payload)
        code, served = call(f"/api/media/{asset['id']}")
        self.assertEqual(code, 200)
        self.assertEqual(served, payload)
        image = b"\x89PNG\r\n\x1a\nfake-image"
        code, r = call("/api/media/upload?filename=cover.png", token=self.token, raw=image, ctype="image/png")
        self.assertEqual(code, 200)
        self.assertTrue((config.MEDIA_DIR / r["asset"]["path"]).is_file())
        code, _ = call("/api/media/upload?filename=../evil.mp4", token=self.token, raw=payload, ctype="video/mp4")
        self.assertEqual(code, 400)
        code, _ = call("/api/media/upload?filename=notes.txt", token=self.token, raw=b"hello", ctype="text/plain")
        self.assertEqual(code, 400)
        code, _ = call("/api/media/upload?filename=cover.png", token=self.token, raw=image, ctype="video/mp4")
        self.assertEqual(code, 400)

    def test_oauth_app_secret_stays_out_of_the_database_and_api(self):
        t = self.token
        call("/api/db/query", {"sql": "INSERT INTO clients(id,name) VALUES ('oauth-client','OAuth Client')", "params": []}, t)
        code, r = call(
            "/api/oauth/app",
            {
                "platform": "linkedin",
                "client_id": None,
                "app_client_id": "li-app-id",
                "client_secret": "li-super-secret",
                "redirect_uri": "http://127.0.0.1:8799/api/oauth/callback",
            },
            t,
        )
        self.assertEqual(code, 200)
        self.assertNotIn("li-super-secret", json.dumps(r))
        self.assertEqual(r["app"]["has_client_secret"], 1)
        _, q = call("/api/db/query", {"sql": "SELECT * FROM social_oauth_apps", "params": []}, t)
        self.assertNotIn("li-super-secret", json.dumps(q))

        call(
            "/api/db/query",
            {"sql": "INSERT INTO social_connections(id,client_id,platform) VALUES ('conn-1','oauth-client','linkedin')", "params": []},
            t,
        )
        code, started = call("/api/oauth/start", {"connection_id": "conn-1"}, t)
        self.assertEqual(code, 200)
        self.assertIn("linkedin.com/oauth/v2/authorization", started["authorize_url"])
        self.assertIn("state=", started["authorize_url"])

        code, _ = call("/api/oauth/app/delete", {"platform": "linkedin", "client_id": None}, t)
        self.assertEqual(code, 200)
        _, q = call(
            "/api/db/query",
            {"sql": "SELECT * FROM social_oauth_apps WHERE platform = 'linkedin'", "params": []},
            t,
        )
        self.assertEqual(q["rows"], [])

    def test_oauth_callback_rejects_unknown_state(self):
        code, page = call("/api/oauth/callback?state=unknown&code=x", origin=None)
        self.assertEqual(code, 400)
        self.assertIn(b"expired", page.lower())

    def test_wordpress_site_selection_accepts_its_own_origin(self):
        # The selection form is served by the local backend, so its Origin is the
        # backend host rather than the frontend dev server.
        code, page = call(
            "/api/oauth/wordpress/select?token=unknown&site_id=1",
            origin="http://127.0.0.1:8799",
        )
        self.assertEqual(code, 400)
        self.assertIn(b"expired", page.lower())

    def test_wordpress_basic_test_and_connect_api(self):
        t = self.token
        call("/api/db/query", {"sql": "INSERT INTO clients(id,name) VALUES ('wp-api','WP API')", "params": []}, t)
        found = {
            "site_url": "https://blog.example",
            "rest_base": "https://blog.example/wp-json/wp/v2",
            "site_name": "My Blog",
            "user_id": "7",
            "username": "Editor",
        }
        payload = {
            "site_url": "https://blog.example",
            "username": "editor",
            "app_password": "app-pass-1234",
        }
        with patch("backend.wordpress.discover_basic", return_value=found):
            code, tested = call("/api/wordpress/test", payload, t)
            self.assertEqual(code, 200)
            self.assertEqual(tested["site_name"], "My Blog")
            self.assertNotIn("app-pass-1234", json.dumps(tested))
            code, connected = call("/api/wordpress/connect", {**payload, "client_id": "wp-api"}, t)
            self.assertEqual(code, 200)
            self.assertEqual(connected["connection"]["auth_kind"], "basic")
            self.assertEqual(connected["connection"]["site_url"], "https://blog.example")
            self.assertNotIn("app-pass-1234", json.dumps(connected))
        _, q = call("/api/db/query", {"sql": "SELECT * FROM social_connections WHERE client_id='wp-api'", "params": []}, t)
        self.assertNotIn("app-pass-1234", json.dumps(q))
        self.assertEqual(q["rows"][0]["auth_kind"], "basic")

    def test_oauth_tunnel_host_only_reaches_the_callback(self):
        code, _ = call(
            "/api/oauth/app",
            {
                "platform": "pinterest",
                "client_id": None,
                "app_client_id": "pin-app-id",
                "client_secret": "pin-secret",
                "redirect_uri": "https://tunnel.example/api/oauth/callback",
            },
            self.token,
        )
        self.assertEqual(code, 200)
        # The tunnel host is not a general data host.
        code, _ = call("/api/session", host="tunnel.example")
        self.assertEqual(code, 403)
        # It is accepted on the callback endpoint (unknown state -> 400, not 403).
        code, page = call("/api/oauth/callback?state=unknown&code=x", origin=None, host="tunnel.example")
        self.assertEqual(code, 400)
        self.assertIn(b"expired", page.lower())


class AuthTest(unittest.TestCase):
    def test_hash_roundtrip(self):
        h = auth.hash_password("correct-horse-battery")
        self.assertTrue(auth.verify_password("correct-horse-battery", h))
        self.assertFalse(auth.verify_password("wrong-password-xx", h))

    def test_short_password_rejected(self):
        with self.assertRaises(ValueError):
            auth.hash_password("short")

    def test_setup_login_logout_and_change_password_flow(self):
        # Fresh in-memory database with the full schema; swap it in as the server DB.
        import sqlite3

        ensure_server()
        mem = sqlite3.connect(":memory:", check_same_thread=False)
        mem.row_factory = sqlite3.Row
        mem.execute("PRAGMA foreign_keys = ON")
        db.migrate(mem)
        global SESSION_COOKIE
        saved_conn, saved_cookie = server.CONN, SESSION_COOKIE
        SESSION_COOKIE = None
        server.CONN = mem
        try:
            code, st = call("/api/auth/status", send_cookie=False)
            self.assertEqual(code, 200)
            self.assertTrue(st["setup_required"])

            code, created = call("/api/auth/setup", {
                "username": "owner", "password": "correct-horse-battery-staple",
            }, send_cookie=False)
            self.assertEqual(code, 200, created)
            self.assertEqual(created["user"]["username"], "owner")
            self.assertIn("HttpOnly", LAST_HEADERS.get("Set-Cookie", ""))
            first_token = SESSION_COOKIE
            self.assertTrue(first_token)

            # Setup cannot run twice.
            code, _ = call("/api/auth/setup", {
                "username": "second", "password": "another-long-password",
            }, send_cookie=False)
            self.assertEqual(code, 409)

            # Wrong password is rejected; the correct one signs in with a new session.
            code, _ = call("/api/auth/login", {"username": "owner", "password": "wrong-password-xx"}, send_cookie=False)
            self.assertEqual(code, 401)
            code, logged = call("/api/auth/login", {"username": "owner", "password": "correct-horse-battery-staple"}, send_cookie=False)
            self.assertEqual(code, 200, logged)
            second_token = SESSION_COOKIE
            self.assertTrue(second_token)
            self.assertNotEqual(second_token, first_token)

            # Changing the password keeps the current session and revokes the others.
            code, _ = call("/api/auth/change-password", {
                "current_password": "correct-horse-battery-staple",
                "new_password": "a-brand-new-long-password",
            })
            self.assertEqual(code, 200)
            self.assertIsNotNone(auth.session_user(mem, second_token))
            self.assertIsNone(auth.session_user(mem, first_token))

            # Logout revokes the current session and clears the cookie.
            code, _ = call("/api/auth/logout", {})
            self.assertEqual(code, 200)
            self.assertIn("Max-Age=0", LAST_HEADERS.get("Set-Cookie", ""))
            self.assertIsNone(auth.session_user(mem, second_token))
            code, _ = call("/api/auth/me", send_cookie=False)
            self.assertEqual(code, 401)
        finally:
            server.CONN = saved_conn
            SESSION_COOKIE = saved_cookie
            mem.close()


if __name__ == "__main__":
    unittest.main()
