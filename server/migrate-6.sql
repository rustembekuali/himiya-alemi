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
-- Snapshot only the pre-upgrade population, even if a migration is accidentally run twice.
INSERT OR IGNORE INTO word_mastery(player, topic)
SELECT u.id, json_extract(t.value,'$[0]') FROM users u,
  json_each(CASE WHEN json_valid(u.save) THEN u.save ELSE '{}' END,'$.st') t
WHERE NOT EXISTS (SELECT 1 FROM word_legacy WHERE player='migration-v6')
  AND t.type='array' AND json_extract(t.value,'$[0]') GLOB '[1-9].[1-5]'
  AND json_extract(t.value,'$[1]')=2;
-- Older guests only have a local save. Import that once for existing competitors.
INSERT OR IGNORE INTO word_legacy(player)
SELECT DISTINCT player FROM word_letters WHERE player LIKE 'guest:%'
  AND NOT EXISTS (SELECT 1 FROM word_legacy WHERE player='migration-v6');
INSERT OR IGNORE INTO word_legacy(player,imported) VALUES('migration-v6',1);
