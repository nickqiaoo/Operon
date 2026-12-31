-- Memory: one kind of page, keyword search for every language, and history.
--
-- 1. Pages no longer have a type. `entities` and `cases` split one subject over
--    two pages and nobody filtered by them, so a page is now known by its slug
--    alone; `user` is the page about the user. When two types used one slug, the
--    entity keeps it and the other becomes a topic of it, "<slug>-<type>".
-- 2. memory_page.parent_slug: the page this page is a topic of. NULL = a page of
--    its own. Logical reference, no foreign key.
-- 3. memory_timeline.superseded_by: the newer entry that replaced this one.
--    NULL = still current. Logical reference, no foreign key.
-- 4. Both FTS tables used the trigram tokenizer, which cannot find a term of
--    fewer than three characters, so no two-character Chinese word ever matched.
--    They now hold text already split into words by the app
--    (services/memory/search/fts-tokenizer.ts), so triggers can no longer fill
--    them: MemoryEngine writes them beside the rows and fills them once when it
--    finds them empty.

DROP TRIGGER IF EXISTS memory_page_ai;
DROP TRIGGER IF EXISTS memory_page_ad;
DROP TRIGGER IF EXISTS memory_page_au;
DROP TRIGGER IF EXISTS memory_timeline_ai;
DROP TRIGGER IF EXISTS memory_timeline_ad;
DROP TABLE IF EXISTS memory_page_fts;
DROP TABLE IF EXISTS memory_timeline_fts;

-- The slug every page has from now on. `kept_by` is the slug it had to give up.
CREATE TABLE memory_page_rename AS
WITH ranked AS (
  SELECT rowid AS page_id, type, slug,
         ROW_NUMBER() OVER (
           PARTITION BY slug
           ORDER BY CASE type WHEN 'user' THEN 0 WHEN 'entities' THEN 1 WHEN 'cases' THEN 2 ELSE 3 END
         ) AS place
    FROM memory_page
)
SELECT type, slug AS old_slug,
       CASE
         WHEN place = 1 AND (slug <> 'user' OR type = 'user') THEN slug
         WHEN EXISTS (SELECT 1 FROM memory_page p WHERE p.slug = ranked.slug || '-' || ranked.type)
           THEN slug || '-' || type || '-' || page_id
         ELSE slug || '-' || type
       END AS slug,
       CASE WHEN place > 1 AND slug <> 'user' THEN slug END AS kept_by
  FROM ranked;

CREATE TABLE memory_page_v2 (
  id          INTEGER PRIMARY KEY,
  slug        TEXT NOT NULL UNIQUE,
  truth       TEXT NOT NULL,
  revision    INTEGER NOT NULL DEFAULT 1,
  updated_at  INTEGER NOT NULL,
  parent_slug TEXT
);
INSERT INTO memory_page_v2 (slug, truth, revision, updated_at, parent_slug)
SELECT r.slug, p.truth, p.revision, p.updated_at, r.kept_by
  FROM memory_page p
  JOIN memory_page_rename r ON r.type = p.type AND r.old_slug = p.slug;
DROP TABLE memory_page;
ALTER TABLE memory_page_v2 RENAME TO memory_page;
CREATE INDEX idx_memory_page_parent ON memory_page(parent_slug);

DROP INDEX IF EXISTS idx_memory_timeline_page;
UPDATE memory_timeline
   SET page_slug = r.slug
  FROM memory_page_rename r
 WHERE r.type = memory_timeline.page_type AND r.old_slug = memory_timeline.page_slug AND r.slug <> r.old_slug;
ALTER TABLE memory_timeline DROP COLUMN page_type;
ALTER TABLE memory_timeline ADD COLUMN superseded_by INTEGER;
CREATE INDEX idx_memory_timeline_page ON memory_timeline(page_slug, occurred_at DESC);
CREATE INDEX idx_memory_timeline_source ON memory_timeline(source);

CREATE TABLE memory_alias_v2 (
  alias_key  TEXT PRIMARY KEY,
  page_slug  TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
INSERT OR IGNORE INTO memory_alias_v2 (alias_key, page_slug, created_at)
SELECT a.alias_key, r.slug, a.created_at
  FROM memory_alias a
  JOIN memory_page_rename r ON r.type = a.type AND r.old_slug = a.page_slug
 ORDER BY a.created_at;
DROP TABLE memory_alias;
ALTER TABLE memory_alias_v2 RENAME TO memory_alias;
CREATE INDEX idx_memory_alias_page ON memory_alias(page_slug);

DROP TABLE memory_page_rename;

CREATE VIRTUAL TABLE memory_page_fts USING fts5(name, truth, tokenize = 'unicode61');
CREATE VIRTUAL TABLE memory_timeline_fts USING fts5(entry, tokenize = 'unicode61');
