CREATE INDEX IF NOT EXISTS comps_updated_id ON comps (updated_at, id);
CREATE INDEX IF NOT EXISTS comps_season_updated_id ON comps (season_id, updated_at, id);
CREATE INDEX IF NOT EXISTS board_posts_author_created ON board_posts (author_id, created_at DESC);
CREATE INDEX IF NOT EXISTS board_comments_author_created ON board_comments (author_id, created_at DESC);
