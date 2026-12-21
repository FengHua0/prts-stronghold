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
