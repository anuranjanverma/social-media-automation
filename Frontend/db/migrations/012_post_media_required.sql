-- A post can require an image/video attachment before it may be scheduled.
ALTER TABLE posts ADD COLUMN media_required INTEGER NOT NULL DEFAULT 0;
