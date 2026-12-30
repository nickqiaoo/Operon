import { rmSync } from 'node:fs'
import { join } from 'node:path'
import type { CoordinatorMemory } from '@shared/coordinators'
import { CoordinatorError, type CoordinatorStore } from '../../storage/coordinators.js'
import { isMemoryFile, memoryFiles, readMemory, saveMemory } from './memory.js'
import { selfNodeId } from '../local-identity.js'

/** A folder holds at most this many memory files written from the app. */
const MEMORY_FILE_LIMIT = 100

/**
 * Whether a chat works with its project's memory folder: the project chat, or
 * a thread it dispatched on this machine. A manually linked chat keeps its
 * original scope, and a thread on another machine cannot reach the folder.
 */
export function hasProjectMemory(store: CoordinatorStore, id: number): boolean {
  if (store.owner(id)?.kind === 'project') return true
  const binding = store.storage.getChatMeta(id)?.metadata?.externalAgent
  if (!binding?.operationId || binding.worker || binding.remoteParent) return false
  const node = selfNodeId()
  const link = store.wakes.thread(node, id)
  return link?.origin === 'dispatched' && link.nodeId === node && link.parent === binding.parentChatId
}

/**
 * One memory file for the editor: read it, or replace it given the revision it
 * was read at. Empty text removes the file. The index, memory.md, is saved as
 * any other profile file.
 */
export function memoryFile(
  directory: string,
  name: string,
  change?: { text: string; revision: string },
): CoordinatorMemory {
  if (!isMemoryFile(name)) throw new CoordinatorError('invalid_memory_file', 400)
  if (change) {
    if (!change.text.trim()) {
      if (readMemory(directory, name).revision !== change.revision) throw new CoordinatorError('version_conflict')
      rmSync(join(directory, name + '.md'), { force: true })
    } else {
      if (readMemory(directory, name).updatedAt === undefined && memoryFiles(directory).length >= MEMORY_FILE_LIMIT) {
        throw new CoordinatorError('topic_limit', 422)
      }
      saveMemory(directory, change, name)
    }
  }
  return { ...readMemory(directory, name), topics: memoryFiles(directory) }
}
