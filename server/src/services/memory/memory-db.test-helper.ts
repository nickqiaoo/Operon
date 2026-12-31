import { readFileSync } from 'node:fs'
import Database from 'better-sqlite3'

const SCHEMA = [
  '0001_schema.sql',
  '0023_memory_timeline_provenance.sql',
  '0044_memory_search_and_history.sql',
  '0045_memory_facts.sql',
]
  .map((file) => readFileSync(new URL(`../../storage/migrations/${file}`, import.meta.url), 'utf-8'))
  .join('\n')

/** An empty database with the memory tables. */
export function memoryDb(): Database.Database {
  const db = new Database(':memory:')
  db.exec(SCHEMA)
  return db
}

/** Epoch ms of a day, as memory stores it. */
export const day = (text: string): number => Date.parse(`${text}T00:00:00Z`)
