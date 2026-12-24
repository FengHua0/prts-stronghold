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
