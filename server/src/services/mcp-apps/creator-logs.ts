import { join } from 'node:path'
import { z } from 'zod'
import { readAppFile } from './files.js'

export const logLevels = ['debug', 'info', 'warn', 'error'] as const
export const maxLogEntries = 100
type Level = (typeof logLevels)[number]
type Entry = { time: string; level: Level; source: 'server' | 'host'; message: string }
const record = z.object({
  time: z.string().datetime(),
  status: z.enum(['running', 'idle', 'error']),
  level: z.enum(logLevels).optional(),
  message: z.string().max(1000).optional(),
})

async function lines(root: string, file: string) {
  try {
    const data = await readAppFile(root, join(root, file))
    return 'text' in data ? data.text.split('\n') : []
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
}

/** One per preview revision. Reading the log never calls the app or wakes an idle server. */
export class PreviewLogs {
  private readonly failures: Entry[] = []

  constructor(
    private readonly root: string,
    private readonly hasBackend: boolean,
  ) {}

  // A timeout or disconnected transport cannot be reported by the worker itself.
  readonly onToolError = (tool: string, error: unknown) => {
    const message = (tool + ' — ' + (error instanceof Error ? error.message : String(error))).slice(0, 1000)
    this.failures.push({ time: new Date().toISOString(), level: 'error', source: 'host', message })
    if (this.failures.length > maxLogEntries) this.failures.shift()
  }

  async read({ level, limit }: { level?: Level; limit: number }) {
    if (!this.hasBackend) return { status: 'no_backend', logs: [] }
    const entries: Entry[] = []
    let status = 'idle'
    for (const file of ['server.previous.jsonl', 'server.jsonl']) {
      for (const line of await lines(this.root, file)) {
        if (!line) continue
        try {
          const row = record.parse(JSON.parse(line))
          status = row.status
          if (row.level && row.message) {
            entries.push({ time: row.time, level: row.level, source: 'server', message: row.message })
          }
        } catch {
          // A worker can exit mid-write. Keep complete rows.
        }
      }
    }
    const logs = entries
      .concat(this.failures)
      .filter((entry) => !level || entry.level === level)
      .sort((a, b) => a.time.localeCompare(b.time))
      .slice(-limit)
    return { status, logs }
  }
}
