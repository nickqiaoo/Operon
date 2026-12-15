import fs from 'fs'
import path from 'path'
import type { AssistantWorkspaceFile } from '../../../../shared/assistant.js'

/** Deep enough for "a folder per trip". */
const MAX_DEPTH = 4
const MAX_FILES = 500

/** Files in the selected Bot output folder, newest first. */
export async function listOutputFiles(root: string): Promise<AssistantWorkspaceFile[]> {
  const files: AssistantWorkspaceFile[] = []
  const walk = async (dir: string, depth: number): Promise<void> => {
    let entries: fs.Dirent[]
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (files.length >= MAX_FILES || entry.name.startsWith('.')) continue
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        if (depth < MAX_DEPTH) await walk(full, depth + 1)
        continue
      }
      if (!entry.isFile()) continue
      const stat = await fs.promises.stat(full).catch(() => null)
      if (!stat) continue
      files.push({
        path: full,
        relativePath: path.relative(root, full).split(path.sep).join('/'),
        size: stat.size,
        updatedAt: Math.round(stat.mtimeMs),
      })
    }
  }
  await walk(root, 1)
  return files.sort((a, b) => b.updatedAt - a.updatedAt)
}
