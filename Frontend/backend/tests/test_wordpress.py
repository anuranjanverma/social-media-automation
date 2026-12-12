"""WordPress.com publishing tests. Run: python -m unittest discover -s backend/tests -v"""
import json
import os
import re
import sys
import tempfile
import unittest
import urllib.parse
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch

TMP = tempfile.mkdtemp(prefix="socialai-wordpress-test-")
os.environ.setdefault("SOCIALAI_DATA_DIR", TMP)
sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from backend import config, db, oauth, server, wordpress  # noqa: E402


def utc_local(minutes: int, tz: str = "UTC") -> str:
    zone = timezone(timedelta(hours=5, minutes=30)) if tz == "Asia/Kolkata" else timezone.utc
    return (datetime.now(timezone.utc).astimezone(zone) + timedelta(minutes=minutes)).strftime("%Y-%m-%dT%H:%M")


class WordpressUtilsTest(unittest.TestCase):
    def test_normalizes_and_deduplicates_sites(self):
        payload = {
            "sites": [
                {"ID": 2, "URL": "https://b.example", "name": "B"},
                {"ID": "1", "URL": "https://a.example/", "name": ""},
                {"ID": 2, "URL": "https://b.example", "name": "B duplicate"},
                {"ID": "", "URL": "https://broken.example", "name": "Broken"},
            ]
        }
        sites = wordpress.normalize_sites(payload)
        self.assertEqual([s["site_id"] for s in sites], ["1", "2"])
        self.assertEqual(sites[0]["name"], "a.example")
        self.assertEqual(sites[1]["domain"], "b.example")

    def test_error_classification(self):
        self.assertEqual(wordpress._classify_http(401, b"{}").kind, "auth")
        self.assertEqual(wordpress._classify_http(403, b'{"error":"forbidden"}').kind, "permission")
        self.assertEqual(wordpress._classify_http(400, b"{}").kind, "permanent")
        self.assertEqual(wordpress._classify_http(429, b"{}").kind, "transient")
        self.assertEqual(wordpress._classify_http(503, b"{}").kind, "transient")

    def test_term_limits(self):
        self.assertEqual(len(wordpress.term_names([f"tag{i}" for i in range(20)], wordpress.MAX_TAGS)), 10)
        self.assertEqual(
            len(wordpress.term_names(",".join(f"cat{i}" for i in range(20)), wordpress.MAX_CATEGORIES)), 5
        )

    def test_create_post_sends_resolved_terms_and_future_date(self):
        captured = {}

        def fake_form(url, token, form, method="POST"):
            captured.update({"url": url, "token": token, "form": form})
            return {"ID": "99", "status": "future", "URL": "https://site.example/99"}

        scheduled = datetime(2027, 1, 2, 3, 4, 5, tzinfo=timezone.utc)
        with patch.object(wordpress, "_resolve_kind", side_effect=[["11"], ["21"]]), patch.object(
            wordpress, "_request_form", side_effect=fake_form
        ):
            result = wordpress.create_post(
                "secret-token",
                "123",
                title="Hello",
                content="<p>Body</p>",
                excerpt="Short",
                slug="hello",
                tags=["One"],
                categories=["News"],
                status="future",
                date_gmt=wordpress.date_gmt_for(scheduled),
                featured_media="55",
            )
        self.assertEqual(result["post_id"], "99")
        self.assertEqual(captured["form"]["tags"], "11")
        self.assertEqual(captured["form"]["categories"], "21")
        self.assertEqual(captured["form"]["status"], "future")
        self.assertEqual(captured["form"]["date_gmt"], "2027-01-02T03:04:05Z")
        self.assertEqual(captured["form"]["featured_media"], "55")
        self.assertNotIn("secret-token", json.dumps(captured["form"]))

    def test_upload_media_requires_an_image(self):
        config.ensure_dirs()
        video = config.MEDIA_DIR / "unit-blog.mp4"
        video.write_bytes(b"video")
        with self.assertRaises(wordpress.PublishError) as caught:
            wordpress.upload_media("tok", "1", video, "video/mp4")
        self.assertEqual(caught.exception.kind, "permanent")

    def test_upload_media_sends_file_boundary_and_returns_id(self):
        config.ensure_dirs()
        image = config.MEDIA_DIR / "unit-blog.png"
        image.write_bytes(b"png-bytes")
        captured = {}

        def fake_request(url, token, *, data=None, content_type=None, method="GET"):
            captured.update({"url": url, "token": token, "data": data, "ctype": content_type})
            return {"media": [{"ID": "77", "URL": "https://site.example/i.png"}]}

        with patch.object(wordpress, "_request", side_effect=fake_request):
            uploaded = wordpress.upload_media("secret-token", "123", image, "image/png")
        self.assertEqual(uploaded["media_id"], "77")
        self.assertIn("multipart/form-data", captured["ctype"])
        self.assertIn(b"png-bytes", captured["data"])
        self.assertNotIn(b"secret-token", captured["data"])


