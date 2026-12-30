import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { parseIdentity, type AssistantConfig } from '../../../shared/assistant.js'
import { getOperonHome } from '../../../shared/operon-home.js'
import type { SqliteStorage } from '../storage/sqlite.js'
import { LEGACY_MEMORY_TEMPLATE } from './assistant/defaults.js'

const marker = 'migration:assistant-memory'
type ImportState = { id: number; done: boolean }

function note(path: string, limit: number) {
  if (!lstatSync(path, { throwIfNoEntry: false })?.isFile()) return
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = fstatSync(fd)
    if (!stat.isFile() || stat.nlink !== 1) return
    if (stat.size > limit) throw new Error('Legacy note exceeds Bot file size limit')
    return readFileSync(fd, 'utf8')
  } finally {
    closeSync(fd)
  }
}

/** Only run against the current server profile, never when opening an arbitrary SQLite file. */
export function migrateAssistantMemory(storage: SqliteStorage) {
  const previous = storage.get<ImportState>(marker)
  if (previous?.done) return
  const home = getOperonHome()
  const source = process.env.OPERON_ASSISTANT_DIR || join(home, 'assistant')
  if (!lstatSync(source, { throwIfNoEntry: false })?.isDirectory()) return
  const identity = parseIdentity((note(join(source, 'identity.md'), 64000) ?? '').replaceAll('\r\n', '\n'))
  const memory = note(join(source, 'memory.md'), 64000)
  const days = join(source, 'days')
  const dates = lstatSync(days, { throwIfNoEntry: false })?.isDirectory()
    ? readdirSync(days, { withFileTypes: true }).filter((e) => e.isFile() && /^\d{4}-\d{2}-\d{2}\.md$/.test(e.name))
    : []
  // Old builds also initialized blank profiles for users who never set up an assistant.
  if (
    !previous &&
    !identity.name &&
    !dates.length &&
    (!memory?.trim() || memory.trim() === LEGACY_MEMORY_TEMPLATE.trim())
  )
    return

  const root = join(home, 'bots')
  mkdirSync(root, { recursive: true, mode: 0o700 })
  if (!lstatSync(root).isDirectory()) throw new Error('Invalid Bot directory')

  // Reserve the ID before writing any private files. A crash must not release the
  // ID to an unrelated bot. Only publish the new Bot once its files are ready.
  const state = storage.coordinators.write(() => {
    const current = storage.get<ImportState>(marker)
    if (current) return current
    const old = storage.get<Partial<AssistantConfig> & { mainModel?: string }>('assistant:config')
    const base = identity.name || 'Assistant'
    let name = base
    for (let i = 2; storage.getAgentByName(name); i++) name = base + '-' + i
    const bot = storage.createAgent({
      name,
      provider: old?.main?.providerId || 'custom',
      model: old?.main?.modelId || old?.mainModel || 'default',
      thinkingLevel: old?.main?.effort,
      canDelegate: true,
      hidden: true,
    })
    if (lstatSync(join(root, String(bot.id)), { throwIfNoEntry: false }))
      throw new Error('Bot directory already exists')
    const reserved = { id: bot.id, done: false }
    storage.set(marker, reserved)
    return reserved
  })
  if (state.done) return

  storage.coordinators.write(() => {
    if (storage.get<ImportState>(marker)?.done || !storage.getAgent(state.id)?.hidden) return
    const target = join(root, String(state.id))
    if (!lstatSync(target, { throwIfNoEntry: false })) {
      const staging = mkdtempSync(join(root, '.assistant-import-'))
      try {
        if (memory !== undefined) writeFileSync(join(staging, 'memory.md'), memory, { flag: 'wx', mode: 0o600 })
        mkdirSync(join(staging, 'days'), { mode: 0o700 })
        for (const file of dates) {
          const text = note(join(days, file.name), 128 * 1024)
          if (text !== undefined) writeFileSync(join(staging, 'days', file.name), text, { flag: 'wx', mode: 0o600 })
        }
        renameSync(staging, target)
      } finally {
        rmSync(staging, { recursive: true, force: true })
      }
    }
    if (!lstatSync(target).isDirectory()) throw new Error('Invalid imported Bot directory')
    storage.getDatabase().prepare('UPDATE agents SET hidden=0 WHERE id=?').run(state.id)
    storage.set(marker, { id: state.id, done: true })
    storage.delete('assistant:config')
  })
}
