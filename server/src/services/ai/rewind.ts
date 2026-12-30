import path from 'node:path'
import type { UIMessage } from 'ai'
import { ChangeJournal, CheckpointStore, RewindService } from '../rewind/index.js'
import {
  canTakeBack,
  changesBetween,
  netChange,
  sameState,
  takeBack,
  treesOf,
  type FileChange,
  type NetChange,
} from '../rewind/file-changes.js'

/** Maximum rewind points kept per chat; older ones are pruned on each capture. */
const MAX_CHECKPOINTS_PER_CHAT = 10

/**
 * Snapshot the workspace before the turn runs, and start recording what the
 * chat's tools change (see change-journal.ts). Returns the messageUid the
 * checkpoint was filed under, so the caller can close it with
 * {@link captureTurnEndSnapshot} once the turn finishes; null when no
 * checkpoint was taken.
 */
export const captureCheckpointIfNeeded = async (params: {
  chatId: number
  cwd: string
  rawMessages: UIMessage[]
  skipSnapshot?: boolean
}): Promise<string | null> => {
  if (params.skipSnapshot) return null

  const lastUserMessage = params.rawMessages.filter((message) => message.role === 'user').pop()
  if (!lastUserMessage?.id) return null

  try {
    const snapshotId = await ChangeJournal.beginTurn(params.cwd, params.chatId, lastUserMessage.id)
    if (!snapshotId) return null

    // One checkpoint per turn (no dedup): turns that changed nothing simply
    // record no changes and render no card.
    CheckpointStore.save(params.chatId, lastUserMessage.id, { snapshotId, tracked: true, createdAt: Date.now() })
    // Pin this snapshot so `git gc` can't reclaim it while it's a live rewind point.
    await RewindService.protectSnapshot(params.cwd, params.chatId, lastUserMessage.id, snapshotId)

    // Keep only the most recent N rewind points per chat; unpin + reclaim the rest.
    const evicted = CheckpointStore.prune(params.chatId, MAX_CHECKPOINTS_PER_CHAT)
    if (evicted.length > 0) {
      await RewindService.releaseSnapshots(params.cwd, params.chatId, evicted)
    }
    return lastUserMessage.id
  } catch (err) {
    console.error('[Rewind] Snapshot capture failed:', err)
    return null
  }
}

/**
 * Snapshot the workspace once the turn is done: attributes what its last tools
 * wrote, and records whether anyone else changed the workspace meanwhile.
 */
export const captureTurnEndSnapshot = async (params: {
  chatId: number
  cwd: string
  messageUid: string
}): Promise<void> => {
  try {
    const end = await ChangeJournal.endTurn(params.chatId)
    if (!end?.tree) return
    CheckpointStore.setEnd(params.chatId, params.messageUid, end.tree, end.overlapped)
    await RewindService.protectSnapshot(params.cwd, params.chatId, params.messageUid, end.tree, 'end')
  } catch (err) {
    console.error('[Rewind] Turn-end snapshot capture failed:', err)
  }
}

/** Why a file was left out of the revert. */
export type RewindSkipReason =
  /** Someone else has since changed the same lines. */
  | 'modified-by-others'
  /** Another chat was running a command when it changed, so it may be theirs. */
  | 'concurrent-turn'
  /** Only a process this chat left running was active when it changed. */
  | 'background'
  /** Its turn never recorded an end snapshot, so its changes cannot be bounded. */
  | 'unbounded-turn'

export interface RewindSkippedFile {
  /** Project-relative path. */
  path: string
  reason: RewindSkipReason
}

export interface RewindResult {
  success: boolean
  message?: string
  /** Absolute paths that were reverted. */
  filesChanged?: string[]
  /** Files left untouched; re-run with `force` to revert them anyway. */
  skipped?: RewindSkippedFile[]
  /** What was written, to hand back to {@link undoRewind}. */
  written?: FileChange[]
  /** The workspace before the rewind, for clients that predate `written`. */
  backupSnapshotId?: string
}

