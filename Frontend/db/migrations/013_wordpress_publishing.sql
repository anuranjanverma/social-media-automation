-- WordPress.com blog publishing: article fields per post and the sites returned by
-- the OAuth handshake. A connection targets exactly one selected site.

ALTER TABLE posts ADD COLUMN excerpt TEXT NOT NULL DEFAULT '';
ALTER TABLE posts ADD COLUMN slug TEXT NOT NULL DEFAULT '';
ALTER TABLE posts ADD COLUMN categories TEXT NOT NULL DEFAULT '[]';
ALTER TABLE posts ADD COLUMN seo_title TEXT NOT NULL DEFAULT '';
ALTER TABLE posts ADD COLUMN seo_description TEXT NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_posts_wordpress_due ON posts(platform, status, scheduled_at);

-- Sites are non-secret metadata. The access token stays in the encrypted store.
CREATE TABLE IF NOT EXISTS wordpress_sites (
  connection_id TEXT NOT NULL REFERENCES social_connections(id) ON DELETE CASCADE,
  site_id       TEXT NOT NULL,
  url           TEXT NOT NULL DEFAULT '',
  name          TEXT NOT NULL DEFAULT '',
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (connection_id, site_id)
);

-- WordPress needs a "permission" error class and draft attempts. SQLite cannot
-- alter a CHECK constraint, so rebuild the audit table while preserving rows.
CREATE TABLE publish_attempts_new (
  id            TEXT PRIMARY KEY,
  post_id       TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  platform      TEXT NOT NULL DEFAULT 'youtube',
  kind          TEXT NOT NULL DEFAULT 'upload', -- upload | create | draft | media_upload | status_sync
  attempt_no    INTEGER NOT NULL DEFAULT 1,
  status        TEXT NOT NULL DEFAULT 'started', -- started | scheduled | uploaded | draft | published | failed
  error_kind    TEXT,                            -- auth | permission | quota | permanent | transient
  error_message TEXT,
  http_status   INTEGER,
  external_id   TEXT,
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CHECK (status IN ('started','scheduled','uploaded','draft','published','failed')),
  CHECK (error_kind IS NULL OR error_kind IN ('auth','permission','quota','permanent','transient'))
);

INSERT INTO publish_attempts_new(id, post_id, platform, kind, attempt_no, status, error_kind, error_message, http_status, external_id, created_at)
  SELECT id, post_id, platform, kind, attempt_no, status, error_kind, error_message, http_status, external_id, created_at
  FROM publish_attempts;

DROP TABLE publish_attempts;
ALTER TABLE publish_attempts_new RENAME TO publish_attempts;

CREATE UNIQUE INDEX IF NOT EXISTS uq_publish_attempts_post_no ON publish_attempts(post_id, attempt_no);
CREATE INDEX IF NOT EXISTS idx_publish_attempts_post ON publish_attempts(post_id, created_at);
