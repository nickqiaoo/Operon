-- Memory: what a fact is about is a tag. Tags are for looking through memory by topic
-- and no longer count in a search, which goes by what facts say. On 146 real questions
-- it found as much without them, since a fact names its subject anyway.
--
-- 1. memory_entity is now memory_tag, and memory_fact_entity is memory_fact_tag.
-- 2. The other names go: they were there to be searched.
-- 3. The keyword index holds the text only. MemoryEngine fills it when it finds it empty.

DROP TABLE memory_entity_synonym;

ALTER TABLE memory_entity RENAME TO memory_tag;
ALTER TABLE memory_fact_entity RENAME TO memory_fact_tag;
ALTER TABLE memory_fact_tag RENAME COLUMN entity_id TO tag_id;
DROP INDEX idx_memory_fact_entity_entity;
CREATE INDEX idx_memory_fact_tag_tag ON memory_fact_tag(tag_id);

DROP TABLE memory_fact_fts;
CREATE VIRTUAL TABLE memory_fact_fts USING fts5(text, tokenize = 'unicode61');
