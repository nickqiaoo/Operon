-- Memory: a flat list of facts, linked to what they are about.
--
-- A fact used to sit on one page, and pages in folders. A fact about the voice of
-- one product had to be put under one of the two. Now:
--
-- 1. memory_entity: a thing or topic facts are about, a product, a machine, "release".
--    A fact is linked to all it is about, in memory_fact_entity.
-- 2. memory_entity_synonym: other names an entity is found by.
-- 3. memory_fact.kind: 'preference' is how the user wants things done, and is told to
--    every conversation in its project, or everywhere. 'fact' is all the rest.
--
-- The page "acme-voice" in the folder "acme" becomes the entities "acme" and "voice".
-- What a page was `about` is not kept. References are logical, no foreign keys. The
-- keyword index is filled by MemoryEngine, which finds it empty.

ALTER TABLE memory_fact ADD COLUMN kind TEXT NOT NULL DEFAULT 'fact';
ALTER TABLE memory_fact ADD COLUMN project TEXT; -- root path of the project a preference is for. NULL = everywhere

CREATE TABLE memory_entity (
  id   INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE
);
CREATE TABLE memory_entity_synonym (
  name      TEXT NOT NULL PRIMARY KEY,
  entity_id INTEGER NOT NULL
);
CREATE TABLE memory_fact_entity (
  id        INTEGER PRIMARY KEY, -- the order they were named in
  fact_id   INTEGER NOT NULL,
  entity_id INTEGER NOT NULL,
  UNIQUE (fact_id, entity_id)
);
CREATE INDEX idx_memory_fact_entity_entity ON memory_fact_entity(entity_id);
CREATE INDEX idx_memory_entity_synonym_entity ON memory_entity_synonym(entity_id);

-- The names a page stands for: its folder first, then its own without the folder's.
-- "acme-general" held what is about all of acme, so it adds none.
CREATE TEMP TABLE page_part AS
SELECT slug AS page, 1 AS n, coalesce(parent_slug, slug) AS name FROM memory_page
UNION ALL
SELECT slug, 2,
       CASE WHEN substr(slug, 1, length(parent_slug) + 1) = parent_slug || '-'
            THEN substr(slug, length(parent_slug) + 2) ELSE slug END
  FROM memory_page
 WHERE parent_slug IS NOT NULL AND slug <> parent_slug || '-general';

INSERT INTO memory_entity (name)
SELECT DISTINCT part.name FROM page_part part JOIN memory_fact f ON f.page_slug = part.page ORDER BY part.name;

INSERT INTO memory_fact_entity (fact_id, entity_id)
SELECT f.id, e.id
  FROM memory_fact f
  JOIN page_part part ON part.page = f.page_slug
  JOIN memory_entity e ON e.name = part.name
 ORDER BY f.id, part.n;

-- Another name of a page is one of its own part: "acme-speech" of "acme-voice" is "speech".
INSERT OR IGNORE INTO memory_entity_synonym (name, entity_id)
SELECT CASE WHEN p.parent_slug IS NOT NULL AND substr(a.alias_key, 1, length(p.parent_slug) + 1) = p.parent_slug || '-'
            THEN substr(a.alias_key, length(p.parent_slug) + 2) ELSE a.alias_key END,
       e.id
  FROM memory_alias a
  JOIN memory_page p ON p.slug = a.page_slug
  JOIN page_part part ON part.page = p.slug
  JOIN memory_entity e ON e.name = part.name
 WHERE part.n = (SELECT max(n) FROM page_part own WHERE own.page = p.slug)
 ORDER BY a.created_at;
DELETE FROM memory_entity_synonym WHERE name IN (SELECT name FROM memory_entity);

DROP TABLE page_part;
DROP INDEX idx_memory_fact_page;
ALTER TABLE memory_fact DROP COLUMN page_slug;
DROP TABLE memory_page;
DROP TABLE memory_alias;

CREATE INDEX idx_memory_fact_kind ON memory_fact(kind);

DELETE FROM memory_fact_fts;
DELETE FROM memory_fact_past_fts;
