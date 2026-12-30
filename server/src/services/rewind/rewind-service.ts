import { getOperonHome } from '../../../../shared/operon-home.js'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createHash } from 'node:crypto'
import path from 'node:path'
import fs from 'node:fs/promises'

const exec = promisify(execFile)

// ---- Types ----

export interface TurnFileChange {
  path: string
  /** Single-letter git status: M / A / D / R / … */
  status: string
  additions: number
  deletions: number
}

// ---- Mutex ----

/** Simple per-key async mutex to prevent concurrent git index operations on the same workspace */
class KeyedMutex {
  private locks = new Map<string, Promise<void>>()

  async acquire(key: string): Promise<() => void> {
    while (this.locks.has(key)) {
      await this.locks.get(key)
    }
    let release!: () => void
    const promise = new Promise<void>((resolve) => {
      release = resolve
    })
    this.locks.set(key, promise)
    return () => {
      this.locks.delete(key)
      release()
    }
  }
}

// ---- Service ----

const dataDir = process.env.OPERON_DATA_DIR || path.join(getOperonHome(), 'data')
const mutex = new KeyedMutex()
/** One git operation at a time per snapshot repo; keyed by {@link gitdir}. */
export { mutex as repoMutex }

/** Marker file recording the last time a repo was used by capture (epoch ms). */
const USED_MARKER = 'rewind-last-used'

/**
 * Heavy directories and large binary/media files that must never enter a rewind
 * snapshot. Written to `$GIT_DIR/info/exclude`, which git honors unconditionally
 * on top of any workspace .gitignore — so dependency dirs (node_modules, Pods…)
 * and stray multi-GB assets never get staged by `git add .`, even when the
 * workspace .gitignore omits them.
 */
const DEFAULT_EXCLUDES = [
  '.git',
  // dependency / build output dirs
  'node_modules',
  '.next',
  'dist',
  'build',
  'out',
  '.turbo',
  '.cache',
  'coverage',
  'target',
  '.gradle',
  'vendor',
  'Pods',
  '.venv',
  '__pycache__',
  // editor / OS noise
  '.DS_Store',
  // large binaries & media — a stray multi-GB asset must not bloat snapshots
  '*.mp4',
  '*.mov',
  '*.mkv',
  '*.avi',
  '*.webm',
  '*.zip',
  '*.tar',
  '*.tgz',
  '*.gz',
  '*.bz2',
  '*.7z',
  '*.rar',
  '*.dmg',
  '*.iso',
  '*.img',
  '*.app',
  '*.ipa',
  '*.apk',
  '*.aab',
  '*.xcarchive',
  '*.car',
  '*.psd',
  '*.sketch',
  '*.bin',
  '*.wasm',
]

/** Derive sidecar gitdir path from workspace cwd */
export function gitdir(cwd: string): string {
  const hash = createHash('sha256').update(cwd).digest('hex').slice(0, 16)
  return path.join(dataDir, 'rewind', 'repos', hash)
}

/** Record that a repo was just used, so the orphan sweep can spare active ones. */
async function touchUsedMarker(gitDir: string): Promise<void> {
  try {
    await fs.writeFile(path.join(gitDir, USED_MARKER), String(Date.now()), 'utf-8')
  } catch {
    // best effort — recency tracking is not critical
  }
}

/** Ensure sidecar git repo exists and is properly configured */
async function ensureRepo(gitDir: string, cwd: string): Promise<void> {
  await fs.mkdir(gitDir, { recursive: true })

  try {
    await exec('git', ['--git-dir', gitDir, 'rev-parse', '--git-dir'])
  } catch {
    // Not initialized yet — init bare
    await exec('git', ['init', '--bare', gitDir])
    await exec('git', ['--git-dir', gitDir, 'config', 'core.autocrlf', 'false'])
  }

  // Always write our heavy-dir / large-binary excludes to info/exclude. git
  // honors this file unconditionally (on top of core.excludesFile and in-tree
  // .gitignore), so the heavy defaults apply regardless of the workspace setup.
  const excludesPath = path.join(gitDir, 'info', 'exclude')
  await fs.mkdir(path.join(gitDir, 'info'), { recursive: true })
  await fs.writeFile(excludesPath, DEFAULT_EXCLUDES.join('\n') + '\n', 'utf-8')

  // Additionally honor the workspace .gitignore when present.
  const workspaceGitignore = path.join(cwd, '.gitignore')
  try {
    await fs.access(workspaceGitignore)
    await exec('git', ['--git-dir', gitDir, 'config', 'core.excludesFile', workspaceGitignore])
  } catch {
    // No workspace .gitignore — info/exclude already covers the heavy defaults.
  }
}

