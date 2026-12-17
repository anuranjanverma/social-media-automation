-- WordPress connection kinds: WordPress.com OAuth and self-hosted Basic Auth.
-- Both share the same platform slug and publisher.

-- auth_kind is oauth or basic; site_url is the self-hosted site root.
ALTER TABLE social_connections ADD COLUMN auth_kind TEXT NOT NULL DEFAULT 'oauth';
ALTER TABLE social_connections ADD COLUMN site_url TEXT NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_social_connections_wordpress
  ON social_connections(platform, auth_kind, status);
