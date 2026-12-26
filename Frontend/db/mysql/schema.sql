-- SocialAI Studio — standalone MySQL 8.0.16+ schema.
--
-- This is a 1:1 MySQL mirror of the SQLite schema in Frontend/db/migrations
-- (through 016_post_attachments). It is NOT wired into the app; the project
-- keeps using SQLite. Use this file to create a separate MySQL database, for
-- example for reporting, staging, or a future migration.
--
-- Notes on the SQLite -> MySQL mapping:
--   * TEXT ids stay VARCHAR(64) so they remain indexable with utf8mb4.
--   * ISO-8601 timestamp strings become DATETIME(3); YYYY-MM-DD dates become DATE.
--   * 0/1 INTEGER flags become TINYINT(1).
--   * JSON-in-TEXT columns stay LONGTEXT (DEFAULT ('[]')), not native JSON,
--     so the stored values match the SQLite rows byte for byte.
--   * SQLite lower(...) / ifnull(...) unique indexes rely on the case-insensitive
--     utf8mb4_unicode_ci collation and generated *_key columns.
--   * The partial unique index on events(event_code, year) becomes a UNIQUE key
--     on (event_code, start_year); NULL event_code rows never collide in MySQL.

CREATE DATABASE IF NOT EXISTS `socialai`
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;

USE `socialai`;

