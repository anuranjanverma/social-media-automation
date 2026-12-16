"""WordPress.com and self-hosted WordPress publishing tests.

Run: python -m unittest discover -s backend/tests -v
"""
import base64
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

from backend import config, db, oauth, secrets_store, server, wordpress  # noqa: E402

OAUTH_AUTH = {
    "kind": "oauth",
    "access_token": "tok",
    "site_id": "123",
    "base": f"{wordpress.WPCOM_V2}/sites/123",
}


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
        self.assertEqual(wordpress._classify_http(404, b"{}", "base").kind, "permanent")
        self.assertIn("disabled", wordpress._classify_http(404, b"{}", "base").message.lower())

    def test_term_limits(self):
        self.assertEqual(len(wordpress.term_names([f"tag{i}" for i in range(20)], wordpress.MAX_TAGS)), 10)
        self.assertEqual(
            len(wordpress.term_names(",".join(f"cat{i}" for i in range(20)), wordpress.MAX_CATEGORIES)), 5
        )

    def test_site_url_normalization_and_safety(self):
        self.assertEqual(wordpress.normalize_site_url("blog.example/"), "https://blog.example")
        self.assertEqual(wordpress.normalize_site_url("blog.example/wp-json/wp/v2/"), "https://blog.example")
        self.assertEqual(wordpress.normalize_site_url("https://blog.example/site/wp-json/"), "https://blog.example/site")
        self.assertEqual(wordpress.normalize_site_url("http://localhost:8080/"), "http://localhost:8080")
        with self.assertRaises(wordpress.PublishError) as caught:
            wordpress.normalize_site_url("http://blog.example")
        self.assertIn("HTTPS", caught.exception.message)
        with self.assertRaises(wordpress.PublishError):
            wordpress.normalize_site_url("https://user:pass@blog.example")
        with self.assertRaises(wordpress.PublishError):
            wordpress.normalize_site_url("ftp://blog.example")
        self.assertEqual(
            wordpress.rest_base_candidates("https://blog.example"),
            ["https://blog.example/wp-json/wp/v2", "https://blog.example/?rest_route=/wp/v2"],
        )

    def test_rest_base_candidates_support_plain_and_rest_route_urls(self):
        self.assertEqual(
            wordpress._api_url("https://blog.example/wp-json/wp/v2", "posts/9", {"context": "edit"}),
            "https://blog.example/wp-json/wp/v2/posts/9?context=edit",
        )
        self.assertEqual(
            wordpress._api_url("https://blog.example/?rest_route=/wp/v2", "posts/9", {"context": "edit"}),
            "https://blog.example/?rest_route=/wp/v2/posts/9&context=edit",
        )

    def test_basic_headers_never_expose_the_password(self):
        headers = wordpress._headers({"kind": "basic", "username": "editor", "app_password": "abcd efgh"})
        expected = base64.b64encode(b"editor:abcd efgh").decode("ascii")
        self.assertEqual(headers["Authorization"], f"Basic {expected}")
        self.assertNotIn("abcd efgh", json.dumps({k: v for k, v in headers.items() if k != "Authorization"}))

    def test_create_post_sends_resolved_terms_and_future_date(self):
        captured = {}

        def fake_json(url, auth, payload, method="POST", context="request"):
            captured.update({"url": url, "auth": auth, "payload": payload})
            return {"id": 99, "status": "future", "link": "https://site.example/99"}

        scheduled = datetime(2027, 1, 2, 3, 4, 5, tzinfo=timezone.utc)
        with patch.object(wordpress, "_resolve_kind", side_effect=[["11"], ["21"]]), patch.object(
            wordpress, "_json_request", side_effect=fake_json
        ):
            result = wordpress.create_post(
                OAUTH_AUTH,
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
        self.assertEqual(captured["url"], f"{wordpress.WPCOM_V2}/sites/123/posts")
        self.assertEqual(captured["payload"]["tags"], [11])
        self.assertEqual(captured["payload"]["categories"], [21])
        self.assertEqual(captured["payload"]["status"], "future")
        self.assertEqual(captured["payload"]["date_gmt"], "2027-01-02T03:04:05Z")
        self.assertEqual(captured["payload"]["featured_media"], 55)
        self.assertNotIn("tok", json.dumps(captured["payload"]))

    def test_basic_create_uses_discovered_rest_base(self):
        captured = {}

        def fake_json(url, auth, payload, method="POST", context="request"):
            captured.update({"url": url, "auth": auth})
            return {"id": 5, "status": "draft", "link": ""}

        auth = {
            "kind": "basic",
            "username": "editor",
            "app_password": "app-pass",
            "base": "https://blog.example/?rest_route=/wp/v2",
        }
        with patch.object(wordpress, "_resolve_kind", side_effect=[[], []]), patch.object(
            wordpress, "_json_request", side_effect=fake_json
        ):
            result = wordpress.create_post(auth, title="T", content="<p>C</p>", status="draft")
        self.assertEqual(result["post_id"], "5")
        self.assertEqual(captured["url"], "https://blog.example/?rest_route=/wp/v2/posts")
        self.assertEqual(captured["auth"]["kind"], "basic")

    def test_discover_basic_falls_back_to_rest_route(self):
        calls = []

        def fake_json(url, auth, **kwargs):
            calls.append(url)
            if "/wp-json/wp/v2/users/me" in url:
                raise wordpress.PublishError("permanent", "WordPress REST API is disabled or blocked.", 404)
            if "rest_route=/wp/v2/users/me" in url:
                self.assertIn("rest_route=/wp/v2/users/me&context=edit", url)
                return {"id": 7, "slug": "editor", "name": "Editor"}
            if "rest_route=/" in url:
                return {"name": "My Blog"}
            raise AssertionError(url)

        with patch.object(wordpress, "_request_json", side_effect=fake_json):
            found = wordpress.discover_basic("https://blog.example", "editor", "app-pass")
        self.assertEqual(found["site_name"], "My Blog")
        self.assertEqual(found["rest_base"], "https://blog.example/?rest_route=/wp/v2")
        self.assertEqual(found["user_id"], "7")
        self.assertTrue(any("wp-json" in url for url in calls))

    def test_discover_basic_rejects_bad_password(self):
        def fake_json(url, auth, **kwargs):
            raise wordpress.PublishError("auth", "WordPress rejected the credentials.", 401)

        with patch.object(wordpress, "_request_json", side_effect=fake_json):
            with self.assertRaises(wordpress.PublishError) as caught:
                wordpress.discover_basic("https://blog.example", "editor", "wrong")
        self.assertEqual(caught.exception.kind, "auth")
        self.assertIn("Application Password", caught.exception.message)
        self.assertIn("normal login password", caught.exception.message)

    def test_upload_media_requires_an_image(self):
        config.ensure_dirs()
        video = config.MEDIA_DIR / "unit-blog.mp4"
        video.write_bytes(b"video")
        with self.assertRaises(wordpress.PublishError) as caught:
            wordpress.upload_media(OAUTH_AUTH, video, "video/mp4")
        self.assertEqual(caught.exception.kind, "permanent")

    def test_upload_media_sends_raw_bytes_and_returns_id(self):
        config.ensure_dirs()
        image = config.MEDIA_DIR / "unit-blog.png"
        image.write_bytes(b"png-bytes")
        captured = {}

        def fake_request(url, auth, *, data=None, content_type=None, method="GET", **kwargs):
            captured.update({"url": url, "auth": auth, "data": data, "ctype": content_type, "extra": kwargs})
            return {"id": 77, "source_url": "https://site.example/i.png"}

        with patch.object(wordpress, "_request_json", side_effect=fake_request):
            uploaded = wordpress.upload_media(OAUTH_AUTH, image, "image/png")
        self.assertEqual(uploaded["media_id"], "77")
        self.assertEqual(captured["ctype"], "image/png")
        self.assertEqual(captured["data"], b"png-bytes")
        self.assertNotIn("tok", json.dumps(captured["extra"]))

    def test_inline_image_is_placed_in_body_once(self):
        url = "https://site.example/wp-content/uploads/chart.png"
        body = wordpress._with_inline_image("<p>Article body</p>", url)
        self.assertTrue(body.startswith('<figure class="wp-block-image"><img src="'))
        self.assertIn(url, body)
        self.assertTrue(body.endswith("<p>Article body</p>"))
        self.assertEqual(wordpress._with_inline_image(body, url).count('src="' + url + '"'), 1)
        self.assertEqual(wordpress._with_inline_image("<p>No image</p>", ""), "<p>No image</p>")


class WordpressSchedulerTest(unittest.TestCase):
    def setUp(self):
        config.ensure_dirs()
        self.conn = db.connect(Path(tempfile.mkdtemp(prefix="socialai-wp-db-")) / "test.sqlite")
        db.migrate(self.conn)
        self.conn.execute("INSERT INTO clients(id,name,timezone) VALUES ('c1','Client','Asia/Kolkata')")
        self.conn.execute(
            "INSERT INTO social_connections(id,client_id,platform,status,external_id,handle,display_name,auth_kind,site_url) "
            "VALUES ('conn1','c1','wordpress','connected','123','https://site.example','Site','oauth','')"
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
            "media": None,
            **extra,
        }
        self.conn.execute(
            "INSERT INTO posts(id,client_id,platform,body,status,scheduled_at,title,description,excerpt,slug,tags,categories,media_asset_id) "
            "VALUES ('p1','c1','wordpress','body',?,?,?,?,?,?,?,?,?)",
            (
                values["status"],
                scheduled_at,
                values["title"],
                values["description"],
                values["excerpt"],
                values["slug"],
                values["tags"],
                values["categories"],
                values["media"],
            ),
        )

    def post(self):
        return dict(self.conn.execute("SELECT * FROM posts WHERE id='p1'").fetchone())

    @patch("backend.server.oauth.valid_wordpress_access", return_value=OAUTH_AUTH)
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

    @patch("backend.server.oauth.valid_wordpress_access", return_value=OAUTH_AUTH)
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

    @patch("backend.server.oauth.valid_wordpress_access", return_value=OAUTH_AUTH)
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

    @patch("backend.server.oauth.valid_wordpress_access", return_value=OAUTH_AUTH)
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
        self.assertEqual(update.call_args.args[1], "wp-4")
        row = self.post()
        self.assertEqual(row["status"], "published")
        self.assertEqual(row["external_post_id"], "wp-4")

    @patch("backend.server.oauth.valid_wordpress_access", return_value=OAUTH_AUTH)
    @patch("backend.server.wordpress.create_post")
    def test_permission_error_is_failed_with_clear_reason(self, create, _access):
        create.side_effect = wordpress.PublishError(
            "permission", "WordPress refused permission. The connected account needs permission to publish posts.", 403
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

    @patch("backend.server.oauth.valid_wordpress_access", return_value=OAUTH_AUTH)
    @patch("backend.server.wordpress.create_post")
    def test_transient_error_stays_scheduled_for_retry(self, create, _access):
        create.side_effect = wordpress.PublishError("transient", "WordPress is temporarily unavailable.", 503)
        self.add_post(utc_local(-1, "Asia/Kolkata"))
        server.process_due_posts(self.conn)
        row = self.post()
        self.assertEqual(row["status"], "scheduled")
        self.assertEqual(row["external_status"], "retrying")
        self.assertIn("temporarily", row["fail_reason"])

    @patch("backend.server.oauth.valid_wordpress_access", return_value=OAUTH_AUTH)
    @patch(
        "backend.server.wordpress.upload_media",
        return_value={"media_id": "42", "url": "https://site.example/photo.jpg"},
    )
    def test_publish_includes_uploaded_image_in_body(self, upload, _access):
        config.ensure_dirs()
        media = config.MEDIA_DIR / "inline-photo.jpg"
        media.write_bytes(b"jpg")
        self.conn.execute(
            "INSERT INTO media_assets(id,filename,mime,bytes,path) VALUES ('m1','inline-photo.jpg','image/jpeg',3,'inline-photo.jpg')"
        )
        self.add_post(utc_local(-1, "Asia/Kolkata"), media="m1")
        captured = {}

        def fake_json(url, auth, payload=None, **kwargs):
            captured.update({"url": url, "payload": payload})
            return {"id": 55, "status": "publish", "link": "https://site.example/5"}

        with patch.object(wordpress, "_resolve_kind", return_value=[]), patch.object(
            wordpress, "_json_request", side_effect=fake_json
        ):
            server.publish_wordpress_now(self.conn, "p1")
        upload.assert_called_once()
        content = captured["payload"]["content"]
        self.assertIn('<img src="https://site.example/photo.jpg"', content)
        self.assertEqual(content.count('src="https://site.example/photo.jpg"'), 1)
        self.assertEqual(captured["payload"]["featured_media"], 42)

    def test_existing_post_media_reads_inline_image(self):
        fetched = {}

        def fake_json(url, auth, **kwargs):
            fetched.update({"url": url, "auth": auth})
            if "/posts/8" in url:
                return {"id": 8, "content": {"raw": '<p>x</p><img src="https://site.example/a.png"/>'}, "featured_media": 0}
            raise AssertionError(url)

        with patch.object(wordpress, "_request_json", side_effect=fake_json):
            found = wordpress.existing_post_media(OAUTH_AUTH, "8")
        self.assertEqual(found["image_url"], "https://site.example/a.png")
        self.assertIsNone(found["featured_media"])
        self.assertIn("context=edit", fetched["url"])

    def test_existing_post_media_falls_back_to_featured_attachment(self):
        def fake_json(url, auth, **kwargs):
            if "/posts/9" in url:
                return {"id": 9, "content": {"raw": "<p>no image</p>"}, "featured_media": 123}
            if "/media/123" in url:
                return {"id": 123, "source_url": "https://site.example/featured.png"}
            raise AssertionError(url)

        with patch.object(wordpress, "_request_json", side_effect=fake_json):
            found = wordpress.existing_post_media(OAUTH_AUTH, "9")
        self.assertEqual(found["image_url"], "https://site.example/featured.png")
        self.assertEqual(found["featured_media"], "123")

    @patch("backend.server.oauth.valid_wordpress_access", return_value=OAUTH_AUTH)
    @patch(
        "backend.server.wordpress.upload_media",
        return_value={"media_id": "43", "url": "https://site.example/new.jpg"},
    )
    def test_publish_promotes_existing_draft_and_includes_new_image_in_body(self, upload, _access):
        config.ensure_dirs()
        media = config.MEDIA_DIR / "new-photo.jpg"
        media.write_bytes(b"jpg")
        self.conn.execute(
            "INSERT INTO media_assets(id,filename,mime,bytes,path) VALUES ('m1','new-photo.jpg','image/jpeg',3,'new-photo.jpg')"
        )
        self.add_post(utc_local(-1, "Asia/Kolkata"), media="m1")
        self.conn.execute(
            "UPDATE posts SET external_post_id='9', external_status='draft', external_checked_at=NULL WHERE id='p1'"
        )
        captured = {}

        def fake_json(url, auth, payload=None, **kwargs):
            captured.update({"url": url, "payload": payload})
            if payload is None:
                return {"id": 9, "content": {"raw": "<p>old</p>"}, "featured_media": 0}
            return {"id": 9, "status": "publish", "link": "https://site.example/9"}

        with patch.object(wordpress, "_resolve_kind", return_value=[]), patch.object(
            wordpress, "_json_request", side_effect=fake_json
        ):
            server.publish_wordpress_now(self.conn, "p1")
        upload.assert_called_once()
        content = captured["payload"]["content"]
        self.assertEqual(content.count('src="https://site.example/new.jpg"'), 1)
        self.assertEqual(captured["payload"]["featured_media"], 43)
        self.assertIn("/posts/9", captured["url"])

    @patch("backend.server.oauth.valid_wordpress_access", side_effect=oauth.OAuthError("No WordPress site is selected."))
    @patch("backend.server.wordpress.create_post")
    def test_missing_site_fails_before_publishing(self, create, _access):
        self.add_post(utc_local(-1, "Asia/Kolkata"))
        server.process_due_posts(self.conn)
        create.assert_not_called()
        row = self.post()
        self.assertEqual(row["status"], "failed")
        self.assertIn("site", row["fail_reason"].lower())

    @patch("backend.server.oauth.valid_wordpress_access", return_value=OAUTH_AUTH)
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

    @patch("backend.server.oauth.valid_wordpress_access", return_value=OAUTH_AUTH)
    @patch("backend.server.wordpress.create_post")
    def test_publish_now_marks_local_published(self, create, _access):
        create.return_value = {"post_id": "wp-now", "status": "publish", "url": "https://site.example/now"}
        self.add_post(None, status="draft")
        result = server.publish_wordpress_now(self.conn, "p1")
        self.assertEqual(result["local_status"], "published")
        row = self.post()
        self.assertEqual(row["status"], "published")
        self.assertEqual(row["external_status"], "published")


class WordpressBasicConnectionTest(unittest.TestCase):
    def setUp(self):
        config.ensure_dirs()
        self.conn = db.connect(Path(tempfile.mkdtemp(prefix="socialai-wp-basic-")) / "test.sqlite")
        db.migrate(self.conn)
        self.conn.execute("INSERT INTO clients(id,name) VALUES ('c1','Client')")

    def tearDown(self):
        self.conn.close()

    def found(self):
        return {
            "site_url": "https://blog.example",
            "rest_base": "https://blog.example/wp-json/wp/v2",
            "site_name": "My Blog",
            "user_id": "7",
            "username": "Editor",
        }

    @patch("backend.wordpress.discover_basic")
    def test_connect_stores_kind_url_and_encrypted_password_only(self, discover):
        discover.return_value = self.found()
        result = oauth.connect_wordpress_basic(self.conn, "c1", "https://blog.example", "editor", "app-pass")
        row = dict(self.conn.execute("SELECT * FROM social_connections WHERE client_id='c1'").fetchone())
        self.assertEqual(row["auth_kind"], "basic")
        self.assertEqual(row["site_url"], "https://blog.example")
        self.assertEqual(row["status"], "connected")
        self.assertEqual(row["display_name"], "My Blog")
        self.assertEqual(secrets_store.get_key(f"wp-basic:{row['id']}"), json.dumps({"username": "editor", "app_password": "app-pass"}))
        self.assertNotIn("app-pass", json.dumps(row))
        self.assertNotIn("app-pass", json.dumps(result))

    @patch("backend.wordpress.discover_basic")
    def test_connecting_again_reuses_the_same_connection(self, discover):
        discover.return_value = self.found()
        first = oauth.connect_wordpress_basic(self.conn, "c1", "https://blog.example", "editor", "app-pass")
        second = oauth.connect_wordpress_basic(self.conn, "c1", "https://blog.example", "editor", "app-pass-2")
        self.assertEqual(first["connection"]["id"], second["connection"]["id"])
        count = self.conn.execute("SELECT COUNT(*) AS n FROM social_connections WHERE platform='wordpress'").fetchone()["n"]
        self.assertEqual(count, 1)
        connection_id = first["connection"]["id"]
        self.assertIn("app-pass-2", secrets_store.get_key(f"wp-basic:{connection_id}"))

    @patch("backend.wordpress.discover_basic")
    def test_valid_access_uses_basic_credentials(self, discover):
        discover.return_value = self.found()
        result = oauth.connect_wordpress_basic(self.conn, "c1", "https://blog.example", "editor", "app-pass")
        with patch.object(wordpress, "discover_basic", return_value=self.found()):
            access = oauth.valid_wordpress_access(self.conn, result["connection"]["id"])
        self.assertEqual(access["kind"], "basic")
        self.assertEqual(access["base"], "https://blog.example/wp-json/wp/v2")
        self.assertEqual(access["username"], "editor")
        self.assertEqual(access["app_password"], "app-pass")

    @patch("backend.wordpress.discover_basic")
    def test_disconnect_clears_both_secret_kinds(self, discover):
        discover.return_value = self.found()
        result = oauth.connect_wordpress_basic(self.conn, "c1", "https://blog.example", "editor", "app-pass")
        connection_id = result["connection"]["id"]
        oauth.disconnect(self.conn, connection_id)
        row = dict(self.conn.execute("SELECT * FROM social_connections WHERE id=?", (connection_id,)).fetchone())
        self.assertEqual(row["status"], "not_connected")
        self.assertEqual(row["auth_kind"], "oauth")
        self.assertEqual(row["site_url"], "")
        self.assertFalse(secrets_store.get_key(f"wp-basic:{connection_id}"))
        self.assertFalse(secrets_store.get_key(f"oauth-token:{connection_id}"))

    @patch("backend.wordpress.discover_basic")
    def test_reconcile_keeps_valid_basic_connection(self, discover):
        discover.return_value = self.found()
        result = oauth.connect_wordpress_basic(self.conn, "c1", "https://blog.example", "editor", "app-pass")
        oauth.reconcile_connections(self.conn)
        row = dict(self.conn.execute("SELECT * FROM social_connections WHERE id=?", (result["connection"]["id"],)).fetchone())
        self.assertEqual(row["status"], "connected")

    @patch("backend.wordpress.discover_basic")
    def test_reconcile_marks_missing_basic_secret_as_stale(self, discover):
        discover.return_value = self.found()
        result = oauth.connect_wordpress_basic(self.conn, "c1", "https://blog.example", "editor", "app-pass")
        connection_id = result["connection"]["id"]
        secrets_store.set_key(f"wp-basic:{connection_id}", "")
        oauth.reconcile_connections(self.conn)
        row = dict(self.conn.execute("SELECT * FROM social_connections WHERE id=?", (connection_id,)).fetchone())
        self.assertEqual(row["status"], "not_connected")
        self.assertIn("Application Password", row["last_error"])

    @patch("backend.wordpress.discover_basic", side_effect=wordpress.PublishError("auth", "WordPress rejected the credentials.", 401))
    def test_bad_credentials_are_not_saved(self, _discover):
        with self.assertRaises(oauth.OAuthError):
            oauth.connect_wordpress_basic(self.conn, "c1", "https://blog.example", "editor", "wrong")
        count = self.conn.execute("SELECT COUNT(*) AS n FROM social_connections").fetchone()["n"]
        self.assertEqual(count, 0)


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
        self.assertEqual(conn["auth_kind"], "oauth")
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
        token = re.search(r'name="token" value="([^"]+)"', page).group(1)
        site_id = re.search(r'name="site_id" value="2"', page)
        self.assertIsNotNone(site_id)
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
