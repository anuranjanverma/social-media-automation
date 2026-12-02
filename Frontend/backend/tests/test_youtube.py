"""YouTube publishing unit tests. Run: python -m unittest discover -s backend/tests -v"""
import json
import os
import sys
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch

TMP = tempfile.mkdtemp(prefix="socialai-youtube-test-")
os.environ.setdefault("SOCIALAI_DATA_DIR", TMP)
sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from backend import config, db, oauth, server, youtube  # noqa: E402


class YouTubeUtilsTest(unittest.TestCase):
    def test_local_wall_clock_converts_to_utc(self):
        scheduled = youtube.scheduled_utc("2026-12-02T10:00", "Asia/Kolkata")
        self.assertEqual(scheduled.isoformat(), "2026-12-02T04:30:00+00:00")

    def test_native_schedule_only_when_far_enough_ahead(self):
        now = datetime(2026, 12, 2, 10, 0, tzinfo=timezone.utc)
        self.assertIsNotNone(youtube.native_schedule_time(now + timedelta(minutes=15), now))
        self.assertIsNone(youtube.native_schedule_time(now + timedelta(minutes=5), now))
        self.assertIsNone(youtube.native_schedule_time(now - timedelta(minutes=1), now))

    def test_metadata_uses_private_publish_at_for_native_schedule(self):
        publish_at = datetime(2026, 12, 2, 4, 30, tzinfo=timezone.utc)
        metadata = youtube.build_metadata("chan", "Title", "Desc", ["tag"], "public", publish_at)
        self.assertEqual(metadata["status"]["privacyStatus"], "private")
        self.assertEqual(metadata["status"]["publishAt"], "2026-12-02T04:30:00Z")
        self.assertEqual(metadata["snippet"]["title"], "Title")

    def test_error_classification(self):
        quota = youtube._classify_http(
            403, json.dumps({"error": {"errors": [{"reason": "quotaExceeded"}]}}).encode()
        )
        self.assertEqual(quota.kind, "quota")
        self.assertEqual(youtube._classify_http(401, b"{}").kind, "auth")
        self.assertEqual(youtube._classify_http(400, b"{}").kind, "permanent")
        self.assertEqual(youtube._classify_http(503, b"{}").kind, "transient")

    def test_upload_sends_video_bytes_and_metadata_once(self):
        config.ensure_dirs()
        path = config.MEDIA_DIR / "unit-upload.mp4"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(b"video-bytes")
        captured = {}

        def fake_request(url, *, access_token, data=None, headers=None, method="GET", timeout=None):
            captured["url"] = url
            captured["data"] = data
            captured["headers"] = headers
            captured["timeout"] = timeout
            return {"id": "vid-1"}

        with patch.object(youtube, "_request", side_effect=fake_request):
            result = youtube.upload_video("secret-token", path, "chan", "Title", "Desc", [], "public", None)
        self.assertEqual(result["video_id"], "vid-1")
        self.assertIn("multipart", captured["headers"]["Content-Type"])
        self.assertIn(b"video-bytes", captured["data"])
        self.assertIn(b'"title": "Title"', captured["data"])
        self.assertNotIn(b"secret-token", captured["data"])


class YouTubeTokenHelperTest(unittest.TestCase):
    @patch("backend.oauth._load_token", return_value={"access_token": "fresh", "expires_at": ""})
    @patch("backend.oauth._connection_row", return_value={"platform": "youtube", "external_id": "chan-1"})
    def test_returns_token_and_channel_without_refresh(self, _row, _token):
        access = oauth.valid_youtube_access(None, "conn1")
        self.assertEqual(access, {"access_token": "fresh", "channel_id": "chan-1"})

    @patch("backend.oauth._mark_connected")
    @patch("backend.oauth.fetch_profile", return_value={"external_id": "chan-2"})
    @patch("backend.oauth._load_token", return_value={"access_token": "fresh", "expires_at": ""})
    @patch("backend.oauth._connection_row", return_value={"platform": "youtube", "external_id": None})
    def test_resolves_missing_channel_id(self, _row, _token, _profile, _mark):
        access = oauth.valid_youtube_access(None, "conn1")
        self.assertEqual(access["channel_id"], "chan-2")
        _mark.assert_called_once()

    @patch("backend.oauth.refresh")
    @patch("backend.oauth._load_token", side_effect=[{"access_token": "old", "expires_at": "2000-01-01T00:00:00Z"}, {"access_token": "new", "expires_at": "2099-01-01T00:00:00Z"}])
    @patch("backend.oauth._connection_row", return_value={"platform": "youtube", "external_id": "chan-1"})
    def test_refreshes_an_expiring_token(self, _row, _token, refresh):
        access = oauth.valid_youtube_access(None, "conn1")
        self.assertEqual(access["access_token"], "new")
        refresh.assert_called_once()