-- ---------------------------------------------------------------------------
-- Schema version tracking (mirrors SQLite schema_migrations)
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS schema_migrations (
  version    VARCHAR(64) NOT NULL,
  applied_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (version)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------------
-- Settings, AI providers and request logs
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS app_settings (
  `key`      VARCHAR(191) NOT NULL,
  value      LONGTEXT NOT NULL,
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`key`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS ai_providers (
  id                VARCHAR(64) NOT NULL,
  name              VARCHAR(255) NOT NULL,
  provider_type     VARCHAR(64) NOT NULL,
  protocol          VARCHAR(64) NOT NULL,
  base_url          VARCHAR(1024) NOT NULL DEFAULT '',
  model_id          VARCHAR(255) NOT NULL DEFAULT '',
  context_window    INT NULL,
  max_output        INT NOT NULL DEFAULT 4096,
  thinking_effort   VARCHAR(32) NOT NULL DEFAULT 'none',
  image_input       TINYINT(1) NOT NULL DEFAULT 0,
  timeout_ms        INT NOT NULL DEFAULT 90000,
  retry_count       INT NOT NULL DEFAULT 1,
  enabled           TINYINT(1) NOT NULL DEFAULT 1,
  is_default        TINYINT(1) NOT NULL DEFAULT 0,
  fallback_priority INT NOT NULL DEFAULT 100,
  has_api_key       TINYINT(1) NOT NULL DEFAULT 0,
  api_key_hint      VARCHAR(255) NULL,
  last_test_at      DATETIME(3) NULL,
  last_test_ok      TINYINT(1) NULL,
  last_test_ms      INT NULL,
  last_test_message LONGTEXT NULL,
  created_at        DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at        DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS ai_request_logs (
  id            VARCHAR(64) NOT NULL,
  provider_id   VARCHAR(64) NULL,
  provider_name VARCHAR(255) NULL,
  task          VARCHAR(255) NOT NULL,
  model         VARCHAR(255) NULL,
  ok            TINYINT(1) NOT NULL,
  latency_ms    INT NULL,
  error         LONGTEXT NULL,
  created_at    DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY idx_ai_request_logs_created (created_at),
  CONSTRAINT fk_ai_request_logs_provider
    FOREIGN KEY (provider_id) REFERENCES ai_providers(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS ai_task_routes (
  task        VARCHAR(64) NOT NULL,
  provider_id VARCHAR(64) NULL,
  PRIMARY KEY (task),
  CONSTRAINT fk_ai_task_routes_provider
    FOREIGN KEY (provider_id) REFERENCES ai_providers(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS provider_comments (
  id          VARCHAR(64) NOT NULL,
  provider_id VARCHAR(64) NOT NULL,
  kind        VARCHAR(32) NOT NULL DEFAULT 'system',
  title       VARCHAR(255) NOT NULL DEFAULT '',
  body        LONGTEXT NOT NULL DEFAULT (''),
  created_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY idx_provider_comments_pid (provider_id, created_at DESC),
  CONSTRAINT chk_provider_comments_kind
    CHECK (kind IN ('user','system','fallback','error','test')),
  CONSTRAINT fk_provider_comments_provider
    FOREIGN KEY (provider_id) REFERENCES ai_providers(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS provider_models_cache (
  provider_id  VARCHAR(64) NOT NULL,
  models_json  LONGTEXT NOT NULL DEFAULT ('[]'),
  fetched_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (provider_id),
  CONSTRAINT fk_provider_models_cache_provider
    FOREIGN KEY (provider_id) REFERENCES ai_providers(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------------
-- Clients, calendars, events
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS clients (
  id           VARCHAR(64) NOT NULL,
  name         VARCHAR(255) NOT NULL,
  description  LONGTEXT NOT NULL DEFAULT (''),
  industry     VARCHAR(255) NOT NULL DEFAULT '',
  timezone     VARCHAR(64) NOT NULL DEFAULT 'Asia/Kolkata',
  default_time VARCHAR(8) NOT NULL DEFAULT '10:00',
  created_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  scope        VARCHAR(32) NOT NULL DEFAULT 'GLOBAL',
  theme        VARCHAR(255) NOT NULL DEFAULT '',
  PRIMARY KEY (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS calendars (
  id           VARCHAR(64) NOT NULL,
  name         VARCHAR(255) NOT NULL,
  industry     VARCHAR(255) NOT NULL DEFAULT '',
  region       VARCHAR(128) NOT NULL DEFAULT '',
  theme        VARCHAR(255) NOT NULL DEFAULT '',
  default_time VARCHAR(8) NOT NULL DEFAULT '10:00',
  timezone     VARCHAR(64) NOT NULL DEFAULT 'Asia/Kolkata',
  created_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  client_id    VARCHAR(64) NULL,
  is_global    TINYINT(1) NOT NULL DEFAULT 0,
  scope        VARCHAR(32) NOT NULL DEFAULT 'GLOBAL',
  PRIMARY KEY (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS events (
  id                   VARCHAR(64) NOT NULL,
  calendar_id          VARCHAR(64) NOT NULL,
  name                 VARCHAR(255) NOT NULL,
  short_description    LONGTEXT NOT NULL DEFAULT (''),
  detailed_description LONGTEXT NOT NULL DEFAULT (''),
  category             VARCHAR(128) NOT NULL DEFAULT 'Other',
  industry             VARCHAR(255) NOT NULL DEFAULT '',
  region               VARCHAR(128) NOT NULL DEFAULT '',
  start_date           DATE NOT NULL,
  end_date             DATE NOT NULL,
  importance           VARCHAR(32) NOT NULL DEFAULT 'medium',
  event_kind           VARCHAR(32) NOT NULL DEFAULT 'ai_suggestion',
  source_url           VARCHAR(1024) NOT NULL DEFAULT '',
  verification_status  VARCHAR(32) NOT NULL DEFAULT 'unverified',
  campaign_topic       VARCHAR(512) NOT NULL DEFAULT '',
  content_format       VARCHAR(255) NOT NULL DEFAULT '',
  hashtags             LONGTEXT NOT NULL DEFAULT ('[]'),
  image_prompt         LONGTEXT NOT NULL DEFAULT (''),
  video_prompt         LONGTEXT NOT NULL DEFAULT (''),
  platforms            LONGTEXT NOT NULL DEFAULT ('[]'),
  time_override        VARCHAR(8) NULL,
  event_status         VARCHAR(32) NOT NULL DEFAULT 'planned',
  approval_status      VARCHAR(32) NOT NULL DEFAULT 'pending_review',
  publish_status       VARCHAR(32) NOT NULL DEFAULT 'not_scheduled',
  approved_at          DATETIME(3) NULL,
  created_at           DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at           DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  event_code           VARCHAR(191) NULL,
  scope                VARCHAR(32) NOT NULL DEFAULT 'GLOBAL',
  client_id            VARCHAR(64) NULL,
  -- Replaces SQLite substr(start_date, 1, 4) in uq_events_code_year.
  start_year           SMALLINT GENERATED ALWAYS AS (YEAR(start_date)) STORED,
  -- Replaces SQLite ifnull(client_id, '') in uq_events_calendar_date_name_client.
  client_key           VARCHAR(64) GENERATED ALWAYS AS (IFNULL(client_id, '')) STORED,
  PRIMARY KEY (id),
  KEY idx_events_calendar_date (calendar_id, start_date),
  KEY idx_events_date (start_date),
  KEY idx_events_client (client_id),
  UNIQUE KEY uq_events_code_year (event_code, start_year),
  UNIQUE KEY uq_events_calendar_date_name_client (calendar_id, start_date, name, client_key),
  CONSTRAINT chk_events_date_range CHECK (end_date >= start_date),
  CONSTRAINT chk_events_approval_status
    CHECK (approval_status IN ('pending_review','approved','rejected')),
  CONSTRAINT chk_events_publish_status
    CHECK (publish_status IN ('not_scheduled','scheduled','published','failed')),
  CONSTRAINT fk_events_calendar
    FOREIGN KEY (calendar_id) REFERENCES calendars(id) ON DELETE CASCADE,
  CONSTRAINT fk_events_client
    FOREIGN KEY (client_id) REFERENCES clients(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS event_sources (
  id         VARCHAR(64) NOT NULL,
  event_id   VARCHAR(64) NOT NULL,
  url        VARCHAR(1024) NOT NULL,
  note       LONGTEXT NOT NULL DEFAULT (''),
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  CONSTRAINT fk_event_sources_event
    FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS client_event_state (
  calendar_id     VARCHAR(64) NOT NULL,
  event_id        VARCHAR(64) NOT NULL,
  time_override   VARCHAR(8) NULL,
  approval_status VARCHAR(32) NULL,
  publish_status  VARCHAR(32) NULL,
  category        VARCHAR(128) NULL,
  note            LONGTEXT NOT NULL DEFAULT (''),
  hidden          TINYINT(1) NOT NULL DEFAULT 0,
  created_at      DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at      DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (calendar_id, event_id),
  KEY idx_client_event_state_event (event_id),
  CONSTRAINT fk_client_event_state_calendar
    FOREIGN KEY (calendar_id) REFERENCES calendars(id) ON DELETE CASCADE,
  CONSTRAINT fk_client_event_state_event
    FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS event_generation_runs (
  id            VARCHAR(64) NOT NULL,
  calendar_id   VARCHAR(64) NOT NULL,
  request       LONGTEXT NOT NULL,
  provider_name VARCHAR(255) NULL,
  model         VARCHAR(255) NULL,
  proposals     LONGTEXT NOT NULL DEFAULT ('[]'),
  rejected      LONGTEXT NOT NULL DEFAULT ('[]'),
  status        VARCHAR(32) NOT NULL DEFAULT 'preview',
  created_at    DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  committed_at  DATETIME(3) NULL,
  kind          VARCHAR(32) NOT NULL DEFAULT 'events',
  PRIMARY KEY (id),
  KEY idx_runs_calendar_kind_status (calendar_id, kind, status),
  CONSTRAINT fk_event_generation_runs_calendar
    FOREIGN KEY (calendar_id) REFERENCES calendars(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS activity_logs (
  id          VARCHAR(64) NOT NULL,
  action      VARCHAR(255) NOT NULL,
  entity_type VARCHAR(128) NOT NULL DEFAULT '',
  entity_id   VARCHAR(64) NULL,
  summary     LONGTEXT NOT NULL,
  level       VARCHAR(32) NOT NULL DEFAULT 'info',
  created_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY idx_activity_created (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS scheduler_jobs (
  id           VARCHAR(64) NOT NULL,
  name         VARCHAR(191) NOT NULL,
  last_run_at  DATETIME(3) NULL,
  last_status  VARCHAR(64) NULL,
  last_message LONGTEXT NULL,
  heartbeat_at DATETIME(3) NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_scheduler_jobs_name (name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------------
-- Content, campaigns, media, social accounts
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS brand_voices (
  id            VARCHAR(64) NOT NULL,
  name          VARCHAR(255) NOT NULL,
  industry      VARCHAR(255) NOT NULL DEFAULT '',
  audience      VARCHAR(255) NOT NULL DEFAULT '',
  tone          VARCHAR(255) NOT NULL DEFAULT '',
  language      VARCHAR(32) NOT NULL DEFAULT 'en',
  style         VARCHAR(255) NOT NULL DEFAULT '',
  use_phrases   LONGTEXT NOT NULL DEFAULT (''),
  avoid_phrases LONGTEXT NOT NULL DEFAULT (''),
  guidelines    LONGTEXT NOT NULL DEFAULT (''),
  examples      LONGTEXT NOT NULL DEFAULT (''),
  created_at    DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at    DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS campaigns (
  id          VARCHAR(64) NOT NULL,
  name        VARCHAR(255) NOT NULL,
  objective   LONGTEXT NOT NULL DEFAULT (''),
  audience    LONGTEXT NOT NULL DEFAULT (''),
  start_date  DATE NULL,
  end_date    DATE NULL,
  calendar_id VARCHAR(64) NULL,
  platforms   LONGTEXT NOT NULL DEFAULT ('[]'),
  status      VARCHAR(64) NOT NULL DEFAULT 'draft',
  notes       LONGTEXT NOT NULL DEFAULT (''),
  created_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  CONSTRAINT fk_campaigns_calendar
    FOREIGN KEY (calendar_id) REFERENCES calendars(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS social_accounts (
  id           VARCHAR(64) NOT NULL,
  platform     VARCHAR(64) NOT NULL,
  display_name VARCHAR(255) NOT NULL,
  handle       VARCHAR(255) NOT NULL DEFAULT '',
  status       VARCHAR(32) NOT NULL DEFAULT 'not_connected',
  note         LONGTEXT NOT NULL DEFAULT (''),
  created_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS media_assets (
  id         VARCHAR(64) NOT NULL,
  filename   VARCHAR(512) NOT NULL,
  mime       VARCHAR(128) NOT NULL DEFAULT '',
  bytes      BIGINT NOT NULL DEFAULT 0,
  tags       LONGTEXT NOT NULL DEFAULT (''),
  folder     VARCHAR(255) NOT NULL DEFAULT '',
  sha256     VARCHAR(64) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  path       VARCHAR(1024) NOT NULL DEFAULT '',
  PRIMARY KEY (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS posts (
  id                  VARCHAR(64) NOT NULL,
  campaign_id         VARCHAR(64) NULL,
  event_id            VARCHAR(64) NULL,
  account_id          VARCHAR(64) NULL,
  platform            VARCHAR(64) NOT NULL DEFAULT '',
  body                LONGTEXT NOT NULL DEFAULT (''),
  hashtags            LONGTEXT NOT NULL DEFAULT (''),
  status              VARCHAR(32) NOT NULL DEFAULT 'draft',
  scheduled_at        DATETIME(3) NULL,
  published_at        DATETIME(3) NULL,
  fail_reason         LONGTEXT NULL,
  idempotency_key     VARCHAR(255) NULL,
  created_at          DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at          DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  client_id           VARCHAR(64) NULL,
  topic               VARCHAR(255) NOT NULL DEFAULT '',
  pillar              VARCHAR(255) NOT NULL DEFAULT '',
  content_format      VARCHAR(255) NOT NULL DEFAULT '',
  media_asset_id      VARCHAR(64) NULL,
  external_post_id    VARCHAR(255) NULL,
  external_status     VARCHAR(64) NOT NULL DEFAULT '',
  external_checked_at DATETIME(3) NULL,
  privacy             VARCHAR(32) NOT NULL DEFAULT 'private',
  title               VARCHAR(512) NOT NULL DEFAULT '',
  description         LONGTEXT NOT NULL DEFAULT (''),
  tags                LONGTEXT NOT NULL DEFAULT ('[]'),
  media_required      TINYINT(1) NOT NULL DEFAULT 0,
  excerpt             LONGTEXT NOT NULL DEFAULT (''),
  slug                VARCHAR(255) NOT NULL DEFAULT '',
  categories          LONGTEXT NOT NULL DEFAULT ('[]'),
  seo_title           VARCHAR(512) NOT NULL DEFAULT '',
  seo_description     LONGTEXT NOT NULL DEFAULT (''),
  attachments         LONGTEXT NOT NULL DEFAULT ('[]'),
  PRIMARY KEY (id),
  UNIQUE KEY uq_posts_idempotency_key (idempotency_key),
  KEY idx_posts_status (status),
  KEY idx_posts_scheduled (scheduled_at),
  KEY idx_posts_client (client_id),
  KEY idx_posts_topic (topic),
  KEY idx_posts_external (external_post_id),
  KEY idx_posts_youtube_due (platform, status, scheduled_at),
  KEY idx_posts_wordpress_due (platform, status, scheduled_at),
  CONSTRAINT chk_posts_status
    CHECK (status IN ('draft','pending_approval','approved','rejected','scheduled','published','failed','cancelled')),
  CONSTRAINT fk_posts_campaign
    FOREIGN KEY (campaign_id) REFERENCES campaigns(id) ON DELETE SET NULL,
  CONSTRAINT fk_posts_event
    FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE SET NULL,
  CONSTRAINT fk_posts_account
    FOREIGN KEY (account_id) REFERENCES social_accounts(id) ON DELETE SET NULL,
  CONSTRAINT fk_posts_client
    FOREIGN KEY (client_id) REFERENCES clients(id) ON DELETE CASCADE,
  CONSTRAINT fk_posts_media_asset
    FOREIGN KEY (media_asset_id) REFERENCES media_assets(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS automation_rules (
  id           VARCHAR(64) NOT NULL,
  name         VARCHAR(255) NOT NULL,
  enabled      TINYINT(1) NOT NULL DEFAULT 0,
  schedule     VARCHAR(64) NOT NULL DEFAULT 'manual',
  action       LONGTEXT NOT NULL,
  last_run_at  DATETIME(3) NULL,
  last_status  VARCHAR(64) NULL,
  last_message LONGTEXT NULL,
  created_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------------
-- Publishing (YouTube, WordPress) and OAuth connections
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS publish_attempts (
  id            VARCHAR(64) NOT NULL,
  post_id       VARCHAR(64) NOT NULL,
  platform      VARCHAR(64) NOT NULL DEFAULT 'youtube',
  kind          VARCHAR(64) NOT NULL DEFAULT 'upload',
  attempt_no    INT NOT NULL DEFAULT 1,
  status        VARCHAR(32) NOT NULL DEFAULT 'started',
  error_kind    VARCHAR(32) NULL,
  error_message LONGTEXT NULL,
  http_status   INT NULL,
  external_id   VARCHAR(255) NULL,
  created_at    DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_publish_attempts_post_no (post_id, attempt_no),
  KEY idx_publish_attempts_post (post_id, created_at),
  CONSTRAINT chk_publish_attempts_status
    CHECK (status IN ('started','scheduled','uploaded','draft','published','failed')),
  CONSTRAINT chk_publish_attempts_error_kind
    CHECK (error_kind IS NULL OR error_kind IN ('auth','permission','quota','permanent','transient')),
  CONSTRAINT fk_publish_attempts_post
    FOREIGN KEY (post_id) REFERENCES posts(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS social_oauth_apps (
  id                     VARCHAR(64) NOT NULL,
  platform               VARCHAR(64) NOT NULL,
  client_id              VARCHAR(64) NULL,
  app_client_id          VARCHAR(512) NOT NULL DEFAULT '',
  app_client_secret_hint VARCHAR(255) NULL,
  has_client_secret      TINYINT(1) NOT NULL DEFAULT 0,
  redirect_uri           VARCHAR(1024) NOT NULL DEFAULT '',
  scopes                 LONGTEXT NOT NULL DEFAULT (''),
  enabled                TINYINT(1) NOT NULL DEFAULT 1,
  created_at             DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at             DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  -- Replaces SQLite ifnull(client_id, '') in uq_social_oauth_apps_platform_scope.
  client_key             VARCHAR(64) GENERATED ALWAYS AS (IFNULL(client_id, '')) STORED,
  PRIMARY KEY (id),
  UNIQUE KEY uq_social_oauth_apps_platform_scope (platform, client_key),
  KEY idx_social_oauth_apps_client (client_id),
  CONSTRAINT fk_social_oauth_apps_client
    FOREIGN KEY (client_id) REFERENCES clients(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS social_connections (
  id                VARCHAR(64) NOT NULL,
  client_id         VARCHAR(64) NOT NULL,
  platform          VARCHAR(64) NOT NULL,
  handle            VARCHAR(255) NOT NULL DEFAULT '',
  display_name      VARCHAR(255) NOT NULL DEFAULT '',
  external_id       VARCHAR(255) NULL,
  status            VARCHAR(32) NOT NULL DEFAULT 'not_connected',
  scopes            LONGTEXT NOT NULL DEFAULT (''),
  token_type        VARCHAR(32) NOT NULL DEFAULT 'Bearer',
  expires_at        DATETIME(3) NULL,
  connected_at      DATETIME(3) NULL,
  last_refreshed_at DATETIME(3) NULL,
  last_error        LONGTEXT NULL,
  created_at        DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at        DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  auth_kind         VARCHAR(16) NOT NULL DEFAULT 'oauth',
  site_url          VARCHAR(1024) NOT NULL DEFAULT '',
  PRIMARY KEY (id),
  UNIQUE KEY uq_social_connections_client_platform (client_id, platform),
  KEY idx_social_connections_client (client_id),
  KEY idx_social_connections_wordpress (platform, auth_kind, status),
  CONSTRAINT chk_social_connections_status
    CHECK (status IN ('not_connected','connected','expired','error')),
  CONSTRAINT fk_social_connections_client
    FOREIGN KEY (client_id) REFERENCES clients(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS wordpress_sites (
  connection_id VARCHAR(64) NOT NULL,
  site_id       VARCHAR(255) NOT NULL,
  url           VARCHAR(1024) NOT NULL DEFAULT '',
  name          VARCHAR(255) NOT NULL DEFAULT '',
  created_at    DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (connection_id, site_id),
  CONSTRAINT fk_wordpress_sites_connection
    FOREIGN KEY (connection_id) REFERENCES social_connections(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------------
-- Client social handles
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS client_social_handles (
  id           VARCHAR(64) NOT NULL,
  client_id    VARCHAR(64) NOT NULL,
  platform     VARCHAR(64) NOT NULL,
  handle       VARCHAR(255) NOT NULL DEFAULT '',
  display_name VARCHAR(255) NOT NULL DEFAULT '',
  note         LONGTEXT NOT NULL DEFAULT (''),
  created_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY idx_client_social_handles_client (client_id),
  UNIQUE KEY uq_client_social_handles_platform_handle (client_id, platform, handle),
  CONSTRAINT fk_client_social_handles_client
    FOREIGN KEY (client_id) REFERENCES clients(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------------
-- Local auth
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS users (
  id            VARCHAR(64) NOT NULL,
  username      VARCHAR(191) NOT NULL,
  display_name  VARCHAR(255) NOT NULL DEFAULT '',
  password_hash VARCHAR(255) NOT NULL,
  role          VARCHAR(32) NOT NULL DEFAULT 'owner',
  created_at    DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at    DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_users_username (username)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS auth_sessions (
  id           VARCHAR(64) NOT NULL,
  user_id      VARCHAR(64) NOT NULL,
  token_hash   VARCHAR(128) NOT NULL,
  created_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  expires_at   DATETIME(3) NOT NULL,
  last_seen_at DATETIME(3) NULL,
  revoked_at   DATETIME(3) NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_auth_sessions_token_hash (token_hash),
  KEY idx_auth_sessions_user (user_id),
  KEY idx_auth_sessions_expires (expires_at),
  CONSTRAINT fk_auth_sessions_user
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------------
-- Seed schema_migrations to match the applied SQLite migrations
-- ---------------------------------------------------------------------------

INSERT IGNORE INTO schema_migrations (version) VALUES
  ('001_init'),
  ('002_content'),
  ('003_provider_comments'),
  ('004_clients'),
  ('005_client_calendars'),
  ('006_global_calendar'),
  ('007_client_event_ownership'),
  ('008_topic_calendar'),
  ('009_client_social_handles'),
  ('010_social_oauth'),
  ('011_youtube_publishing'),
  ('012_post_media_required'),
  ('013_wordpress_publishing'),
  ('014_wordpress_connection_kinds'),
  ('015_auth'),
  ('016_post_attachments');
