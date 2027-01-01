/** 0047 turns entities into tags, which are no longer searched. Every fact keeps what it was linked to. */
import { expect, it } from 'vitest'
import { readFileSync } from 'fs'
import { fileURLToPath } from 'url'
import Database from 'better-sqlite3'

const migration = (file: string) =>
  readFileSync(fileURLToPath(new URL(`./migrations/${file}`, import.meta.url)), 'utf-8')

it('keeps the links, and leaves the keyword index empty to be filled with the text alone', () => {
  const db = new Database(':memory:')
  for (const file of [
    '0001_schema.sql',
    '0023_memory_timeline_provenance.sql',
    '0044_memory_search_and_history.sql',
    '0045_memory_facts.sql',
    '0046_memory_entities.sql',
  ]) {
    db.exec(migration(file))
  }
  db.exec(`
    INSERT INTO memory_fact (id, text, created_at, updated_at) VALUES (1, 'Voice is off.', 5, 5), (2, 'Robots.', 5, 5);
    INSERT INTO memory_entity (id, name) VALUES (3, 'acme'), (4, 'voice');
    INSERT INTO memory_entity_synonym (name, entity_id) VALUES ('speech', 4);
    INSERT INTO memory_fact_entity (fact_id, entity_id) VALUES (1, 4), (1, 3), (2, 3);
    INSERT INTO memory_fact_fts (rowid, name, text) VALUES (1, 'voice speech acme', 'voice is off');`)

  db.exec(migration('0047_memory_tags.sql'))
  expect(
    db
      .prepare('SELECT l.fact_id, t.name FROM memory_fact_tag l JOIN memory_tag t ON t.id = l.tag_id ORDER BY l.id')
      .all(),
  ).toEqual([
    { fact_id: 1, name: 'voice' },
    { fact_id: 1, name: 'acme' },
    { fact_id: 2, name: 'acme' },
  ])
  expect(db.prepare('SELECT COUNT(*) AS n FROM memory_fact_fts').get()).toEqual({ n: 0 })
  expect(db.prepare("SELECT name FROM sqlite_master WHERE name LIKE '%memory%entity%'").all()).toEqual([])
})
