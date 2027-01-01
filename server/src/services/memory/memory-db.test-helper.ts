import { readFileSync } from 'node:fs'
import Database from 'better-sqlite3'

const SCHEMA = [
  '0001_schema.sql',
  '0023_memory_timeline_provenance.sql',
  '0044_memory_search_and_history.sql',
  '0045_memory_facts.sql',
  '0046_memory_entities.sql',
  '0047_memory_tags.sql',
  '0048_memory_links.sql',
]
  .map((file) => readFileSync(new URL(`../../storage/migrations/${file}`, import.meta.url), 'utf-8'))
  .join('\n')

/** An empty database with the memory tables. */
export function memoryDb(): Database.Database {
  const db = new Database(':memory:')
  db.exec(SCHEMA)
  return db
}

/** The start of a day where the tests run, in epoch ms. */
export const day = (text: string): number => new Date(`${text}T00:00:00`).getTime()

/** Put a project in the list. */
export function addProject(db: Database.Database, name: string, path = `/code/${name}`): string {
  db.prepare('INSERT INTO projects (name, root_path, created_at, updated_at) VALUES (?, ?, 1, 1)').run(name, path)
  return path
}