// ---- Public API ----

/**
 * Capture the current file state of the workspace as a git tree hash.
 * Returns the tree hash (snapshotId) or null on failure.
 *
 * `ready`: a capture of this workspace succeeded moments ago, so its repo needs
 * no setting up. Snapshots around tool calls pass it; an agent is waiting.
 */
export async function capture(cwd: string, options: { ready?: boolean } = {}): Promise<string | null> {
  const gd = gitdir(cwd)
  const release = await mutex.acquire(gd)
  try {
    if (!options.ready) {
      await ensureRepo(gd, cwd)
      await touchUsedMarker(gd)
    }
    const stage = () => exec('git', ['--git-dir', gd, '--work-tree', cwd, 'add', '.'], { cwd })
    // Fails when a file disappears while being added, which running commands do.
    await stage().catch(stage)
    const { stdout } = await exec('git', ['--git-dir', gd, '--work-tree', cwd, 'write-tree'], { cwd })
    return stdout.trim() || null
  } catch (err) {
    console.error('[Rewind] Failed to capture snapshot:', err)
    return null
  } finally {
    release()
  }
}

/**
 * Restore only the given paths from a snapshot; a path the snapshot does not
 * contain is deleted, since it did not exist when the snapshot was taken.
 *
 * It leaves every file not named alone. Prefer it over {@link restore}, which rewrites
 * the whole worktree.
 */
export async function restoreFiles(cwd: string, snapshotId: string, files: readonly string[]): Promise<void> {
  if (files.length === 0) return
  const gd = gitdir(cwd)
  const release = await mutex.acquire(gd)
  try {
    for (const relativePath of files) {
      try {
        await exec('git', ['--git-dir', gd, '--work-tree', cwd, 'checkout', snapshotId, '--', relativePath], { cwd })
      } catch {
        await fs.unlink(path.join(cwd, relativePath)).catch(() => {})
      }
    }
    console.log(`[Rewind] Restored ${files.length} file(s) from ${snapshotId.slice(0, 8)}`)
  } catch (err) {
    console.error('[Rewind] Selective restore failed:', err)
  } finally {
    release()
  }
}

/**
 * Full restore: read-tree + checkout-index.
 *
 * Rewrites every path in the tree, so it also reverts changes this chat never
 * made. Use {@link restoreFiles} for undo-rewind; this stays for the explicit
 * "put the whole workspace back" case.
 */
export async function restore(cwd: string, snapshotId: string): Promise<void> {
  const gd = gitdir(cwd)
  const release = await mutex.acquire(gd)
  try {
    await exec('git', ['--git-dir', gd, '--work-tree', cwd, 'read-tree', snapshotId], { cwd })
    await exec('git', ['--git-dir', gd, '--work-tree', cwd, 'checkout-index', '-a', '-f'], { cwd })
    console.log(`[Rewind] Full restore to ${snapshotId.slice(0, 8)}`)
  } catch (err) {
    console.error('[Rewind] Full restore failed:', err)
  } finally {
    release()
  }
}

/**
 * Per-file changes between two snapshots (tree-to-tree). Used to render one
 * turn's diff: its start snapshot → the next turn's start snapshot.
 */
export async function changedFilesBetween(
  cwd: string,
  baseSnapshot: string,
  targetSnapshot: string,
): Promise<TurnFileChange[]> {
  const gd = gitdir(cwd)
  const release = await mutex.acquire(gd)
  try {
    const runDiff = (mode: string) =>
      exec(
        'git',
        [
          '-c',
          'core.autocrlf=false',
          '-c',
          'core.quotepath=false',
          '--git-dir',
          gd,
          'diff',
          '--no-ext-diff',
          '--no-renames',
          mode,
          baseSnapshot,
          targetSnapshot,
        ],
        { cwd },
      )
        .then((r) => r.stdout)
        .catch(() => '')
    const [numstat, nameStatus] = await Promise.all([runDiff('--numstat'), runDiff('--name-status')])

    const statusByPath = new Map<string, string>()
    for (const line of nameStatus.trim().split('\n').filter(Boolean)) {
      const [status, file] = line.split('\t')
      if (file) statusByPath.set(file, status.charAt(0))
    }

    return numstat
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((line) => {
        const [additions, deletions, file] = line.split('\t')
        return {
          path: file,
          status: statusByPath.get(file) ?? 'M',
          additions: additions === '-' ? 0 : parseInt(additions, 10),
          deletions: deletions === '-' ? 0 : parseInt(deletions, 10),
        }
      })
  } finally {
    release()
  }
}