export interface RewindOptions {
  /** Revert the previously skipped files too — the user confirmed the overwrite. */
  force?: boolean
  /** Only these files, picked by the user from {@link previewRewind}. Picking one settles whose it is. */
  files?: readonly string[]
  /** Those of `files` to put back even where others changed the same lines. */
  overwrite?: readonly string[]
}

export interface RewindPreviewFile extends RewindService.TurnFileChange {
  /** Why it may not be this chat's; unset when the commands suggest it is. */
  doubt?: Step['doubt']
  /** Others changed the same lines since: taking it back discards their edits. */
  conflict?: boolean
  /** Another chat's command names the file and this chat's doesn't. */
  likelyOther?: boolean
}

/**
 * The files a rewind to `messageUid` can take back, for the user to pick from.
 * The counts are of what the chat changed, which is what goes away.
 */
export async function previewRewind(
  chatId: number,
  messageUid: string,
  cwd: string,
): Promise<{ files: RewindPreviewFile[] }> {
  const changes = await changesSince(chatId, messageUid.trim(), cwd)
  if (!changes || changes.length === 0) return { files: [] }
  const verdicts = await canTakeBack(cwd, changes)
  const left = changes.flatMap((change, index) =>
    verdicts[index] === 'gone'
      ? []
      : [
          {
            change,
            conflict: change.tangled || verdicts[index] === 'conflict',
          },
        ],
  )
  if (left.length === 0) return { files: [] }
  const { before, after } = await treesOf(
    cwd,
    left.map(({ change }) => change),
  )
  const counts = new Map((await RewindService.changedFilesBetween(cwd, before, after)).map((file) => [file.path, file]))
  return {
    files: left.map(({ change: { path: file, doubt, likely }, conflict }) => {
      return {
        ...(counts.get(file) ?? { path: file, status: 'M', additions: 0, deletions: 0 }),
        ...(doubt && likely !== 'own' ? { doubt } : {}),
        ...(conflict ? { conflict } : {}),
        ...(likely === 'other' ? { likelyOther: true } : {}),
      }
    }),
  }
}

/** What the chat changed from the turn of `messageUid` onward; null when there is no such turn. */
async function changesSince(chatId: number, messageUid: string, cwd: string): Promise<OwnChange[] | null> {
  const ordered = orderTurns(chatId)
  const from = ordered.findIndex((turn) => turn.messageUid === messageUid)
  if (from < 0) return null
  const now = Date.now()
  const steps: Step[] = []
  for (let index = from; index < ordered.length; index++)
    steps.push(...(await turnSteps(chatId, cwd, ordered, index, now)))
  return ownChanges(cwd, steps)
}

/**
 * Take back what the chat changed from the turn of `messageUid` onward.
 *
 * Only its own changes are taken out of each file; whatever others did to the
 * same file stays, as with `git revert`. Files that may not be this chat's, or
 * where others changed the same lines since, are left alone and reported in
 * `skipped`. `force` takes those back too, overwriting the file where needed.
 * With `files`, takes back exactly what the user picked.
 */
