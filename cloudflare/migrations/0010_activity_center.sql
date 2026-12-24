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
  UNIQUE (activity_id, code_hash)
);
CREATE INDEX IF NOT EXISTS activity_codes_free ON activity_reward_codes (activity_id, id) WHERE winner_id IS NULL;
