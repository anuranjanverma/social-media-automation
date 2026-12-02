-- YouTube scheduled publishing: media reference, external id, privacy, and audit trail.
-- Scheduled times stay local wall-clock values on posts; the backend converts them to
-- UTC using the client's timezone only when talking to YouTube.

ALTER TABLE posts ADD COLUMN media_asset_id TEXT REFERENCES media_assets(id) ON DELETE SET NULL;
ALTER TABLE posts ADD COLUMN external_post_id TEXT;
ALTER TABLE posts ADD COLUMN external_status TEXT NOT NULL DEFAULT '';
ALTER TABLE posts ADD COLUMN external_checked_at TEXT;
ALTER TABLE posts ADD COLUMN privacy TEXT NOT NULL DEFAULT 'private';
ALTER TABLE posts ADD COLUMN title TEXT NOT NULL DEFAULT '';
ALTER TABLE posts ADD COLUMN description TEXT NOT NULL DEFAULT '';
ALTER TABLE posts ADD COLUMN tags TEXT NOT NULL DEFAULT '[]';

ALTER TABLE media_assets ADD COLUMN path TEXT NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_posts_youtube_due ON posts(platform, status, scheduled_at);
CREATE INDEX IF NOT EXISTS idx_posts_external ON posts(external_post_id);

-- One row per upload/status-sync attempt. Never stores tokens or request headers.
CREATE TABLE IF NOT EXISTS publish_attempts (
  id            TEXT PRIMARY KEY,
  post_id       TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  platform      TEXT NOT NULL DEFAULT 'youtube',
  kind          TEXT NOT NULL DEFAULT 'upload', -- upload | status_sync
  attempt_no    INTEGER NOT NULL DEFAULT 1,
  status        TEXT NOT NULL DEFAULT 'started', -- started | scheduled | uploaded | published | failed
  error_kind    TEXT,                            -- auth | quota | permanent | transient
  error_message TEXT,
  http_status   INTEGER,
  external_id   TEXT,
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CHECK (status IN ('started','scheduled','uploaded','published','failed')),
  CHECK (error_kind IS NULL OR error_kind IN ('auth','quota','permanent','transient'))
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_publish_attempts_post_no ON publish_attempts(post_id, attempt_no);
CREATE INDEX IF NOT EXISTS idx_publish_attempts_post ON publish_attempts(post_id, created_at);
