import type { UIMessage } from 'ai'
import { canMergePull, type ThreadDelivery, type ThreadPull, type PullAction } from '@shared/project-delivery'
import { CoordinatorError, type CoordinatorStore } from '../../storage/coordinators.js'
import { getChatTurnStream } from '../ai/chat-turn-lifecycle.js'
import { readProjectPull, mergeProjectPull, projectPullDiff } from '../integrations/gh-cli.js'
import { getTurnFiles } from '../ai/rewind.js'
import { CheckpointStore } from '../rewind/index.js'

export function extractDelivery(message: UIMessage) {
  const urls = new Set<string>()
  const collect = (s: string) => {
    for (const m of s.matchAll(/https:\/\/github\.com\/([a-z0-9-]+\/[\w.-]+)\/pull\/([1-9]\d{0,9})(?![\w-])/gi)) {
      if (urls.size >= 12) break
      if (!['.', '..'].includes(m[1].split('/')[1])) urls.add(m[0].toLowerCase())
    }
  }
  if (message.role !== 'assistant') return { summary: '', urls: [] }
  // Never scrape arbitrary file reads, search results or pasted user messages.
  for (const part of message.parts) {
    if (!('output' in part) || !('input' in part) || !part.output || part.state !== 'output-available') continue
    const name = part.type === 'dynamic-tool' ? part.toolName : part.type
    if (
      !/(submit_pull_request|create_pull_request)$/.test(name) &&
      !/\bgh\s+pr\s+create\b/.test(JSON.stringify(part.input))
    )
      continue
    const output = part.output
    if (
      typeof output === 'object' &&
      (('isError' in output && output.isError) ||
        ('exitCode' in output && typeof output.exitCode === 'number' && output.exitCode !== 0))
    )
      continue
    collect(JSON.stringify(output) ?? '')
  }
  const text =
    message.parts
      .filter((p) => p.type === 'text')
      .at(-1)
      ?.text.trim() ?? ''
  const lines = text.replace(/```[\s\S]*?```/g, '').split('\n')
  for (const line of lines) {
    if (!/^(?:[\s*#>-]*)(?:references?|related|see also|参考|相关)\s*[:：]/i.test(line)) collect(line)
  }
  const summary = lines
    .map((l) =>
      l
        .replace(/^[#*>\s-]+/, '')
        .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
        .replace(/https:\/\/github\.com\/[^\s]+\/pull\/\d+/gi, '')
        .replace(/[*`]/g, '')
        .trim(),
    )
    .filter(Boolean)
    .join(' ')
    .slice(0, 240)
  return { summary, urls: [...urls] }
}

type Stored = ThreadDelivery & { turn?: string }
function load(store: CoordinatorStore, linkId: string): Stored {
  const delivery = store.linkDelivery(linkId)
  return delivery ? JSON.parse(delivery) : {}
}

function save(store: CoordinatorStore, linkId: string, delivery: Stored) {
  store.saveLinkDelivery(linkId, JSON.stringify(delivery))
}

export function threadDelivery(
  store: CoordinatorStore,
  linkId: string,
  chatId: number,
  active: boolean,
): ThreadDelivery {
  const { summary, pulls, changes } = load(store, linkId)
  if (pulls?.length) {
    const watches = store.pullWatches(linkId)
    for (const pull of pulls) {
      const watch = watches.find((w) => w.url === pull.url)
      if (watch?.policy) pull.policy = JSON.parse(watch.policy)
      if (watch?.notice) pull.notice = watch.notice
    }
  }
  const chunks = active && getChatTurnStream(chatId)?.snapshotChunks()
  let progress: string | undefined
  if (chunks)
    for (let i = chunks.length - 1; i >= 0; i--) {
      const chunk = chunks[i]
      if (chunk.type === 'tool-input-available' || chunk.type === 'tool-input-start') {
        progress = chunk.toolName.replace(/^mcp__.*__/, '').replaceAll('_', ' ')
        break
      }
    }
  return { ...(summary && { summary }), pulls, changes, progress }
}

export function updatePull(store: CoordinatorStore, linkId: string, parent: number | undefined, pull: ThreadPull) {
  const data = load(store, linkId)
  const prev = data.pulls?.find((p) => p.url === pull.url)
  if (!prev) return
  Object.assign(prev, pull)
  save(store, linkId, data)
  if (parent) store.publish({ type: 'work-changed', coordinatorChatId: parent })
}

export function recordDelivery(
  store: CoordinatorStore,
  linkId: string,
  parent: number | undefined,
  turn: string,
  message: UIMessage,
) {
  const { summary, urls } = extractDelivery(message)
  const data = load(store, linkId)
  storePulls(store, linkId, parent, urls, { ...data, turn, summary: summary || data.summary })
}

export function recordCreatedPull(store: CoordinatorStore, linkId: string, parent: number | undefined, url: string) {
  if (!/^https:\/\/github\.com\/[a-z0-9-]+\/[\w.-]+\/pull\/[1-9]\d{0,9}$/i.test(url)) return
  storePulls(store, linkId, parent, [url.toLowerCase()], load(store, linkId))
  if (parent) store.publish({ type: 'work-changed', coordinatorChatId: parent })
}

function storePulls(store: CoordinatorStore, linkId: string, parent: number | undefined, urls: string[], data: Stored) {
  const pulls = data.pulls ?? []
  const fresh = urls.filter((url) => !pulls.some((p) => p.url === url))
  save(store, linkId, { ...data, pulls: [...pulls, ...fresh.map((url) => ({ url }))] })
  for (const url of fresh) {
    store.addPullWatch(linkId, url)
  }
  // This runs after the enclosing chat transaction. Ordinary work reads never contact GitHub.
  if (!fresh.length) return
  queueMicrotask(() => {
    void fetchNewPulls().catch((error) => console.warn('[project] Unable to save PR status', error))
  })
  async function fetchNewPulls() {
    for (const url of fresh) {
      if (!store.db.open || !load(store, linkId).pulls?.some((p) => p.url === url && !p.snapshot)) continue
      const result = await readProjectPull(url, false).catch(() => undefined)
      if (!store.db.open || load(store, linkId).pulls?.find((p) => p.url === url)?.snapshot) continue
      updatePull(store, linkId, parent, { url, snapshot: result?.snapshot, unavailable: !result })
    }
  }
}

export async function recordChanges(
  store: CoordinatorStore,
  linkId: string,
  chatId: number,
  turn: string,
  cwd: string,
  messageUid: string,
) {
  const cp = CheckpointStore.get(chatId, messageUid)
  if (!cp?.endSnapshotId || cp.snapshotId === cp.endSnapshotId) return
  const files = await getTurnFiles(chatId, cwd, messageUid)
  if (!files.length) return
  const data = load(store, linkId)
  if (data.turn !== turn) return
  data.changes = {
    messageUid,
    count: files.length,
    overlapped: cp.overlapped,
    additions: files.reduce((n, f) => n + f.additions, 0),
    deletions: files.reduce((n, f) => n + f.deletions, 0),
  }
  save(store, linkId, data)
}

export async function pullAction(
  store: CoordinatorStore,
  linkId: string,
  parent: number | undefined,
  input: PullAction,
) {
  const { url } = input
  const linked = () => load(store, linkId).pulls?.some((p) => p.url === url)
  if (!linked()) throw new CoordinatorError('invalid_link', 403)
  if (input.action === 'watch') {
    store.setPullWatch(linkId, url, input.policy ? JSON.stringify(input.policy) : null)
    if (parent) store.publish({ type: 'work-changed', coordinatorChatId: parent })
    return { saved: true }
  }
  try {
    if (input.action === 'diff') {
      const diff = await projectPullDiff(url)
      const { snapshot } = await readProjectPull(url, false)
      if (snapshot.headRefOid !== input.head || snapshot.baseRefOid !== input.base)
        throw new CoordinatorError('pull_changed')
      return { diff }
    }
    const { snapshot, details } = await readProjectPull(url, true)
    updatePull(store, linkId, parent, { url, snapshot, unavailable: false })
    if (input.action === 'view') return { details }
    if (
      !linked() ||
      snapshot.headRefOid !== input.head ||
      snapshot.baseRefOid !== input.base ||
      snapshot.baseRefName !== input.baseRefName ||
      !canMergePull(snapshot)
    ) {
      throw new CoordinatorError('pull_changed')
    }
    await mergeProjectPull(url, input.head, input.method)
    const merged = { ...snapshot, state: 'MERGED' as const, fetchedAt: Date.now() }
    updatePull(store, linkId, parent, { url, snapshot: merged, unavailable: false })
    return { details: { ...details, ...merged } }
  } catch (e) {
    if (e instanceof CoordinatorError) throw e
    if (input.action === 'view') updatePull(store, linkId, parent, { url, unavailable: true })
    throw new CoordinatorError('github_unavailable', 422)
  }
}
