import fs from 'node:fs/promises'
import path from 'node:path'
import type { RuntimeStreamPart } from '@operon/agent-runtime'
import type { TurnFileChangeRecord } from '../../storage/interface.js'
import * as CheckpointStore from './checkpoint-store.js'
import { changesBetween, pinStates, type FileChange } from './file-changes.js'
import * as RewindService from './rewind-service.js'
import { classifyTool, leftRunning, type ToolKind } from './tool-kind.js'

/**
 * Who changed what, when several chats work in one directory.
 *
 * A snapshot is taken around every tool call that could write, by any chat in
 * the directory. What differs between two consecutive snapshots was changed in
 * that short window, and belongs to the tool that was running then. The command
 * itself is never read for clues: a script that rewrites files it doesn't
 * mention is seen the same as an `Edit`.
 *
 * - A file an edit tool named belongs to that call.
 * - Otherwise it belongs to the one chat running a command at the time. The
 *   file's ctime narrows that down when several ran within the same window.
 * - Two chats running commands at once can't be told apart. The change is
 *   recorded for both with a doubt, and a rewind asks before touching it.
 * - With no tool running, the user or another program made it: nobody's.
 *
 * In memory on purpose: a restart ends every turn it follows. What it works out
 * is stored as it goes, so a turn that dies keeps what it had done.
 */

interface RunningTool {
  chatId: number
  kind: Exclude<ToolKind['kind'], 'read'>
  paths?: ReadonlySet<string>
  start: number
  end?: number
  /** How far off `start` may be, in ms. Small when the agent waited for us. */
  slack: number
  approvalId?: string
  /** Since when the call has been waiting for an answer; it isn't running yet. */
  waitingSince?: number
  /** Returned, but its process is still running. */
  background?: boolean
  input: unknown
}

interface Turn {
  messageUid: string
  /** Another chat changed the workspace, or may have, while this turn ran. */
  overlapped: boolean
}

interface Workspace {
  cwd: string
  /** The last snapshot, and when taking it began. */
  tree: string | null
  since: number
  turns: Map<number, Turn>
  tools: Map<string, RunningTool>
  /** When a call was first heard of, before its arguments were complete. */
  announced: Map<string, number>
  /** Snapshots are taken one after another. */
  tail: Promise<unknown>
  /** The next snapshot, while it can still be shared by whoever asks. */
  queued?: Promise<string | null>
}

/** The agent reported the call as it happened, over a pipe we read in turn. */
const REPORTED_SLACK_MS = 100
/** The agent held the call until we answered. */
const HELD_SLACK_MS = 5
/** Never hold an agent longer than this for a snapshot. */
const MAX_HOLD_MS = 3_000

const workspaces = new Map<string, Workspace>()
const workspaceOf = new Map<number, Workspace>()

const toolKey = (chatId: number, id: string): string => `${chatId}:${id}`

/** Take a snapshot that starts after this call, and attribute what changed since the last one. */
function settle(ws: Workspace): Promise<string | null> {
  if (ws.queued) return ws.queued
  const next = ws.tail.then(() => {
    ws.queued = undefined
    return attributeChanges(ws)
  })
  ws.queued = next
  ws.tail = next
  return next
}

async function attributeChanges(ws: Workspace): Promise<string | null> {
  const began = Date.now()
  const tree = await RewindService.capture(ws.cwd, { ready: ws.tree !== null })
  // Leave `tree` and `since` alone: the next snapshot covers this window too.
  if (!tree) return null
  const ended = Date.now()
  try {
    if (ws.tree && ws.tree !== tree) await record(ws, await changesBetween(ws.cwd, ws.tree, tree), ended)
  } catch (error) {
    console.warn('[Rewind] Could not attribute changes:', error)
  }
  ws.tree = tree
  ws.since = began
  for (const [key, tool] of ws.tools) {
    if (tool.end !== undefined && !tool.background && tool.end + REPORTED_SLACK_MS < began) ws.tools.delete(key)
  }
  return tree
}

async function record(ws: Workspace, changes: FileChange[], ended: number): Promise<void> {
  const byChat = new Map<number, TurnFileChangeRecord[]>()
  for (const change of changes) {
    const { chats, doubt } = await ownersOf(ws, change, ended)
    for (const chatId of chats) {
      if (!ws.turns.has(chatId)) continue
      const rows = byChat.get(chatId) ?? []
      rows.push({ ...change, ...(doubt ? { doubt } : {}), source: 'tool' })
      byChat.set(chatId, rows)
    }
    if (chats.length === 0) continue
    for (const [chatId, turn] of ws.turns) {
      if (doubt === 'concurrent' || !chats.includes(chatId)) turn.overlapped = true
    }
  }
  for (const [chatId, rows] of byChat) await save(ws.cwd, chatId, ws.turns.get(chatId)!.messageUid, rows)
}