export async function rewindToCheckpoint(
  chatId: number,
  messageUid: string,
  cwd: string,
  options?: RewindOptions,
): Promise<RewindResult> {
  const trimmedUid = messageUid.trim()
  if (!trimmedUid) {
    return { success: false, message: 'Missing messageUid argument' }
  }

  try {
    const changes = await changesSince(chatId, trimmedUid, cwd)
    if (!changes) return { success: false, message: 'No checkpoint found for this message' }

    const picked = options?.files && new Set(options.files)
    const overwrite = picked ? new Set(options.overwrite) : options?.force === true
    const mayOverwrite = (file: string): boolean => (typeof overwrite === 'boolean' ? overwrite : overwrite.has(file))
    const skipped: RewindSkippedFile[] = []
    const targets: FileChange[] = []
    for (const change of changes) {
      if (picked && !picked.has(change.path)) continue
      const reason = (picked ? undefined : change.doubt) ?? (change.tangled ? 'modified-by-others' : undefined)
      if (reason && !mayOverwrite(change.path)) skipped.push({ path: change.path, reason })
      else targets.push(change)
    }

    const backupSnapshotId = await RewindService.capture(cwd)
    if (!backupSnapshotId) return { success: false, message: 'Failed to back up the workspace' }
    const written: FileChange[] = []
    await ChangeJournal.writeOutsideTools(cwd, latestTurn(chatId, orderTurns(chatId)), async () => {
      const result = await takeBack(cwd, targets, { overwrite })
      written.push(...result.changed)
      skipped.push(...result.conflicts.map((file) => ({ path: file, reason: 'modified-by-others' as const })))
      return result.changed
    })

    return {
      success: true,
      message: `Reverted ${written.length} file(s)`,
      filesChanged: written.map((change) => path.join(cwd, change.path)),
      skipped,
      written,
      backupSnapshotId,
    }
  } catch (err) {
    const errorMessage = err instanceof Error ? err.message : 'Rewind failed'
    console.error('[Rewind] rewindToCheckpoint failed:', err)
    return { success: false, message: errorMessage }
  }
}

export function listCheckpoints(chatId: number): Record<string, CheckpointStore.CheckpointEntry> {
  return CheckpointStore.list(chatId)
}

interface TurnPoint extends CheckpointStore.CheckpointEntry {
  messageUid: string
}

/** Turns ordered oldest → newest, the order every calculation here assumes. */
function orderTurns(chatId: number): TurnPoint[] {
  return Object.entries(CheckpointStore.list(chatId))
    .map(([messageUid, entry]) => ({ ...entry, messageUid }))
    .sort((a, b) => a.createdAt - b.createdAt)
}

/** Where a rewind's own writes are filed: they outlive every turn they undo. */
function latestTurn(chatId: number, ordered: TurnPoint[]): { chatId: number; messageUid: string } | null {
  const latest = ordered.at(-1)
  return latest ? { chatId, messageUid: latest.messageUid } : null
}

/** One change to one file by this chat. */
interface Step extends FileChange {
  /** Why it may not be this chat's after all. */
  doubt?: Exclude<RewindSkipReason, 'modified-by-others'>
  /** With a doubt: whose the commands running then suggest it is. */
  likely?: 'own' | 'other'
  /** Written by a rewind (or its undo) rather than by the agent. */
  rewind?: boolean
}

/** What a turn changed, oldest first. */
async function turnSteps(
  chatId: number,
  cwd: string,
  ordered: TurnPoint[],
  index: number,
  now: number,
): Promise<Step[]> {
  const turn = ordered[index]
  const recorded = CheckpointStore.changes(chatId, turn.messageUid).map(
    ({ path, before, after, doubt, source }): Step => ({
      path,
      before,
      after,
      ...(doubt ? { doubt: doubt === 'background' ? 'background' : 'concurrent-turn' } : {}),
      ...(doubt === 'likely-own' ? { likely: 'own' } : doubt === 'likely-other' ? { likely: 'other' } : {}),
      ...(source === 'rewind' ? { rewind: true } : {}),
    }),
  )
  return turn.tracked ? recorded : [...(await intervalSteps(cwd, ordered, index, now)), ...recorded]
}

/**
 * How long after a turn started we still trust the live worktree to stand in
 * for a missing end snapshot.
 */
const WORKTREE_FALLBACK_WINDOW_MS = 5 * 60 * 1000

/**
 * What changed between a turn's snapshots, for turns from before changes were
 * recorded per tool. It can't tell whose a change was.
 *
 * Bounded by the turn's own end snapshot when there is one; failing that, by
 * the next turn's start (coarser: it includes edits made while the chat sat
 * idle), or for a few minutes by the worktree.
 */
