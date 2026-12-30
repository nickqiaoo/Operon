import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { SqliteStorage } from '../storage/sqlite.js'
import { DEFAULT_PROFILE_FILES, LEGACY_MEMORY_TEMPLATE } from './assistant/defaults.js'
import { readBotProfile } from './coordinator/memory.js'
import { migrateAssistantMemory } from './migrate-assistant.js'

let home: string
let source: string
let storage: SqliteStorage
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'operon-import-'))
  source = join(home, 'assistant')
  vi.stubEnv('OPERON_HOME', home)
  vi.stubEnv('OPERON_ASSISTANT_DIR', '')
  storage = new SqliteStorage(join(home, 'app.db'))
})
afterEach(() => {
  storage.close()
  vi.unstubAllEnvs()
  rmSync(home, { recursive: true, force: true })
})

it('leaves new installs and unused template profiles alone', () => {
  migrateAssistantMemory(storage)
  mkdirSync(source)
  // The old assistant wrote the template memory.md had before it became an index.
  for (const [file, text] of Object.entries({ ...DEFAULT_PROFILE_FILES, memory: LEGACY_MEMORY_TEMPLATE }))
    writeFileSync(join(source, file + '.md'), text)
  migrateAssistantMemory(storage)
  expect(storage.listAgents()).toEqual([])
  expect(existsSync(join(home, 'bots'))).toBe(false)
})

it('imports only private memory into a distinct Bot with an empty chat and never repeats', async () => {
  const other = storage.createAgent({ name: 'Alex', provider: 'fake', model: 'old' })
  storage.set('assistant:config', { main: { providerId: 'codex', modelId: 'example', effort: 'high' } })
  mkdirSync(join(source, 'days'), { recursive: true })
  writeFileSync(join(source, 'identity.md'), '---\nname: Alex\nuser_name: Sam\n---\nPrivate identity')
  writeFileSync(join(source, 'memory.md'), 'Long-term notes')
  writeFileSync(join(source, 'days', '2025-01-01.md'), 'Day notes')
  writeFileSync(join(source, 'days', 'other.md'), 'Excluded')
  writeFileSync(join(source, 'heartbeat.md'), 'Never run this')
  writeFileSync(join(source, 'soul.md'), 'Not memory')
  symlinkSync(join(source, 'soul.md'), join(source, 'days', '2025-01-02.md'))
  migrateAssistantMemory(storage)
  expect(storage.getAgent(other.id)).toEqual(other)
  const bot = storage.getAgentByName('Alex-2')!
  expect(bot).toMatchObject({ provider: 'codex', model: 'example', thinkingLevel: 'high', hidden: false })
  const directory = join(home, 'bots', String(bot.id))
  expect(readBotProfile(directory).text).toBe('Long-term notes')
  expect(readFileSync(join(directory, 'days', '2025-01-01.md'), 'utf8')).toBe('Day notes')
  for (const path of ['soul.md', 'identity.md', 'heartbeat.md', 'workspace', 'days/other.md', 'days/2025-01-02.md'])
    expect(existsSync(join(directory, path))).toBe(false)
  const chat = storage.coordinators.openBot(bot.id)
  expect(storage.getChatMessages(chat)?.total ?? 0).toBe(0)
  expect(readFileSync(join(source, 'memory.md'), 'utf8')).toBe('Long-term notes')
  writeFileSync(join(directory, 'memory.md'), 'Edited by the user')
  storage.close()
  storage = new SqliteStorage(join(home, 'app.db'))
  migrateAssistantMemory(storage)
  expect(storage.listAgents()).toHaveLength(2)
  expect(readBotProfile(directory).text).toBe('Edited by the user')
})

it('resumes interrupted daily note imports without publishing partial notes or creating duplicates', () => {
  mkdirSync(join(source, 'days'), { recursive: true })
  const path = join(source, 'days', '2025-01-01.md')
  writeFileSync(path, 'x'.repeat(128 * 1024 + 1))
  expect(() => migrateAssistantMemory(storage)).toThrow('size limit')
  const reserved = storage.listAgents()[0]
  expect(reserved.hidden).toBe(true)
  writeFileSync(path, 'Updated')
  migrateAssistantMemory(storage)
  expect(storage.listAgents()).toMatchObject([{ id: reserved.id, name: 'Assistant', hidden: false }])
  expect(readFileSync(join(home, 'bots', String(reserved.id), 'days', '2025-01-01.md'), 'utf8')).toBe('Updated')
})
