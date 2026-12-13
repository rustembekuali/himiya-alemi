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
