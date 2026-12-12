CREATE TABLE IF NOT EXISTS finds (
  user_id TEXT NOT NULL, item TEXT NOT NULL, t INTEGER NOT NULL,
  prize TEXT, prize_t INTEGER, seen INTEGER DEFAULT 0,
  PRIMARY KEY (user_id, item)
);
CREATE INDEX IF NOT EXISTS finds_t ON finds (t DESC);
CREATE INDEX IF NOT EXISTS finds_item ON finds (item, t);
