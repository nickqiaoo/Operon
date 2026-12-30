import { createHash, randomUUID } from 'node:crypto'
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import type { CoordinatorMemory } from '@shared/coordinators'
import { MEMORY_FILE_NAME } from '../../../../shared/coordinators.js'
import { DEFAULT_PROFILE_FILES, LEGACY_MEMORY_TEMPLATE } from '../assistant/defaults.js'
import { CoordinatorError } from '../../storage/coordinators.js'

/**
 * Memory is laid out as Claude Code lays out its own: memory.md is an index,
 * one line per memory file, and each memory is a file of its own named
 * `<type>_<topic>.md` that starts with frontmatter. The agent reads and writes
 * the files with its own file tools; only the index goes into its prompt.
 */
export const MEMORY_TYPES = ['user', 'feedback', 'project', 'reference'] as const
export type MemoryType = (typeof MEMORY_TYPES)[number]
export type MemoryFile = `${MemoryType}_${string}`
type FileName = 'memory' | 'soul' | 'heartbeat' | 'rules' | MemoryFile

export const isMemoryFile = (name: string): name is MemoryFile => MEMORY_FILE_NAME.test(name)

/** Where the index stops being shown in the prompt; the agent can still read the rest. */
const INDEX_LINES = 200
const INDEX_CHARS = 20_000

function snapshot(text: string, updatedAt?: number): CoordinatorMemory {
  return { text, updatedAt, revision: createHash('sha256').update(text).digest('hex') }
}