async function save(cwd: string, chatId: number, messageUid: string, rows: TurnFileChangeRecord[]): Promise<void> {
  CheckpointStore.addChanges(chatId, messageUid, rows)
  await pinStates(cwd, RewindService.changesRef(chatId, messageUid), CheckpointStore.changes(chatId, messageUid))
}

async function ownersOf(
  ws: Workspace,
  change: FileChange,
  ended: number,
): Promise<{ chats: number[]; doubt?: TurnFileChangeRecord['doubt'] }> {
  const tools = [...ws.tools.values()].filter((tool) => tool.waitingSince === undefined && tool.start - tool.slack <= ended)
  const running = tools.filter((tool) => tool.end === undefined || tool.end + tool.slack >= ws.since)
  const written = change.after
    ? await fs.lstat(path.join(ws.cwd, change.path)).then((stat) => stat.ctimeMs, () => undefined)
    : undefined
  // Written again after the snapshot: the time says nothing about this change.
  const at = written !== undefined && written <= ended + 1 ? written : undefined
  const ranThen = (tool: RunningTool): boolean =>
    at === undefined || (tool.start - tool.slack <= at && at <= (tool.end ?? ended) + tool.slack)
  const chatsOf = (list: RunningTool[]): number[] => [...new Set(list.map((tool) => tool.chatId))]
  const verdict = (chats: number[]) => (chats.length > 1 ? { chats, doubt: 'concurrent' as const } : { chats })

  const editing = running.filter((tool) => tool.paths?.has(change.path))
  const named = chatsOf(editing)
  if (named.length === 1) return { chats: named }
  if (named.length > 1) {
    const then = chatsOf(editing.filter(ranThen))
    return verdict(then.length > 0 ? then : named)
  }

  const candidates = running.filter((tool) => tool.kind !== 'edit' && ranThen(tool))
  const shells = candidates.filter((tool) => tool.kind === 'shell')
  const chats = chatsOf(shells.length > 0 ? shells : candidates)
  if (chats.length > 0) return verdict(chats)

  const background = chatsOf(tools.filter((tool) => tool.background))
  return background.length > 0 ? { chats: background, doubt: 'background' } : { chats: [] }
}

/**
 * Follow a chat's turn. Returns the snapshot it starts from, or null when the
 * directory can't be snapshotted.
 */
export async function beginTurn(cwd: string, chatId: number, messageUid: string): Promise<string | null> {
  // A turn that never ended (its process died) is over once the next one starts.
  leave(chatId)
  let ws = workspaces.get(cwd)
  if (!ws) {
    ws = { cwd, tree: null, since: Date.now(), turns: new Map(), tools: new Map(), announced: new Map(), tail: Promise.resolve() }
    workspaces.set(cwd, ws)
  }
  // Join before the snapshot, so another turn ending meanwhile keeps the workspace.
  ws.turns.set(chatId, { messageUid, overlapped: false })
  workspaceOf.set(chatId, ws)
  const tree = await settle(ws)
  if (!tree) leave(chatId)
  return tree
}

/** Stop following the chat's turn. Returns its closing snapshot and whether others changed files meanwhile. */
export async function endTurn(chatId: number): Promise<{ tree: string | null; overlapped: boolean } | null> {
  const ws = workspaceOf.get(chatId)
  const turn = ws?.turns.get(chatId)
  if (!ws || !turn) return null
  const tree = await settle(ws)
  // A new turn may have begun while the snapshot was taken.
  if (ws.turns.get(chatId) === turn) leave(chatId)
  return { tree, overlapped: turn.overlapped }
}

function leave(chatId: number): void {
  const ws = workspaceOf.get(chatId)
  if (!ws) return
  workspaceOf.delete(chatId)
  ws.turns.delete(chatId)
  for (const [key, tool] of ws.tools) if (tool.chatId === chatId) ws.tools.delete(key)
  for (const key of ws.announced.keys()) if (key.startsWith(`${chatId}:`)) ws.announced.delete(key)
  if (ws.turns.size === 0 && workspaces.get(ws.cwd) === ws) workspaces.delete(ws.cwd)
}

/**
 * A tool call is about to run and the agent is waiting for this to resolve
 * (see `toolHook` in the runtime's session options).
 */
export async function holdTool(chatId: number, call: { id: string; name: string; input: unknown }): Promise<void> {
  const ws = workspaceOf.get(chatId)
  if (!ws || !startTool(ws, chatId, call, HELD_SLACK_MS)) return
  const tool = ws.tools.get(toolKey(chatId, call.id))!
  tool.waitingSince = tool.start
  let timer: ReturnType<typeof setTimeout> | undefined
  await Promise.race([settle(ws), new Promise((resolve) => { timer = setTimeout(resolve, MAX_HOLD_MS) })])
  clearTimeout(timer)
  // It runs from now, unless it has to ask the user first.
  if (tool.end !== undefined || tool.approvalId) return
  tool.waitingSince = undefined
  tool.start = Date.now()
}