export interface TurnFileDiff {
  path: string
  status: string
  diff: string
}

/**
 * All per-file unified diffs between two snapshots (tree-to-tree), in one call.
 * Used to review a historical turn: its start snapshot → the next turn's start.
 * Read-only — no staging or worktree needed.
 */
export async function turnFileDiffsBetween(
  cwd: string,
  baseSnapshot: string,
  targetSnapshot: string,
): Promise<TurnFileDiff[]> {
  const gd = gitdir(cwd)
  const release = await mutex.acquire(gd)
  try {
    const { stdout: nameStatus } = await exec(
      'git',
      [
        '-c',
        'core.autocrlf=false',
        '-c',
        'core.quotepath=false',
        '--git-dir',
        gd,
        'diff',
        '--no-ext-diff',
        '--no-renames',
        '--name-status',
        baseSnapshot,
        targetSnapshot,
      ],
      { cwd },
    ).catch(() => ({ stdout: '' }))

    const entries = nameStatus
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((line) => {
        const [status, path] = line.split('\t')
        return { path, status: (status ?? 'M').charAt(0) }
      })
      .filter((e) => e.path)

    return Promise.all(
      entries.map(async (e) => {
        const { stdout } = await exec(
          'git',
          [
            '-c',
            'core.autocrlf=false',
            '-c',
            'core.quotepath=false',
            '--git-dir',
            gd,
            'diff',
            '--no-ext-diff',
            '--no-renames',
            baseSnapshot,
            targetSnapshot,
            '--',
            e.path,
          ],
          { cwd },
        ).catch(() => ({ stdout: '' }))
        return { path: e.path, status: e.status, diff: stdout }
      }),
    )
  } finally {
    release()
  }
}

// ---- Cleanup / retention ----

/** Default age threshold for the orphan sweep: repos unused this long are pruned. */
const DEFAULT_ORPHAN_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000 // 14 days

/**
 * Delete the entire sidecar snapshot repo for a workspace. Call this when the
 * workspace (or its parent project) is deleted — the cwd is gone, so its whole
 * rewind history is dead weight.
 */
export async function removeRepo(cwd: string): Promise<void> {
  const gd = gitdir(cwd)
  const release = await mutex.acquire(gd)
  try {
    await fs.rm(gd, { recursive: true, force: true })
    console.log(`[Rewind] Removed snapshot repo for ${cwd}`)
  } catch (err) {
    console.warn('[Rewind] Failed to remove snapshot repo:', err)
  } finally {
    release()
  }
}

/** Resolve when a repo dir was last used (marker file, else dir mtime). */
async function repoLastUsed(repoPath: string): Promise<number> {
  try {
    const raw = await fs.readFile(path.join(repoPath, USED_MARKER), 'utf-8')
    const ts = parseInt(raw.trim(), 10)
    if (Number.isFinite(ts)) return ts
  } catch {
    // no marker (legacy repo) — fall back to dir mtime
  }
  try {
    const st = await fs.stat(repoPath)
    return st.mtimeMs
  } catch {
    return 0 // unreadable → treat as ancient
  }
}

/**
 * Reclaim disk by deleting sidecar repos that no longer belong to any live
 * workspace. Since every capture() cwd is a workspace `worktreePath`, a repo
 * whose directory name matches no live cwd is an orphan from a deleted
 * workspace. As a safeguard against an un-enumerated cwd source, an unmatched
 * repo is only removed when it has also been idle for `maxAgeMs`.
 *
 * @returns number of repos deleted.
 */