async function intervalSteps(cwd: string, ordered: TurnPoint[], index: number, now: number): Promise<Step[]> {
  const turn = ordered[index]
  const end = turn.endSnapshotId ?? ordered[index + 1]?.snapshotId
  if (end) {
    const changes = await changesBetween(cwd, turn.snapshotId, end)
    return turn.overlapped ? changes.map((change) => ({ ...change, doubt: 'concurrent-turn' })) : changes
  }
  if (now - turn.createdAt > WORKTREE_FALLBACK_WINDOW_MS) return []
  const live = await RewindService.capture(cwd)
  if (!live) return []
  return (await changesBetween(cwd, turn.snapshotId, live)).map((change) => ({ ...change, doubt: 'unbounded-turn' }))
}

interface OwnChange extends NetChange {
  doubt?: Step['doubt']
  /** Set when every doubtful step suggests the same. */
  likely?: Step['likely']
}

/**
 * One file's steps without those that are likely another chat's, when the chat
 * also changed the file itself. What a rewind already took back stays in, or
 * the rewind's own step would be left with nothing to undo.
 */
function withoutOthers(steps: readonly Step[]): readonly Step[] {
  const own = steps.findIndex((step) => !step.rewind && step.likely !== 'other')
  if (own < 0) return steps
  const takenBack = steps
    .slice(0, own)
    .map((step) => step.rewind)
    .lastIndexOf(true)
  return steps.filter((step, index) => step.likely !== 'other' || index < takenBack)
}

/** What steps add up to for each file, dropping files that end up as they began. */
async function ownChanges(cwd: string, steps: readonly Step[]): Promise<OwnChange[]> {
  const byPath = new Map<string, Step[]>()
  for (const step of steps) {
    const own = byPath.get(step.path)
    if (own) own.push(step)
    else byPath.set(step.path, [step])
  }
  const changes: OwnChange[] = []
  for (const all of byPath.values()) {
    const own = withoutOthers(all)
    const net = await netChange(cwd, own)
    if (sameState(net.before, net.after)) continue
    const doubtful = own.filter((step) => step.doubt)
    const { doubt, likely } = doubtful.find((step) => !step.likely) ?? doubtful[0] ?? {}
    changes.push({
      ...net,
      ...(doubt ? { doubt } : {}),
      ...(doubtful.every((step) => step.likely === likely) && likely ? { likely } : {}),
    })
  }
  return changes
}

interface ShownTurn {
  changes: OwnChange[]
  /** Trees holding just the changed files, to diff against each other. */
  before: string
  after: string
}

/** What a turn's agent changed, for showing; null when nothing, or it can no longer be read. */
async function shownTurn(
  chatId: number,
  cwd: string,
  ordered: TurnPoint[],
  index: number,
  now: number,
): Promise<ShownTurn | null> {
  try {
    const steps = await turnSteps(chatId, cwd, ordered, index, now)
    const changes = await ownChanges(
      cwd,
      steps.filter((step) => !step.rewind),
    )
    return changes.length > 0 ? { changes, ...(await treesOf(cwd, changes)) } : null
  } catch (error) {
    console.warn('[Rewind] Could not read what the turn changed:', error)
    return null
  }
}

export interface TurnFileDiffs {
  /** Snapshot taken when the turn started. */
  snapshotId: string | null
  files: RewindService.TurnFileDiff[]
}

/**
 * All per-file unified diffs for a single turn, in one call — for the review
 * panel's "Last turn" scope. `messageUid` selects which turn (defaults to the
 * most recent).
 */
export async function getTurnFileDiffs(chatId: number, cwd: string, messageUid?: string): Promise<TurnFileDiffs> {
  const ordered = orderTurns(chatId)
  if (ordered.length === 0) return { snapshotId: null, files: [] }

  let index = messageUid ? ordered.findIndex((o) => o.messageUid === messageUid) : -1
  if (index < 0) index = ordered.length - 1 // default to / fall back to the latest turn

  const { snapshotId } = ordered[index]
  const turn = await shownTurn(chatId, cwd, ordered, index, Date.now())
  return { snapshotId, files: turn ? await RewindService.turnFileDiffsBetween(cwd, turn.before, turn.after) : [] }
}

