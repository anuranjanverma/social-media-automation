"""Immediate publish-all helper tests. Run: python -m unittest discover -s backend/tests -v"""
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

TMP = tempfile.mkdtemp(prefix="socialai-publish-all-test-")
os.environ.setdefault("SOCIALAI_DATA_DIR", TMP)
sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from backend import config, db, server, youtube  # noqa: E402


class PublishPostNowTest(unittest.TestCase):
    def setUp(self):
        config.ensure_dirs()
        self.conn = db.connect(Path(tempfile.mkdtemp(prefix="socialai-pa-db-")) / "test.sqlite")
        db.migrate(self.conn)
        self.conn.execute("INSERT INTO clients(id,name,timezone) VALUES ('c1','Client','Asia/Kolkata')")
        self.conn.execute(
            "INSERT INTO social_connections(id,client_id,platform,status,external_id) "
            "VALUES ('conn1','c1','youtube','connected','channel-1')"
        )
        media_id, relative = youtube.store_video("clip.mp4", "video/mp4", b"fake video")
        self.media_id = media_id
        self.conn.execute(
            "INSERT INTO media_assets(id,filename,mime,bytes,path) VALUES (?,?,?,?,?)",
            (media_id, "clip.mp4", "video/mp4", 10, relative),
        )

    def tearDown(self):
        self.conn.close()

    def add_post(self, post_id: str, platform: str, status: str = "approved", media=None):
        self.conn.execute(
            "INSERT INTO posts(id,client_id,platform,body,status,scheduled_at,title,description,tags,privacy,media_asset_id) "
            "VALUES (?,?,?,?,?,?,?,?,?,?,?)",
            (post_id, "c1", platform, "body", status, "2026-12-20T10:00", "Title", "Desc", "[]", "public", media),
        )

    @patch("backend.server.oauth.valid_youtube_access", return_value={"access_token": "tok", "channel_id": "channel-1"})
    @patch("backend.server.youtube.upload_video")
    def test_youtube_uploads_immediately_without_native_schedule(self, upload, _access):
        upload.return_value = {"video_id": "vid-9", "native_scheduled": False}
        self.add_post("p-yt", "youtube", media=self.media_id)
        result = server.publish_post_now(self.conn, "p-yt")
        self.assertEqual(result["status"], "uploaded")
        self.assertEqual(upload.call_count, 1)
        self.assertIsNone(upload.call_args.args[-1])  # no publishAt -> immediate upload
        row = dict(self.conn.execute("SELECT * FROM posts WHERE id='p-yt'").fetchone())
        self.assertEqual(row["external_post_id"], "vid-9")

    def test_unsupported_platform_is_skipped_honestly(self):
        self.add_post("p-ig", "instagram")
        result = server.publish_post_now(self.conn, "p-ig")
        self.assertEqual(result["status"], "skipped")
        self.assertIn("not published", result["message"].lower())
        row = dict(self.conn.execute("SELECT * FROM posts WHERE id='p-ig'").fetchone())
        self.assertNotEqual(row["status"], "published")
        self.assertEqual(row["status"], "failed")
        self.assertIn("no real publishing adapter", row["fail_reason"].lower())

    def test_unknown_post_fails_without_raising(self):
        result = server.publish_post_now(self.conn, "missing")
        self.assertEqual(result["status"], "failed")

    def test_already_published_is_skipped(self):
        self.add_post("p-done", "instagram", status="published")
        self.assertEqual(server.publish_post_now(self.conn, "p-done")["status"], "skipped")


if __name__ == "__main__":
    unittest.main()
