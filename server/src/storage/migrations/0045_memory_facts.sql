-- Memory: facts instead of page summaries and diaries.
--
-- A page used to hold a summary (`truth`) and a timeline of everything that led to
-- it. The timeline grew into a diary, and a search returned whole pages. Now:
--
-- 1. memory_fact: one thing that is true now, in one sentence. The unit that is
--    written, found and shown.
-- 2. memory_fact_past: what a fact said before it changed, and from when to when.
-- 3. memory_page only groups facts and says what they are `about`. A page with
--    pages of its own is a folder and holds no facts.
--
-- Every line of a summary becomes a fact, headings aside. The old timeline is kept, unread, as
-- memory_timeline_v1. References are logical, no foreign keys. The keyword index
-- is filled by MemoryEngine, which finds it empty.

CREATE TABLE memory_fact (
  id         INTEGER PRIMARY KEY AUTOINCREMENT, -- shown to agents, so never used twice
  page_slug  TEXT NOT NULL,
  text       TEXT NOT NULL,
  reason     TEXT,             -- why it is so, or why it changed
  source     TEXT,             -- the conversation it came from, "chat:123"
  since      INTEGER,          -- the day it became true. NULL = unknown
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE memory_fact_past (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  fact_id  INTEGER NOT NULL,
  text     TEXT NOT NULL,
  reason   TEXT,
  source   TEXT,
  since    INTEGER,
  until    INTEGER             -- the day it stopped being true. NULL = unknown
);

WITH RECURSIVE line(page_id, n, text, rest) AS (
  SELECT id, 0, '', replace(truth, char(13), '') || char(10) FROM memory_page
  UNION ALL
  SELECT page_id, n + 1,
         trim(substr(rest, 1, instr(rest, char(10)) - 1)),
         substr(rest, instr(rest, char(10)) + 1)
    FROM line
   WHERE rest <> ''
)
INSERT INTO memory_fact (page_slug, text, created_at, updated_at)
SELECT p.slug,
       CASE WHEN line.text LIKE '- %' OR line.text LIKE '* %' THEN trim(substr(line.text, 3)) ELSE line.text END,
       p.updated_at, p.updated_at
  FROM line
  JOIN memory_page p ON p.id = line.page_id
 WHERE line.text NOT IN ('', '-', '*') AND ltrim(line.text, '#') NOT LIKE ' %'
 ORDER BY p.id, line.n;

CREATE TABLE memory_page_v3 (
  id          INTEGER PRIMARY KEY,
  slug        TEXT NOT NULL UNIQUE,
  about       TEXT NOT NULL DEFAULT '',
  updated_at  INTEGER NOT NULL,
  parent_slug TEXT
);
INSERT INTO memory_page_v3 (id, slug, updated_at, parent_slug)
SELECT id, slug, updated_at, parent_slug FROM memory_page;
DROP TABLE memory_page;
ALTER TABLE memory_page_v3 RENAME TO memory_page;
CREATE INDEX idx_memory_page_parent ON memory_page(parent_slug);

-- A folder's own facts move to a page inside it.
INSERT OR IGNORE INTO memory_page (slug, updated_at, parent_slug)
SELECT p.slug || '-general', p.updated_at, p.slug
  FROM memory_page p
 WHERE EXISTS (SELECT 1 FROM memory_page child WHERE child.parent_slug = p.slug)
   AND EXISTS (SELECT 1 FROM memory_fact f WHERE f.page_slug = p.slug);
UPDATE memory_fact
   SET page_slug = page_slug || '-general'
 WHERE page_slug IN (SELECT parent_slug FROM memory_page WHERE parent_slug IS NOT NULL);

-- Nothing is left of a page that said nothing.
DELETE FROM memory_page
 WHERE NOT EXISTS (SELECT 1 FROM memory_fact f WHERE f.page_slug = memory_page.slug)
   AND NOT EXISTS (SELECT 1 FROM memory_page child WHERE child.parent_slug = memory_page.slug);
DELETE FROM memory_alias WHERE page_slug NOT IN (SELECT slug FROM memory_page);

CREATE INDEX idx_memory_fact_page ON memory_fact(page_slug);
CREATE INDEX idx_memory_fact_source ON memory_fact(source);
CREATE INDEX idx_memory_fact_past_fact ON memory_fact_past(fact_id);

DROP INDEX IF EXISTS idx_memory_timeline_page;
DROP INDEX IF EXISTS idx_memory_timeline_source;
ALTER TABLE memory_timeline RENAME TO memory_timeline_v1;

DROP TABLE memory_page_fts;
DROP TABLE memory_timeline_fts;
CREATE VIRTUAL TABLE memory_fact_fts USING fts5(name, text, tokenize = 'unicode61');
CREATE VIRTUAL TABLE memory_fact_past_fts USING fts5(text, tokenize = 'unicode61');
