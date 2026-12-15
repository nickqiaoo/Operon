import { createHash, randomUUID } from 'node:crypto'
import { closeSync, constants, fstatSync, openSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { CoordinatorMemory } from '@shared/coordinators'
import { DEFAULT_PROFILE_FILES } from '../assistant/defaults.js'
import { CoordinatorError } from '../../storage/coordinators.js'

function snapshot(text: string, updatedAt?: number): CoordinatorMemory {
  return { text, updatedAt, revision: createHash('sha256').update(text).digest('hex') }
}

export function readMemory(directory: string, file: 'memory' | 'soul' | 'heartbeat' | `topic-${string}` = 'memory'): CoordinatorMemory {
  let fd: number
  try {
    fd = openSync(join(directory, file + '.md'), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return snapshot('')
    throw new CoordinatorError('memory_unavailable', 422)
  }
  try {
    const stat = fstatSync(fd)
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 64000) throw new CoordinatorError('memory_unavailable', 422)
    return snapshot(readFileSync(fd, 'utf8'), stat.mtimeMs)
  } finally {
    closeSync(fd)
  }
}

// The editor and the model see the same template until the first save. Keep
// the underlying file revision for compare-and-swap, including an absent file.
export function readBotProfile(directory: string, file: 'memory' | 'soul' = 'memory'): CoordinatorMemory {
  const saved = readMemory(directory, file)
  return saved.updatedAt === undefined ? { ...saved, text: DEFAULT_PROFILE_FILES[file] } : saved
}

export function saveMemory(directory: string, input: CoordinatorMemory, file: 'memory' | 'soul' | 'heartbeat' | `topic-${string}` = 'memory') {
  if (readMemory(directory, file).revision !== input.revision) throw new CoordinatorError('version_conflict')
  const tmp = join(directory, `.memory-${randomUUID()}.tmp`)
  try {
    writeFileSync(tmp, input.text, { flag: 'wx', mode: 0o600 })
    renameSync(tmp, join(directory, file + '.md'))
    return readMemory(directory, file)
  } finally {
    rmSync(tmp, { force: true })
  }
}

export function projectTopics(directory: string) {
  return readdirSync(directory, { withFileTypes: true }).flatMap(f => {
    const name = /^topic-([a-z0-9][a-z0-9-]{0,47})\.md$/.exec(f.name)
    return f.isFile() && name ? [name[1]] : []
  }).sort()
}

export function projectIndex(directory: string) {
  const topics = projectTopics(directory)
  return [readMemory(directory).text, topics.length && 'Topics (read with project_memory): ' + topics.join(', ')].filter(Boolean).join('\n')
}