export function readMemory(directory: string, file: FileName = 'memory'): CoordinatorMemory {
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

export function saveMemory(directory: string, input: CoordinatorMemory, file: FileName = 'memory') {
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

/** The memory files in a folder, by name without `.md`. */
export function memoryFiles(directory: string): MemoryFile[] {
  return readdirSync(directory, { withFileTypes: true })
    .flatMap((f) => {
      const name = f.name.endsWith('.md') ? f.name.slice(0, -3) : ''
      return f.isFile() && isMemoryFile(name) ? [name] : []
    })
    .sort()
}

/** Changes whenever a file in the folder is written, added or removed. */
export function memoryStamp(directory: string): string {
  try {
    return readdirSync(directory, { withFileTypes: true })
      .filter((f) => f.isFile() && f.name.endsWith('.md'))
      .map((f) => {
        const stat = statSync(join(directory, f.name))
        return `${f.name}:${stat.mtimeMs}:${stat.size}`
      })
      .sort()
      .join('|')
  } catch {
    return ''
  }
}

/** memory.md as the prompt shows it: capped, and never an error that stops the turn. */
export function memoryIndex(directory: string): string {
  let text: string
  try {
    text = readMemory(directory).text.trim()
  } catch {
    return '(memory.md could not be read: it is too large or not a regular file. Fix it with your file tools.)'
  }
  if (!text) return '(empty)'
  const lines = text.split('\n')
  let shown = lines.slice(0, INDEX_LINES).join('\n')
  if (shown.length > INDEX_CHARS) shown = shown.slice(0, INDEX_CHARS)
  return shown.length < text.length
    ? `${shown}\n(memory.md continues; it is too long to show here. Read the rest and shorten it.)`
    : text
}

/** Frontmatter fields of a memory file; the rest of the file is its body. */
export function memoryFrontmatter(text: string): { name?: string; description?: string; type?: string; body: string } {
  const match = /^---\n([\s\S]*?)\n---\n?/.exec(text.replaceAll('\r\n', '\n'))
  if (!match) return { body: text }
  const fields: Record<string, string> = {}
  for (const line of match[1].split('\n')) {
    const field = /^\s*(name|description|type):\s*(.*)$/.exec(line)
    if (field) fields[field[1]] = field[2].trim()
  }
  return { ...fields, body: text.replaceAll('\r\n', '\n').slice(match[0].length) }
}

const MARKER = '.memory-layout-2'

function firstLine(text: string) {
  const line =
    text
      .split('\n')
      .map((l) => l.replace(/^[#>*\-\s]+/, '').trim())
      .find(Boolean) ?? ''
  return line.length > 120 ? line.slice(0, 119) + '…' : line
}

function withFrontmatter(name: string, description: string, type: MemoryType, body: string) {
  return `---\nname: ${name}\ndescription: ${description.replaceAll('\n', ' ')}\ntype: ${type}\n---\n\n${body.trim()}\n`
}

function freeName(directory: string, wanted: MemoryFile): MemoryFile {
  let name = wanted
  for (let n = 2; existsSync(join(directory, name + '.md')); n += 1) name = `${wanted}-${n}` as MemoryFile
  return name
}

/** One index line per memory file, as the agent is told to keep them. */
export function indexLine(directory: string, file: MemoryFile) {
  const { name, description } = memoryFrontmatter(readMemory(directory, file).text)
  const title = (name || file.slice(file.indexOf('_') + 1)).replace(/[-_]+/g, ' ')
  return `- [${title}](${file}.md)${description ? ' — ' + description : ''}`
}

/**
 * Bring a folder written before memory followed Claude Code's layout up to it,
 * once: `topic-<slug>.md` files become `project_<slug>.md`, the notes that
 * lived in memory.md move to a file of their own, and memory.md becomes their
 * index. Nothing is deleted. Runs synchronously, so two turns never interleave.
 */
/** Whether memory.md holds only index lines pointing at memory files (comments and blank lines aside). */
function isIndex(text: string) {
  return text
    .replace(/<!--[\s\S]*?-->/g, '')
    .split('\n')
    .every((line) => {
      if (!line.trim()) return true
      const target = /^\s*-\s*\[[^\]]*\]\(([^)\s]+)\.md\)/.exec(line)?.[1]
      return !!target && isMemoryFile(target)
    })
}

export function upgradeMemoryLayout(directory: string, kind: 'project' | 'bot') {
  if (existsSync(join(directory, MARKER))) return
  const moved: MemoryFile[] = []
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const slug = /^topic-([a-z0-9][a-z0-9-]{0,47})\.md$/.exec(entry.name)?.[1]
    if (!entry.isFile() || !slug) continue
    const source = join(directory, entry.name)
    const body = readFileSync(source, 'utf8')
    const file = freeName(directory, `project_${slug.replaceAll('-', '_')}` as MemoryFile)
    const content = memoryFrontmatter(body).name
      ? body
      : withFrontmatter(slug, firstLine(body) || slug, 'project', body)
    writeFileSync(join(directory, file + '.md'), content, { flag: 'wx', mode: 0o600 })
    rmSync(source)
    moved.push(file)
  }
  const old = readMemory(directory).text
  // Already an index (written by an agent or by hand before this ran): keep it as is.
  if (old.trim() && isIndex(old)) {
    if (moved.length) {
      const lines = moved.map((file) => indexLine(directory, file)).join('\n')
      saveMemory(directory, { text: old.trimEnd() + '\n' + lines + '\n', revision: readMemory(directory).revision })
    }
    writeFileSync(join(directory, MARKER), '', { mode: 0o600 })
    return
  }
  const notes = old.trim() && old.trim() !== LEGACY_MEMORY_TEMPLATE.trim() ? old : ''
  if (notes) {
    const file = kind === 'bot' ? freeName(directory, 'user_profile') : freeName(directory, 'project_notes')
    const description =
      kind === 'bot'
        ? 'About the user: who they are, people, preferences and matters in progress'
        : 'Shared project notes saved before memory had one file per topic'
    writeFileSync(
      join(directory, file + '.md'),
      withFrontmatter(
        file.slice(file.indexOf('_') + 1).replaceAll('_', '-'),
        description,
        kind === 'bot' ? 'user' : 'project',
        notes,
      ),
      { flag: 'wx', mode: 0o600 },
    )
    moved.push(file)
  }
  if (moved.length || notes || old) {
    const index = memoryFiles(directory)
      .map((file) => indexLine(directory, file))
      .join('\n')
    saveMemory(directory, { text: index ? index + '\n' : '', revision: readMemory(directory).revision })
  }
  writeFileSync(join(directory, MARKER), '', { mode: 0o600 })
}
