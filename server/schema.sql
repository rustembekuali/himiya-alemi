CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  fn TEXT NOT NULL, ln TEXT, cls TEXT DEFAULT '11',
  avatar TEXT, save TEXT,
  built INTEGER DEFAULT 0, stars INTEGER DEFAULT 0, acc INTEGER DEFAULT 0, score INTEGER DEFAULT 0,
  created INTEGER, seen INTEGER,
  role TEXT DEFAULT '', cgroups TEXT, logins INTEGER DEFAULT 0
);
CREATE INDEX IF NOT EXISTS users_score ON users (score DESC);
CREATE INDEX IF NOT EXISTS users_cls ON users (cls, score DESC);
CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, expires INTEGER NOT NULL, juz TEXT);
CREATE TABLE IF NOT EXISTS ratelimit (k TEXT PRIMARY KEY, n INTEGER, t INTEGER);
CREATE INDEX IF NOT EXISTS users_seen ON users (seen);
CREATE TABLE IF NOT EXISTS finds (
  user_id TEXT NOT NULL, item TEXT NOT NULL, t INTEGER NOT NULL,
  prize TEXT, prize_t INTEGER, seen INTEGER DEFAULT 0,
  PRIMARY KEY (user_id, item)
);
CREATE INDEX IF NOT EXISTS finds_t ON finds (t DESC);
CREATE INDEX IF NOT EXISTS finds_item ON finds (item, t);

-- Keep existing saves and historic gifts. A second run preserves all results.
UPDATE users SET cls = '11' WHERE cls IS NULL OR cls <> '11';
CREATE TABLE IF NOT EXISTS student_curators (
  user_id TEXT PRIMARY KEY,
  profile_name TEXT NOT NULL DEFAULT '',
  manual_name TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS word_letters (
  player TEXT NOT NULL,
  object_id TEXT NOT NULL,
  PRIMARY KEY (player, object_id)
);
CREATE TABLE IF NOT EXISTS word_finishes (
  place INTEGER PRIMARY KEY,
  player TEXT NOT NULL UNIQUE,
  finished INTEGER NOT NULL,
  code TEXT NOT NULL UNIQUE,
  guest_name TEXT, guest_curator TEXT
);
-- Independent, permanent lesson credit. No changes to letters, places, codes or game saves.
CREATE TABLE IF NOT EXISTS word_mastery (
  player TEXT NOT NULL,
  topic TEXT NOT NULL,
  PRIMARY KEY(player,topic)
);
CREATE TABLE IF NOT EXISTS word_legacy (
  player TEXT PRIMARY KEY,
  imported INTEGER NOT NULL DEFAULT 0
);