export interface TurnDiffFile extends RewindService.TurnFileChange {
  /** The change may be another chat's; a rewind leaves it out unless picked. */
  uncertain?: boolean
  /** With `uncertain`: another chat's command names the file and this chat's doesn't. */
  likelyOther?: boolean
}

export interface TurnDiffEntry {
  messageUid: string
  snapshotId: string
  files: TurnDiffFile[]
  /** Some of `files` are `uncertain`; for clients that don't show it per file. */
  overlapped?: boolean
}

/** Files each turn of the chat changed. Turns that changed none are left out. */
export async function getTurnDiffs(chatId: number, cwd: string): Promise<{ turns: TurnDiffEntry[] }> {
  const ordered = orderTurns(chatId)
  const now = Date.now()
  const turns = await Promise.all(
    ordered.map(async ({ messageUid, snapshotId }, index): Promise<TurnDiffEntry[]> => {
      const turn = await shownTurn(chatId, cwd, ordered, index, now)
      if (!turn) return []
      const uncertain = new Map(
        turn.changes.flatMap(({ path: file, doubt, likely }) =>
          doubt && likely !== 'own'
            ? [[file, likely === 'other' ? { uncertain: true, likelyOther: true } : { uncertain: true }] as const]
            : [],
        ),
      )
      const files = (await RewindService.changedFilesBetween(cwd, turn.before, turn.after)).map((file) => ({
        ...file,
        ...uncertain.get(file.path),
      }))
      return [{ messageUid, snapshotId, files, ...(uncertain.size > 0 ? { overlapped: true } : {}) }]
    }),
  )
  return { turns: turns.flat() }
}

/** The files one turn changed. */
export async function getTurnFiles(
  chatId: number,
  cwd: string,
  messageUid: string,
): Promise<RewindService.TurnFileChange[]> {
  const ordered = orderTurns(chatId)
  const index = ordered.findIndex((turn) => turn.messageUid === messageUid)
  const turn = index < 0 ? null : await shownTurn(chatId, cwd, ordered, index, Date.now())
  return turn ? RewindService.changedFilesBetween(cwd, turn.before, turn.after) : []
}

export interface UndoRewindParams {
  cwd: string
  chatId?: number
  /** What the rewind reported writing. */
  written?: readonly FileChange[]
  /** For clients that predate `written`: the backup, and the paths the rewind changed. */
  backupSnapshotId?: string
  files?: readonly string[]
}

/**
 * Put back what a rewind took away, keeping whatever was edited since. Files
 * where that isn't possible stay as they are and are returned in `skipped`.
 */
export async function undoRewind({
  cwd,
  chatId,
  written,
  backupSnapshotId,
  files,
}: UndoRewindParams): Promise<{ success: boolean; message?: string; skipped?: string[] }> {
  if (!cwd || (!written && !backupSnapshotId)) {
    return { success: false, message: 'Missing backupSnapshotId or cwd' }
  }

  try {
    let skipped: string[] = []
    const target = chatId === undefined ? null : latestTurn(chatId, orderTurns(chatId))
    await ChangeJournal.writeOutsideTools(cwd, target, async () => {
      if (written) {
        const result = await takeBack(cwd, await ownChanges(cwd, written))
        skipped = result.conflicts
        return result.changed
      }
      if (files && files.length > 0) {
        // Rewind reports absolute paths; the snapshot repo speaks project-relative
        // ones, with forward slashes on every platform.
        const relative = files.map((file) =>
          (path.isAbsolute(file) ? path.relative(cwd, file) : file).replaceAll('\\', '/'),
        )
        await RewindService.restoreFiles(cwd, backupSnapshotId!, relative)
      } else {
        await RewindService.restore(cwd, backupSnapshotId!)
      }
      return []
    })
    return { success: true, message: 'Undo rewind successful', skipped }
  } catch (err) {
    const errorMessage = err instanceof Error ? err.message : 'Undo failed'
    console.error('[Rewind] Undo failed:', err)
    return { success: false, message: errorMessage }
  }
}