class WordpressSchedulerTest(unittest.TestCase):
    def setUp(self):
        config.ensure_dirs()
        self.conn = db.connect(Path(tempfile.mkdtemp(prefix="socialai-wp-db-")) / "test.sqlite")
        db.migrate(self.conn)
        self.conn.execute("INSERT INTO clients(id,name,timezone) VALUES ('c1','Client','Asia/Kolkata')")
        self.conn.execute(
            "INSERT INTO social_connections(id,client_id,platform,status,external_id,handle,display_name) "
            "VALUES ('conn1','c1','wordpress','connected','123','https://site.example','Site')"
        )

    def tearDown(self):
        self.conn.close()

    def add_post(self, scheduled_at: str, **extra):
        values = {
            "status": "scheduled",
            "title": "An article",
            "description": "<p>Article body</p>",
            "excerpt": "Excerpt",
            "slug": "article",
            "tags": '["health"]',
            "categories": '["Guides"]',
            **extra,
        }
        self.conn.execute(
            "INSERT INTO posts(id,client_id,platform,body,status,scheduled_at,title,description,excerpt,slug,tags,categories) "
            "VALUES ('p1','c1','wordpress','body',?,?,?,?,?,?,?,?)",
            (
                values["status"],
                scheduled_at,
                values["title"],
                values["description"],
                values["excerpt"],
                values["slug"],
                values["tags"],
                values["categories"],
            ),
        )

    def post(self):
        return dict(self.conn.execute("SELECT * FROM posts WHERE id='p1'").fetchone())

    @patch("backend.server.oauth.valid_wordpress_access", return_value={"access_token": "tok", "site_id": "123"})
    @patch("backend.server.wordpress.create_post")
    def test_future_post_creates_one_wordpress_future_post(self, create, _access):
        create.return_value = {"post_id": "wp-1", "status": "future", "url": "https://site.example/1"}
        self.add_post(utc_local(15, "Asia/Kolkata"))
        server.process_due_posts(self.conn)
        server.process_due_posts(self.conn)
        self.assertEqual(create.call_count, 1)
        kwargs = create.call_args.kwargs
        self.assertEqual(kwargs["status"], "future")
        self.assertTrue(kwargs["date_gmt"].endswith("Z"))
        row = self.post()
        self.assertEqual(row["external_post_id"], "wp-1")
        self.assertEqual(row["external_status"], "future")
        self.assertEqual(row["status"], "scheduled")
        attempts = self.conn.execute("SELECT status FROM publish_attempts WHERE post_id='p1'").fetchall()
        self.assertEqual([a["status"] for a in attempts], ["scheduled"])

    @patch("backend.server.oauth.valid_wordpress_access", return_value={"access_token": "tok", "site_id": "123"})
    @patch("backend.server.wordpress.create_post")
    def test_due_post_publishes_and_becomes_published(self, create, _access):
        create.return_value = {"post_id": "wp-2", "status": "publish", "url": "https://site.example/2"}
        self.add_post(utc_local(-1, "Asia/Kolkata"))
        server.process_due_posts(self.conn)
        self.assertEqual(create.call_args.kwargs["status"], "publish")
        row = self.post()
        self.assertEqual(row["status"], "published")
        self.assertEqual(row["external_status"], "published")
        self.assertIsNotNone(row["published_at"])

    @patch("backend.server.oauth.valid_wordpress_access", return_value={"access_token": "tok", "site_id": "123"})
    @patch("backend.server.wordpress.fetch_post_status")
    @patch("backend.server.wordpress.create_post")
    def test_restart_syncs_existing_external_id_without_duplicate(self, create, fetch, _access):
        fetch.return_value = {"status": "published", "url": "https://site.example/3"}
        self.add_post(utc_local(-5, "Asia/Kolkata"))
        self.conn.execute(
            "UPDATE posts SET external_post_id='wp-3', external_status='future', external_checked_at=NULL WHERE id='p1'"
        )
        server.process_due_posts(self.conn)
        create.assert_not_called()
        fetch.assert_called_once()
        row = self.post()
        self.assertEqual(row["status"], "published")
        self.assertEqual(row["external_status"], "published")

    @patch("backend.server.oauth.valid_wordpress_access", return_value={"access_token": "tok", "site_id": "123"})
    @patch("backend.server.wordpress.update_post")
    def test_due_saved_draft_is_promoted_without_a_second_post(self, update, _access):
        update.return_value = {"post_id": "wp-4", "status": "publish", "url": "https://site.example/4"}
        self.add_post(utc_local(-1, "Asia/Kolkata"))
        self.conn.execute(
            "UPDATE posts SET external_post_id='wp-4', external_status='draft', external_checked_at=NULL WHERE id='p1'"
        )
        with patch("backend.server.wordpress.fetch_post_status", return_value={"status": "draft", "url": ""}):
            server.process_due_posts(self.conn)
        update.assert_called_once()
        self.assertEqual(update.call_args.args[2], "wp-4")
        row = self.post()
        self.assertEqual(row["status"], "published")
        self.assertEqual(row["external_post_id"], "wp-4")

    @patch("backend.server.oauth.valid_wordpress_access", return_value={"access_token": "tok", "site_id": "123"})
    @patch("backend.server.wordpress.create_post")
    def test_permission_error_is_failed_with_clear_reason(self, create, _access):
        create.side_effect = wordpress.PublishError(
            "permission", "WordPress.com refused permission. The connected account needs permission to publish posts.", 403
        )
        self.add_post(utc_local(-1, "Asia/Kolkata"))
        server.process_due_posts(self.conn)
        row = self.post()
        self.assertEqual(row["status"], "failed")
        self.assertIn("permission", row["fail_reason"].lower())
        attempt = dict(
            self.conn.execute("SELECT * FROM publish_attempts WHERE post_id='p1' ORDER BY attempt_no DESC").fetchone()
        )
        self.assertEqual(attempt["error_kind"], "permission")

    @patch("backend.server.oauth.valid_wordpress_access", return_value={"access_token": "tok", "site_id": "123"})
    @patch("backend.server.wordpress.create_post")
    def test_transient_error_stays_scheduled_for_retry(self, create, _access):
        create.side_effect = wordpress.PublishError("transient", "WordPress.com is temporarily unavailable.", 503)
        self.add_post(utc_local(-1, "Asia/Kolkata"))
        server.process_due_posts(self.conn)
        row = self.post()
        self.assertEqual(row["status"], "scheduled")
        self.assertEqual(row["external_status"], "retrying")
        self.assertIn("temporarily", row["fail_reason"])

    @patch("backend.server.oauth.valid_wordpress_access", side_effect=oauth.OAuthError("No WordPress.com site is selected."))
    @patch("backend.server.wordpress.create_post")
    def test_missing_site_fails_before_publishing(self, create, _access):
        self.add_post(utc_local(-1, "Asia/Kolkata"))
        server.process_due_posts(self.conn)
        create.assert_not_called()
        row = self.post()
        self.assertEqual(row["status"], "failed")
        self.assertIn("site", row["fail_reason"].lower())

    @patch("backend.server.oauth.valid_wordpress_access", return_value={"access_token": "tok", "site_id": "123"})
    @patch("backend.server.wordpress.create_post")
    def test_save_draft_creates_a_remote_draft_once(self, create, _access):
        create.return_value = {"post_id": "wp-draft", "status": "draft", "url": "https://site.example/draft"}
        self.add_post(None, status="draft")
        result = server.save_wordpress_draft(self.conn, "p1")
        self.assertEqual(result["external_post_id"], "wp-draft")
        row = self.post()
        self.assertEqual(row["status"], "draft")
        self.assertEqual(row["external_status"], "draft")
        again = server.save_wordpress_draft(self.conn, "p1")
        self.assertEqual(again["external_post_id"], "wp-draft")
        self.assertEqual(create.call_count, 1)

    @patch("backend.server.oauth.valid_wordpress_access", return_value={"access_token": "tok", "site_id": "123"})
    @patch("backend.server.wordpress.create_post")
    def test_publish_now_marks_local_published(self, create, _access):
        create.return_value = {"post_id": "wp-now", "status": "publish", "url": "https://site.example/now"}
        self.add_post(None, status="draft")
        result = server.publish_wordpress_now(self.conn, "p1")
        self.assertEqual(result["local_status"], "published")
        row = self.post()
        self.assertEqual(row["status"], "published")
        self.assertEqual(row["external_status"], "published")