class YouTubeSchedulerTest(unittest.TestCase):
    def setUp(self):
        config.ensure_dirs()
        self.conn = db.connect(Path(tempfile.mkdtemp(prefix="socialai-yt-db-")) / "test.sqlite")
        db.migrate(self.conn)
        self.conn.execute("INSERT INTO clients(id,name,timezone) VALUES ('c1','Client','Asia/Kolkata')")
        self.conn.execute(
            "INSERT INTO social_connections(id,client_id,platform,status,external_id) "
            "VALUES ('conn1','c1','youtube','connected','channel-1')"
        )
        self.media_id, self.relative = youtube.store_video("clip.mp4", "video/mp4", b"fake video")
        self.conn.execute(
            "INSERT INTO media_assets(id,filename,mime,bytes,path) VALUES (?,?,?,?,?)",
            (self.media_id, "clip.mp4", "video/mp4", 10, self.relative),
        )

    def tearDown(self):
        self.conn.close()

    def add_post(self, scheduled_at: str, **extra):
        values = {
            "media": self.media_id,
            "title": "Test video",
            "description": "Description",
            "tags": '["tag"]',
            "privacy": "private",
            "status": "scheduled",
            **extra,
        }
        self.conn.execute(
            "INSERT INTO posts(id,client_id,platform,body,status,scheduled_at,title,description,tags,privacy,media_asset_id) "
            "VALUES ('p1','c1','youtube','body',?,?,?,?,?,?,?)",
            (
                values["status"],
                scheduled_at,
                values["title"],
                values["description"],
                values["tags"],
                values["privacy"],
                values["media"],
            ),
        )

    def post(self):
        return dict(self.conn.execute("SELECT * FROM posts WHERE id='p1'").fetchone())

    def local_in(self, minutes: int) -> str:
        # Asia/Kolkata is UTC+05:30. Use UTC now shifted so the local wall clock is ahead.
        return (datetime.now(timezone.utc).astimezone(timezone(timedelta(hours=5, minutes=30))) + timedelta(minutes=minutes)).strftime(
            "%Y-%m-%dT%H:%M"
        )

    @patch("backend.server.oauth.valid_youtube_access", return_value={"access_token": "tok", "channel_id": "channel-1"})
    @patch("backend.server.youtube.upload_video")
    def test_future_post_uploads_once_and_stays_scheduled(self, upload, _access):
        upload.return_value = {"video_id": "vid-1", "native_scheduled": True}
        self.add_post(self.local_in(15))
        server.process_due_posts(self.conn)
        server.process_due_posts(self.conn)
        self.assertEqual(upload.call_count, 1)
        row = self.post()
        self.assertEqual(row["external_post_id"], "vid-1")
        self.assertEqual(row["status"], "scheduled")
        self.assertEqual(row["external_status"], "native_scheduled")
        self.assertIsNotNone(upload.call_args.args[-1])  # publishAt
        attempts = self.conn.execute("SELECT status FROM publish_attempts WHERE post_id='p1'").fetchall()
        self.assertEqual([a["status"] for a in attempts], ["scheduled"])

    @patch("backend.server.oauth.valid_youtube_access", return_value={"access_token": "tok", "channel_id": "channel-1"})
    @patch("backend.server.youtube.upload_video")
    def test_quota_error_fails_with_clear_reason(self, upload, _access):
        upload.side_effect = youtube.PublishError("quota", "YouTube upload quota is exhausted. Try again after the quota resets.", 403)
        self.add_post(self.local_in(-1))
        server.process_due_posts(self.conn)
        row = self.post()
        self.assertEqual(row["status"], "failed")
        self.assertIn("quota", row["fail_reason"].lower())
        attempt = dict(self.conn.execute("SELECT * FROM publish_attempts WHERE post_id='p1' ORDER BY attempt_no DESC").fetchone())
        self.assertEqual(attempt["error_kind"], "quota")

    @patch("backend.server.oauth.valid_youtube_access", return_value={"access_token": "tok", "channel_id": "channel-1"})
    @patch("backend.server.youtube.upload_video")
    def test_missing_video_fails_before_upload(self, upload, _access):
        self.add_post(self.local_in(15), media=None)
        server.process_due_posts(self.conn)
        upload.assert_not_called()
        row = self.post()
        self.assertEqual(row["status"], "failed")
        self.assertIn("video", row["fail_reason"].lower())

    @patch("backend.server.oauth.valid_youtube_access", return_value={"access_token": "tok", "channel_id": "channel-1"})
    @patch("backend.server.youtube.fetch_video_status")
    def test_status_sync_marks_published(self, fetch, _access):
        fetch.return_value = {
            "upload_status": "processed",
            "privacy_status": "public",
            "publish_at": "",
            "failure_reason": "",
            "rejection_reason": "",
            "processing_status": "succeeded",
        }
        self.add_post(self.local_in(-5))
        self.conn.execute(
            "UPDATE posts SET external_post_id='vid-1', external_status='native_scheduled' WHERE id='p1'"
        )
        server.process_due_posts(self.conn)
        row = self.post()
        self.assertEqual(row["status"], "published")
        self.assertEqual(row["external_status"], "processed")
        self.assertIsNotNone(row["published_at"])


if __name__ == "__main__":
    unittest.main()