function startTool(ws: Workspace, chatId: number, call: { id: string; name: string; input: unknown }, slack: number): boolean {
  const kind = classifyTool(call.name, call.input, ws.cwd)
  if (kind.kind === 'read') return false
  ws.tools.set(toolKey(chatId, call.id), {
    chatId,
    kind: kind.kind,
    ...(kind.kind === 'edit' ? { paths: kind.paths } : {}),
    start: Date.now(),
    slack,
    input: call.input,
  })
  return true
}

/** A tool call returned, successfully or not. */
export function toolEnded(chatId: number, id: string, output?: unknown): void {
  const ws = workspaceOf.get(chatId)
  const tool = ws?.tools.get(toolKey(chatId, id))
  if (!ws || !tool || tool.end !== undefined) return
  // Approved somewhere we don't see: it ran at some point since it asked.
  if (tool.waitingSince !== undefined) tool.start = tool.waitingSince
  tool.waitingSince = undefined
  tool.end = Date.now()
  // Reported only once it was over: it ran at some point since it was announced.
  if (tool.slack === REPORTED_SLACK_MS && tool.end - tool.start < REPORTED_SLACK_MS) {
    tool.start = Math.min(tool.start, ws.announced.get(toolKey(chatId, id)) ?? tool.start)
  }
  tool.background = tool.kind === 'shell' && leftRunning(tool.input, output)
  void settle(ws)
}

/** Follow a turn's tool calls from its stream, for whatever a hook didn't tell us first. */
export function observePart(chatId: number, part: RuntimeStreamPart): void {
  const ws = workspaceOf.get(chatId)
  if (!ws) return
  if (part.type === 'tool-input-start') {
    ws.announced.set(toolKey(chatId, part.id), Date.now())
  } else if (part.type === 'tool-call') {
    // A hook got here first, or the call is already over.
    if (ws.tools.has(toolKey(chatId, part.toolCallId))) return
    if (startTool(ws, chatId, { id: part.toolCallId, name: part.toolName, input: part.input }, REPORTED_SLACK_MS)) void settle(ws)
  } else if (part.type === 'tool-approval-request') {
    const { toolCallId, toolName, input } = part.toolCall
    const key = toolKey(chatId, toolCallId)
    if (!ws.tools.has(key)) startTool(ws, chatId, { id: toolCallId, name: toolName, input }, REPORTED_SLACK_MS)
    const tool = ws.tools.get(key)
    if (!tool || tool.end !== undefined) return
    tool.approvalId = part.approvalId
    tool.waitingSince = Date.now()
  } else if (part.type === 'tool-result') {
    if (!part.preliminary) toolEnded(chatId, part.toolCallId, part.output)
  } else if (part.type === 'tool-error') {
    toolEnded(chatId, part.toolCallId)
  } else if (part.type === 'tool-output-denied') {
    ws.tools.delete(toolKey(chatId, part.toolCallId))
  }
}

/** An approval is about to be answered: an allowed call runs from now. */
export function approvalAnswered(chatId: number, approvalId: string, allowed: boolean): void {
  const ws = workspaceOf.get(chatId)
  if (!ws) return
  for (const [key, tool] of ws.tools) {
    if (tool.chatId !== chatId || tool.approvalId !== approvalId || tool.waitingSince === undefined) continue
    if (!allowed) {
      ws.tools.delete(key)
      return
    }
    tool.waitingSince = undefined
    tool.start = Date.now()
    void settle(ws)
    return
  }
}

/**
 * Change files on a chat's behalf (a rewind) without a running tool of another
 * chat being blamed for it. `write` returns what it changed.
 */
export async function writeOutsideTools(
  cwd: string,
  target: { chatId: number; messageUid: string } | null,
  write: () => Promise<FileChange[]>,
): Promise<void> {
  const saveWritten = async (): Promise<void> => {
    const changed = await write()
    if (target && changed.length > 0) {
      await save(cwd, target.chatId, target.messageUid, changed.map((change) => ({ ...change, source: 'rewind' })))
    }
  }
  const ws = workspaces.get(cwd)
  if (!ws) return saveWritten()
  // Later requests must snapshot after this, not share one queued before it.
  ws.queued = undefined
  const job = ws.tail.then(async () => {
    await attributeChanges(ws)
    try {
      await saveWritten()
      for (const [chatId, turn] of ws.turns) if (chatId !== target?.chatId) turn.overlapped = true
    } finally {
      const tree = await RewindService.capture(cwd, { ready: true })
      if (tree) {
        ws.tree = tree
        ws.since = Date.now()
      }
    }
  })
  ws.tail = job.catch(() => {})
  return job
}
