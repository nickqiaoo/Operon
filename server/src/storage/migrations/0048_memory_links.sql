-- Memory: one table. A fact that changed is a row of its own, which names the one that
-- took its place, so which statement follows which no longer depends on dates.
--
-- 1. memory_fact.replaced_by: the fact that took its place. NULL = this is what holds now.
--    Several facts may name the same one. Tags are on what holds now only.
-- 2. memory_fact.learned_at: when the conversation said it. Takes the place of `since`, which
--    was sometimes the day a thing became true and sometimes the day it was written down.
--    A date that matters belongs in the text.
-- 3. memory_fact_past goes. Its rows move here under new ids, never used before. The one
--    that took the place of each is the next one that began when it ended, or else the fact.
--
-- A day was stored as midnight UTC; learned_at is a moment, so it becomes midnight here.
-- It cannot be later than the writing. References are logical, no foreign keys. The keyword
-- index is filled by MemoryEngine, which finds it empty.

ALTER TABLE memory_fact ADD COLUMN replaced_by INTEGER;
ALTER TABLE memory_fact RENAME COLUMN created_at TO learned_at;

CREATE TEMP TABLE past_statement AS
SELECT p.id,
       p.id + (SELECT seq FROM sqlite_sequence WHERE name = 'memory_fact') AS new_id,
       p.fact_id, p.text, p.reason, p.source, p.since, p.until,
       f.kind, f.project, f.updated_at
  FROM memory_fact_past p JOIN memory_fact f ON f.id = p.fact_id;

INSERT INTO memory_fact (id, kind, project, text, reason, source, learned_at, updated_at, replaced_by)
SELECT p.new_id, p.kind, p.project, p.text, p.reason, p.source,
       min(coalesce(strftime('%s', coalesce(p.since, p.until) / 1000, 'unixepoch', 'utc') * 1000, p.updated_at), p.updated_at),
       p.updated_at,
       coalesce((SELECT next.new_id FROM past_statement next
                  WHERE next.fact_id = p.fact_id AND next.id > p.id AND next.since = p.until
                  ORDER BY next.id LIMIT 1), p.fact_id)
  FROM past_statement p
 ORDER BY p.id;

UPDATE memory_fact
   SET learned_at = min(strftime('%s', since / 1000, 'unixepoch', 'utc') * 1000, updated_at)
 WHERE since IS NOT NULL;

DROP TABLE past_statement;
ALTER TABLE memory_fact DROP COLUMN since;
ALTER TABLE memory_fact DROP COLUMN updated_at;
DROP TABLE memory_fact_past_fts;
DROP TABLE memory_fact_past;

CREATE INDEX idx_memory_fact_replaced_by ON memory_fact(replaced_by);

DELETE FROM memory_fact_fts;
