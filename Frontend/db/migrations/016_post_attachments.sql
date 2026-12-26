-- Blog gallery: extra images attached to a WordPress post, separate from the
-- single featured image (posts.media_asset_id). Stored as a JSON array of
-- {"id": media_asset_id, "url": "remote url once uploaded"} objects so an update
-- reuses the media already uploaded to WordPress instead of duplicating it.

ALTER TABLE posts ADD COLUMN attachments TEXT NOT NULL DEFAULT '[]';
