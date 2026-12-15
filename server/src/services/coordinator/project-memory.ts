import { rmSync } from 'node:fs'
import { join } from 'node:path'
import type { Tool } from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'
import { CoordinatorError, type CoordinatorStore } from '../../storage/coordinators.js'
import { readMemory, saveMemory, projectTopics } from './memory.js'
import { coordinatorDirectory } from './runtime.js'
import { selfNodeId } from '../local-identity.js'
import { callPeer, peerProject } from './remote.js'

const topic = z.string().regex(/^[a-z0-9][a-z0-9-]{0,47}$/)
export const memoryRequest = z.object({
  topic: topic.optional(),
  text: z.string().max(16000).optional(),
  revision: z.string().regex(/^[0-9a-f]{64}$/).optional(),
}).strict()

export const memoryTool: Tool = {
  name: 'project_memory',
  description: 'Read shared project notes and the topic index with {}. Read one topic by slug. To create or edit, read first, then send the full text and its revision. Empty text removes a topic. Never store secrets or private user data.',
  inputSchema: { type: 'object', properties: {
    topic: { type: 'string', description: 'Short lowercase slug, e.g. release-process' },
    text: { type: 'string' }, revision: { type: 'string' },
  }, additionalProperties: false },
}

export function projectNote(store: CoordinatorStore, parent: number, args: unknown) {
  const { topic, text, revision } = memoryRequest.parse(args)
  const project = peerProject(store, selfNodeId(), parent, text !== undefined)
  const dir = coordinatorDirectory(project.coordinatorRef.owner)
  const file = topic ? `topic-${topic}` as const : 'memory'
  if (text !== undefined) {
    if (!revision) throw new CoordinatorError('version_conflict')
    store.write(() => {
      if (topic && !text.trim()) {
        if (readMemory(dir, file).revision !== revision) throw new CoordinatorError('version_conflict')
        rmSync(join(dir, file + '.md'), { force: true })
      } else {
        if (topic && readMemory(dir, file).updatedAt === undefined && projectTopics(dir).length >= 100) {
          throw new CoordinatorError('topic_limit', 422)
        }
        saveMemory(dir, { text, revision }, file)
      }
    })
    store.publish({ type: 'memory-changed', coordinatorChatId: parent })
  }
  return { ...readMemory(dir, file), topics: projectTopics(dir) }
}

// Only dispatched chats have project access. A manually linked chat keeps its original scope.
export function memoryOwner(store: CoordinatorStore, id: number) {
  const node = selfNodeId()
  if (store.owner(id)?.kind === 'project') return { parent: id, nodeId: node }
  const binding = store.storage.getChatMeta(id)?.metadata?.externalAgent
  if (!binding?.operationId || binding.worker) return
  const link = store.wakes.thread(node, id)
  if (link?.origin !== 'dispatched' || (binding.remoteParent && link.linkId !== binding.operationId) ||
      link.nodeId !== (binding.remoteParent?.nodeId ?? node) || link.parent !== (binding.remoteParent?.chatId ?? binding.parentChatId)) return
  return link
}

/**
 * Membership is checked here on every call and again by the project host.
 * Nothing is cached: a revoked or moved link must never be served from a
 * previous answer.
 */
export async function accessProjectMemory(store: CoordinatorStore, id: number, args: unknown, options?: { signal?: AbortSignal }) {
  const owner = memoryOwner(store, id)
  if (!owner) throw new CoordinatorError('project_required', 403)
  if (!('linkId' in owner) || owner.nodeId === selfNodeId()) return projectNote(store, owner.parent, args)
  return callPeer<ReturnType<typeof projectNote>>(owner.nodeId, 'memory', {
    parent: owner.parent, chatId: id, linkId: owner.linkId, input: memoryRequest.parse(args),
  }, options)
}

/**
 * How long a turn on a remote thread waits for the project host's shared
 * notes before starting without them. The notes are optional context; the
 * thread can still read them with project_memory.
 */
export const MEMORY_PREREAD_MS = 2_000

type MemoryRead = (signal: AbortSignal) => Promise<{ text: string; topics: string[] } | undefined>

/**
 * The optional notes a remote thread starts with, or undefined when the host is
 * slow, offline or refuses. The budget caps the wait itself: the signal asks the
 * request to stop, but route selection and peer calls below may not listen, so a
 * late answer is dropped rather than waited for.
 */
export async function prereadProjectMemory(store: CoordinatorStore, id: number, budgetMs = MEMORY_PREREAD_MS,
  read: MemoryRead = signal => accessProjectMemory(store, id, {}, { signal })) {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const expired = new Promise<undefined>(done => {
    timer = setTimeout(() => {
      controller.abort(new DOMException('Project memory preread timed out', 'TimeoutError'))
      done(undefined)
    }, budgetMs)
  })
  try {
    const notes = await Promise.race([read(controller.signal).catch(() => undefined), expired])
    return notes && '\n\nShared project memory:\n' + notes.text + '\nTopics: ' + notes.topics.join(', ')
  } finally {
    clearTimeout(timer)
  }
}