class WordpressOAuthTest(unittest.TestCase):
    def setUp(self):
        config.ensure_dirs()
        self.conn = db.connect(Path(tempfile.mkdtemp(prefix="socialai-wp-oauth-")) / "test.sqlite")
        db.migrate(self.conn)
        self.conn.execute("INSERT INTO clients(id,name) VALUES ('c1','Client')")
        self.conn.execute("INSERT INTO social_connections(id,client_id,platform) VALUES ('conn1','c1','wordpress')")
        self.app = oauth.save_app(
            self.conn,
            {
                "platform": "wordpress",
                "app_client_id": "client-id",
                "client_secret": "client-secret",
                "redirect_uri": "http://127.0.0.1:8765/api/oauth/callback",
            },
        )

    def tearDown(self):
        self.conn.close()

    def state(self) -> str:
        url = oauth.begin(self.conn, "conn1")
        return urllib.parse.parse_qs(urllib.parse.urlsplit(url).query)["state"][0]

    @patch("backend.wordpress.list_sites")
    @patch("backend.oauth.exchange_code", return_value={"access_token": "tok", "token_type": "bearer", "scope": "global", "expires_at": None})
    def test_single_site_is_selected_automatically(self, _exchange, sites):
        sites.return_value = [{"site_id": "123", "url": "https://one.example", "name": "One", "domain": "one.example"}]
        code, page = oauth.complete(self.conn, {"state": self.state(), "code": "abc"})
        self.assertEqual(code, 200)
        self.assertIn("One", page)
        conn = dict(self.conn.execute("SELECT * FROM social_connections WHERE id='conn1'").fetchone())
        self.assertEqual(conn["status"], "connected")
        self.assertEqual(conn["external_id"], "123")
        self.assertEqual(conn["handle"], "https://one.example")

    @patch("backend.wordpress.list_sites")
    @patch("backend.oauth.exchange_code", return_value={"access_token": "tok", "token_type": "bearer", "scope": "global", "expires_at": None})
    def test_several_sites_use_a_one_time_selection_token(self, _exchange, sites):
        sites.return_value = [
            {"site_id": "1", "url": "https://one.example", "name": "One", "domain": "one.example"},
            {"site_id": "2", "url": "https://two.example", "name": "Two", "domain": "two.example"},
        ]
        code, page = oauth.complete(self.conn, {"state": self.state(), "code": "abc"})
        self.assertEqual(code, 200)
        self.assertIn("Choose a WordPress.com site", page)
        match = re.search(r"select\?token=([^&\"']+)&amp;site_id=2|select\?token=([^&\"']+)&site_id=2", page)
        self.assertIsNotNone(match)
        token = match.group(1) or match.group(2)
        code, selected = oauth.select_wordpress_site(self.conn, token, "2")
        self.assertEqual(code, 200)
        self.assertIn("Two", selected)
        conn = dict(self.conn.execute("SELECT * FROM social_connections WHERE id='conn1'").fetchone())
        self.assertEqual(conn["status"], "connected")
        self.assertEqual(conn["external_id"], "2")
        again, _ = oauth.select_wordpress_site(self.conn, token, "2")
        self.assertEqual(again, 400)

    @patch("backend.wordpress.list_sites", return_value=[])
    @patch("backend.oauth.exchange_code", return_value={"access_token": "tok", "token_type": "bearer", "scope": "global", "expires_at": None})
    def test_zero_sites_is_a_clear_error(self, _exchange, _sites):
        code, page = oauth.complete(self.conn, {"state": self.state(), "code": "abc"})
        self.assertEqual(code, 400)
        self.assertIn("No WordPress.com site", page)
        conn = dict(self.conn.execute("SELECT * FROM social_connections WHERE id='conn1'").fetchone())
        self.assertEqual(conn["status"], "error")

    def test_selection_token_expires(self):
        token = oauth._remember_site_selection("conn1", [{"site_id": "1", "url": "https://one.example", "name": "One"}])
        with oauth._site_selection_lock:
            oauth._SITE_SELECTIONS[token]["created_at"] -= oauth.STATE_TTL_SECONDS + 1
        code, page = oauth.select_wordpress_site(self.conn, token, "1")
        self.assertEqual(code, 400)
        self.assertIn("expired", page.lower())

    def test_wordpress_tokens_do_not_refresh(self):
        oauth._save_token("conn1", {"access_token": "tok", "expires_at": None})
        result = oauth.refresh(self.conn, "conn1")
        self.assertTrue(result["ok"])
        self.assertIsNone(result["expires_at"])


if __name__ == "__main__":
    unittest.main()
