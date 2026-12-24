CREATE TABLE IF NOT EXISTS releases (
  product TEXT NOT NULL CHECK (product IN ('stronghold', 'telemetry')),
  platform TEXT NOT NULL CHECK (platform IN ('win', 'android')),
  channel TEXT NOT NULL CHECK (channel IN ('stable', 'beta')),
  manifest_json TEXT NOT NULL CHECK (json_valid(manifest_json)),
  updated_at TEXT NOT NULL,
  PRIMARY KEY (product, platform, channel)
);

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY NOT NULL,
  email TEXT NOT NULL UNIQUE,
  nickname TEXT NOT NULL,
  nickname_key TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'banned')),
  last_comment_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS email_codes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL,
  purpose TEXT NOT NULL CHECK (purpose IN ('register', 'reset')),
  code_hash TEXT NOT NULL,
  ip_hash TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  used INTEGER NOT NULL DEFAULT 0 CHECK (used IN (0, 1)),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS email_codes_email_time ON email_codes (email, created_at DESC);
CREATE INDEX IF NOT EXISTS email_codes_ip_time ON email_codes (ip_hash, created_at DESC);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  renewed_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS sessions_user ON sessions (user_id);

CREATE TABLE IF NOT EXISTS comps (
  id TEXT PRIMARY KEY NOT NULL,
  author_id TEXT REFERENCES users (id) ON DELETE SET NULL,
  author_nickname TEXT NOT NULL DEFAULT 'PRTS 官方预设',
  source_kind TEXT NOT NULL DEFAULT 'plaza' CHECK (source_kind IN ('builtin', 'plaza')),
  season_id TEXT NOT NULL,
  title TEXT NOT NULL,
  difficulty TEXT NOT NULL CHECK (difficulty IN ('新手轮椅', '进阶公式', '高难上限')),
  strategist TEXT NOT NULL DEFAULT '',
  comp_json TEXT NOT NULL CHECK (json_valid(comp_json)),
  custom_image_key TEXT,
  like_count INTEGER NOT NULL DEFAULT 0 CHECK (like_count >= 0),
  comment_count INTEGER NOT NULL DEFAULT 0 CHECK (comment_count >= 0),
  favorite_count INTEGER NOT NULL DEFAULT 0 CHECK (favorite_count >= 0),
  warning_flag INTEGER NOT NULL DEFAULT 0 CHECK (warning_flag IN (0, 1)),
  report_count INTEGER NOT NULL DEFAULT 0 CHECK (report_count >= 0),
  status TEXT NOT NULL DEFAULT 'visible' CHECK (status IN ('visible', 'hidden', 'deleted')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS comps_status_updated ON comps (status, updated_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS comps_updated_id ON comps (updated_at, id);
CREATE INDEX IF NOT EXISTS comps_season_updated_id ON comps (season_id, updated_at, id);
CREATE INDEX IF NOT EXISTS comps_status_likes ON comps (status, like_count DESC, updated_at DESC);
CREATE INDEX IF NOT EXISTS comps_status_comments ON comps (status, comment_count DESC, updated_at DESC);
CREATE INDEX IF NOT EXISTS comps_author_updated ON comps (author_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS comps_image_key ON comps (custom_image_key);

CREATE TABLE IF NOT EXISTS comp_votes (
  comp_id TEXT NOT NULL REFERENCES comps (id) ON DELETE CASCADE,
  voter_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('upvote', 'favorite', 'report')),
  created_at TEXT NOT NULL,
  PRIMARY KEY (comp_id, voter_id, kind)
);

CREATE INDEX IF NOT EXISTS comp_votes_comp_kind ON comp_votes (comp_id, kind);
CREATE INDEX IF NOT EXISTS comp_votes_voter ON comp_votes (voter_id, kind);

CREATE TABLE IF NOT EXISTS comp_comments (
  id TEXT PRIMARY KEY NOT NULL,
  comp_id TEXT NOT NULL REFERENCES comps (id) ON DELETE CASCADE,
  author_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  author_nickname TEXT NOT NULL,
  parent_id TEXT REFERENCES comp_comments (id) ON DELETE CASCADE,
  reply_to_nickname TEXT,
  content TEXT NOT NULL,
  like_count INTEGER NOT NULL DEFAULT 0 CHECK (like_count >= 0),
  report_count INTEGER NOT NULL DEFAULT 0 CHECK (report_count >= 0),
  status TEXT NOT NULL DEFAULT 'visible' CHECK (status IN ('visible', 'hidden', 'deleted')),
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS comp_comments_sort ON comp_comments (comp_id, like_count DESC, created_at DESC);
CREATE INDEX IF NOT EXISTS comp_comments_parent ON comp_comments (parent_id);

CREATE TABLE IF NOT EXISTS comment_votes (
  comment_id TEXT NOT NULL REFERENCES comp_comments (id) ON DELETE CASCADE,
  voter_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('upvote', 'report')),
  created_at TEXT NOT NULL,
  PRIMARY KEY (comment_id, voter_id, kind)
);

CREATE INDEX IF NOT EXISTS comment_votes_voter ON comment_votes (voter_id, kind);

CREATE TABLE IF NOT EXISTS media_objects (
  key TEXT PRIMARY KEY NOT NULL,
  uploader_id TEXT NOT NULL,
  size_bytes INTEGER NOT NULL CHECK (size_bytes > 0),
  content_type TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS rate_limits (
  actor_id TEXT NOT NULL,
  bucket TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 0 CHECK (count >= 0),
  PRIMARY KEY (actor_id, bucket)
);

CREATE TABLE IF NOT EXISTS share_codes (
  code TEXT PRIMARY KEY NOT NULL,
  sha256 TEXT NOT NULL UNIQUE,
  season_id TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL DEFAULT '',
  payload_json TEXT NOT NULL CHECK (json_valid(payload_json)),
  created_at TEXT NOT NULL,
  last_accessed_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS share_codes_created ON share_codes (created_at DESC);

CREATE TABLE IF NOT EXISTS tickets (
  id TEXT PRIMARY KEY NOT NULL,
  author_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  author_nickname TEXT NOT NULL,
  author_email TEXT NOT NULL,
  category TEXT NOT NULL CHECK (category IN ('bug', 'suggestion', 'data', 'other')),
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  client_meta_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(client_meta_json)),
  attachments_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(attachments_json)),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_progress', 'resolved', 'closed')),
  admin_reply TEXT NOT NULL DEFAULT '',
  replied_by TEXT,
  replied_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS tickets_author_created ON tickets (author_id, created_at DESC);
CREATE INDEX IF NOT EXISTS tickets_status_updated ON tickets (status, updated_at DESC);

-- PRTS Stronghold 05 公开共创留言板（畅所欲言 / 优化建议附议 / Bug 进度看板）
CREATE TABLE IF NOT EXISTS board_posts (
  id TEXT PRIMARY KEY NOT NULL,
  author_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  author_nickname TEXT NOT NULL,
  category TEXT NOT NULL CHECK (category IN ('chat', 'suggest', 'bug')),
  title TEXT NOT NULL,
  content TEXT NOT NULL DEFAULT '',
  attachments_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(attachments_json)),
  client_meta_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(client_meta_json)),
  pinned INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0, 1)),
  status TEXT NOT NULL DEFAULT '' CHECK (status IN ('', 'open', 'wip', 'done', 'closed')),
  admin_reply TEXT NOT NULL DEFAULT '',
  replied_by TEXT,
  replied_at TEXT,
  vote_count INTEGER NOT NULL DEFAULT 0,
  comment_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS board_posts_pin_votes ON board_posts (pinned DESC, vote_count DESC, created_at DESC);
CREATE INDEX IF NOT EXISTS board_posts_pin_created ON board_posts (pinned DESC, created_at DESC);
CREATE INDEX IF NOT EXISTS board_posts_cat_created ON board_posts (category, pinned DESC, created_at DESC);
CREATE INDEX IF NOT EXISTS board_posts_author_created ON board_posts (author_id, created_at DESC);

CREATE TABLE IF NOT EXISTS board_votes (
  post_id TEXT NOT NULL REFERENCES board_posts (id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY (post_id, user_id)
);

CREATE TABLE IF NOT EXISTS board_comments (
  id TEXT PRIMARY KEY NOT NULL,
  post_id TEXT NOT NULL REFERENCES board_posts (id) ON DELETE CASCADE,
  author_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  author_nickname TEXT NOT NULL,
  is_admin INTEGER NOT NULL DEFAULT 0 CHECK (is_admin IN (0, 1)),
  content TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS board_comments_post_created ON board_comments (post_id, created_at ASC);
CREATE INDEX IF NOT EXISTS board_comments_author_created ON board_comments (author_id, created_at DESC);

CREATE TABLE IF NOT EXISTS meta_match_dedupe (
  dedupe_key TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  day_utc TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_meta_dedupe_day ON meta_match_dedupe(day_utc);

CREATE TABLE IF NOT EXISTS meta_daily_rollup (
  day_utc TEXT NOT NULL,
  catalog_version TEXT NOT NULL,
  play_type TEXT NOT NULL,
  difficulty_bucket TEXT NOT NULL,
  dim_type TEXT NOT NULL,
  dim_key TEXT NOT NULL,
  sample_count INTEGER NOT NULL DEFAULT 0,
  clear_count INTEGER NOT NULL DEFAULT 0,
  r14_clear_count INTEGER NOT NULL DEFAULT 0,
  r15_clear_count INTEGER NOT NULL DEFAULT 0,
  boss_damage_sum REAL NOT NULL DEFAULT 0,
  max_round_sum INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (day_utc, catalog_version, play_type, difficulty_bucket, dim_type, dim_key)
);
CREATE INDEX IF NOT EXISTS idx_meta_rollup_query ON meta_daily_rollup(catalog_version, play_type, difficulty_bucket, day_utc, dim_type);

CREATE TABLE IF NOT EXISTS sponsors (
  id TEXT PRIMARY KEY NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('afdian', 'early', 'manual')),
  external_key TEXT NOT NULL,
  display_name TEXT NOT NULL,
  amount REAL NOT NULL CHECK (amount > 0),
  badge TEXT NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 0,
  hidden INTEGER NOT NULL DEFAULT 0 CHECK (hidden IN (0, 1)),
  first_sponsored_at TEXT,
  last_sponsored_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (source, external_key)
);

CREATE INDEX IF NOT EXISTS idx_sponsors_public
  ON sponsors (hidden, amount DESC, sort_order ASC, created_at ASC);

CREATE TABLE IF NOT EXISTS site_visits (
  id TEXT PRIMARY KEY NOT NULL CHECK (id = 'plaza'),
  base_offset INTEGER NOT NULL CHECK (base_offset >= 0),
  recorded_visits INTEGER NOT NULL CHECK (recorded_visits >= 0),
  day_utc TEXT NOT NULL DEFAULT '',
  day_writes INTEGER NOT NULL DEFAULT 0 CHECK (day_writes BETWEEN 0 AND 5000),
  updated_at TEXT NOT NULL
);

INSERT OR IGNORE INTO site_visits (id, base_offset, recorded_visits, updated_at)
VALUES ('plaza', 16345, 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));

CREATE TABLE IF NOT EXISTS activities (
  id TEXT PRIMARY KEY NOT NULL,
  title TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  rules_md TEXT NOT NULL DEFAULT '',
  prize_name TEXT NOT NULL,
  prize_count INTEGER NOT NULL CHECK (prize_count > 0 AND typeof(prize_count) = 'integer'),
  starts_at TEXT NOT NULL,
  ends_at TEXT NOT NULL CHECK (ends_at > starts_at),
  register_before TEXT,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'drawing', 'completed', 'cancelled')),
  draw_batch_id TEXT UNIQUE,
  drawn_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS activities_due ON activities (status, ends_at);

CREATE TABLE IF NOT EXISTS activity_entries (
  id INTEGER PRIMARY KEY,
  activity_id TEXT NOT NULL REFERENCES activities (id),
  user_id TEXT NOT NULL REFERENCES users (id),
  created_at TEXT NOT NULL,
  UNIQUE (activity_id, user_id)
);
CREATE INDEX IF NOT EXISTS activity_entries_user ON activity_entries (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS activity_winners (
  id INTEGER PRIMARY KEY,
  activity_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  draw_batch_id TEXT NOT NULL REFERENCES activities (draw_batch_id),
  reward_code_id INTEGER UNIQUE REFERENCES activity_reward_codes (id),
  reward_status TEXT NOT NULL DEFAULT 'pending_code' CHECK (reward_status IN ('pending_code', 'assigned', 'allocation_failed')),
  email_status TEXT NOT NULL DEFAULT 'pending' CHECK (email_status IN ('pending', 'sent', 'failed')),
  email_attempts INTEGER NOT NULL DEFAULT 0 CHECK (email_attempts >= 0),
  email_last_error TEXT,
  email_sent_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (activity_id, user_id),
  FOREIGN KEY (activity_id, user_id) REFERENCES activity_entries (activity_id, user_id),
  CHECK ((reward_status = 'assigned') = (reward_code_id IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS activity_winners_pending ON activity_winners (email_status, reward_status, activity_id);

CREATE TABLE IF NOT EXISTS activity_reward_codes (
  id INTEGER PRIMARY KEY,
  activity_id TEXT NOT NULL REFERENCES activities (id),
  code TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  winner_id INTEGER UNIQUE REFERENCES activity_winners (id),
  assigned_at TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (code_hash)
);
CREATE INDEX IF NOT EXISTS activity_codes_free ON activity_reward_codes (activity_id, id) WHERE winner_id IS NULL;

CREATE TABLE IF NOT EXISTS announcements (
  id TEXT PRIMARY KEY NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('general', 'update', 'activity', 'important')),
  title TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  body_md TEXT NOT NULL DEFAULT '',
  pinned INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0, 1)),
  non_dismissible INTEGER NOT NULL DEFAULT 0 CHECK (non_dismissible IN (0, 1)),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'archived')),
  published_at TEXT,
  expires_at TEXT,
  target_product TEXT NOT NULL DEFAULT 'all' CHECK (target_product IN ('all', 'stronghold', 'telemetry', 'plaza')),
  target_platform TEXT NOT NULL DEFAULT 'all' CHECK (target_platform IN ('all', 'win', 'android', 'web')),
  release_key TEXT UNIQUE,
  activity_id TEXT REFERENCES activities (id),
  action_url TEXT,
  action_label TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS announcements_public ON announcements (status, pinned DESC, published_at DESC);

CREATE TABLE IF NOT EXISTS announcement_user_states (
  user_id TEXT NOT NULL REFERENCES users (id),
  announcement_id TEXT NOT NULL REFERENCES announcements (id) ON DELETE CASCADE,
  read_at TEXT,
  deleted_at TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, announcement_id)
);
CREATE INDEX IF NOT EXISTS announcement_user_states_user ON announcement_user_states (user_id, deleted_at);