export async function sweepOrphans(liveCwds: string[], maxAgeMs: number = DEFAULT_ORPHAN_MAX_AGE_MS): Promise<number> {
  const reposRoot = path.join(dataDir, 'rewind', 'repos')
  const live = new Set(liveCwds.map((c) => path.basename(gitdir(c))))

  let entries: string[]
  try {
    entries = await fs.readdir(reposRoot)
  } catch {
    return 0 // nothing captured yet
  }

  const now = Date.now()
  let removed = 0
  for (const name of entries) {
    if (live.has(name)) continue // belongs to a live workspace
    const repoPath = path.join(reposRoot, name)
    try {
      const lastUsed = await repoLastUsed(repoPath)
      if (now - lastUsed < maxAgeMs) continue // unmatched but recently active — keep
      await fs.rm(repoPath, { recursive: true, force: true })
      removed++
    } catch {
      // skip this repo on error, continue sweeping the rest
    }
  }
  if (removed > 0) {
    console.log(`[Rewind] Orphan sweep removed ${removed} stale snapshot repo(s)`)
  }
  return removed
}

// ---- Snapshot pinning (keep only the retained snapshots on disk) ----

/**
 * Snapshots are bare `write-tree` results with no ref, so `git gc` would
 * reclaim them. We pin each retained checkpoint with a ref under
 * `refs/checkpoints/<chatId>/<hash(messageUid)>` so gc never collects it, and
 * drop the ref when the checkpoint is evicted so its objects become reclaimable.
 */
function checkpointRef(chatId: number, messageUid: string, kind: SnapshotKind = 'start'): string {
  const token = createHash('sha1').update(messageUid).digest('hex')
  // 'start' keeps the original ref name so pins written before end snapshots
  // existed stay valid.
  return kind === 'start' ? `refs/checkpoints/${chatId}/${token}` : `refs/checkpoints/${chatId}/${token}-end`
}

/** Pins the file versions recorded for a turn (see change-journal.ts). */
export function changesRef(chatId: number, messageUid: string): string {
  return `${checkpointRef(chatId, messageUid)}-changes`
}

/** Which end of a turn's diff interval a snapshot pins. */
export type SnapshotKind = 'start' | 'end'

/** Pin a retained snapshot so `git gc` never reclaims its objects. */
export async function protectSnapshot(
  cwd: string,
  chatId: number,
  messageUid: string,
  snapshotId: string,
  kind: SnapshotKind = 'start',
): Promise<void> {
  const gd = gitdir(cwd)
  const release = await mutex.acquire(gd)
  try {
    await exec('git', ['--git-dir', gd, 'update-ref', checkpointRef(chatId, messageUid, kind), snapshotId])
  } catch (err) {
    console.warn('[Rewind] Failed to pin snapshot:', err)
  } finally {
    release()
  }
}

/**
 * Drop the pins for evicted checkpoints and reclaim their objects in the
 * background (throttled gc). Refs that don't exist (e.g. legacy checkpoints
 * captured before pinning) are ignored.
 */
export async function releaseSnapshots(cwd: string, chatId: number, messageUids: string[]): Promise<void> {
  if (messageUids.length === 0) return
  const gd = gitdir(cwd)
  const release = await mutex.acquire(gd)
  try {
    for (const uid of messageUids) {
      await exec('git', ['--git-dir', gd, 'update-ref', '-d', checkpointRef(chatId, uid, 'start')]).catch(() => {})
      await exec('git', ['--git-dir', gd, 'update-ref', '-d', checkpointRef(chatId, uid, 'end')]).catch(() => {})
      await exec('git', ['--git-dir', gd, 'update-ref', '-d', changesRef(chatId, uid)]).catch(() => {})
    }
  } finally {
    release()
  }
  void gcRepo(cwd)
}

/** Minimum interval between gc runs per repo, to keep gc off the hot path. */
const GC_MIN_INTERVAL_MS = 5 * 60 * 1000
const lastGcAt = new Map<string, number>()

/**
 * Reclaim objects from unpinned (evicted / legacy) snapshots. Throttled per
 * repo and run under the repo mutex. `--prune=10.minutes.ago` only removes
 * objects unreachable for >10min, so it can never race a snapshot that was just
 * captured but not yet pinned.
 */
export async function gcRepo(cwd: string): Promise<void> {
  const gd = gitdir(cwd)
  const now = Date.now()
  if (now - (lastGcAt.get(gd) ?? 0) < GC_MIN_INTERVAL_MS) return
  lastGcAt.set(gd, now)

  const release = await mutex.acquire(gd)
  try {
    await exec('git', ['--git-dir', gd, 'gc', '--quiet', '--prune=10.minutes.ago'])
  } catch (err) {
    console.warn('[Rewind] gc failed:', err)
  } finally {
    release()
  }
}
