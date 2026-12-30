import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { gitdir, repoMutex } from './rewind-service.js'

/** One version of a file, stored as a blob in the workspace's snapshot repo. */
export interface FileState {
  blob: string
  /** Git file mode: 100644, 100755 or 120000 (symlink). */
  mode: string
}

/** A file going from one version to another; null = the file does not exist. */
export interface FileChange {
  path: string
  before: FileState | null
  after: FileState | null
}

export interface NetChange extends FileChange {
  /**
   * Someone else rewrote the same lines between two of these changes, so
   * `after` is the last version seen, not purely what these changes add up to.
   */
  tangled: boolean
}

export const sameState = (a: FileState | null, b: FileState | null): boolean =>
  a === b || (!!a && !!b && a.blob === b.blob && a.mode === b.mode)

const SYMLINK = '120000'

interface GitResult {
  code: number
  stdout: Buffer
}

/** Run git, feeding stdin when given. Output is a buffer: file contents may not be text. */
function run(
  args: string[],
  options: { cwd: string; input?: string | Buffer; env?: Record<string, string> },
): Promise<GitResult> {
  return new Promise((resolve, reject) => {
    const child = spawn('git', args, {
      cwd: options.cwd,
      env: options.env ? { ...process.env, ...options.env } : process.env,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'ignore'],
    })
    const out: Buffer[] = []
    child.stdout.on('data', (chunk: Buffer) => out.push(chunk))
    child.on('error', reject)
    child.on('close', (code) => resolve({ code: code ?? -1, stdout: Buffer.concat(out) }))
    // git may exit without reading all of it.
    child.stdin.on('error', () => {})
    child.stdin.end(options.input ?? '')
  })
}

async function git(
  cwd: string,
  args: string[],
  options: { input?: string | Buffer; env?: Record<string, string> } = {},
): Promise<Buffer> {
  const { code, stdout } = await run(
    ['-c', 'core.autocrlf=false', '--git-dir', gitdir(cwd), '--work-tree', cwd, ...args],
    { cwd, ...options },
  )
  if (code !== 0) throw new Error(`git ${args[0]} exited with ${code}`)
  return stdout
}

/** Files that differ between two trees, with both versions of each. */
export async function changesBetween(cwd: string, from: string, to: string): Promise<FileChange[]> {
  if (from === to) return []
  const fields = (await git(cwd, ['diff-tree', '-r', '-z', '--raw', '--no-renames', '--no-abbrev', from, to]))
    .toString('utf-8')
    .split('\0')
  const state = (mode: string, blob: string): FileState | null => (/^0+$/.test(mode) ? null : { blob, mode })
  const changes: FileChange[] = []
  for (let i = 0; i + 1 < fields.length; i += 2) {
    // `:<old mode> <new mode> <old blob> <new blob> <status>`
    const [oldMode, newMode, oldBlob, newBlob] = fields[i].slice(1).split(' ')
    // A nested repository is recorded as a commit, not as content we could restore.
    if (oldMode === '160000' || newMode === '160000') continue
    changes.push({ path: fields[i + 1], before: state(oldMode, oldBlob), after: state(newMode, newBlob) })
  }
  return changes
}

/** Three-way merge of blobs; null when both sides changed the same lines (or it is not text). */
async function mergeBlobs(cwd: string, current: string, base: string, other: string): Promise<string | null> {
  if (current === base) return other
  if (other === base || current === other) return current
  const dir = await fs.mkdtemp(path.join(tmpdir(), 'operon-merge-'))
  try {
    const files = await Promise.all(
      [current, base, other].map(async (blob, index) => {
        const file = path.join(dir, String(index))
        await fs.writeFile(file, await git(cwd, ['cat-file', 'blob', blob]))
        return file
      }),
    )
    const { code, stdout } = await run(['merge-file', '-p', '-q', ...files], { cwd: dir })
    if (code !== 0) return null
    return (await git(cwd, ['hash-object', '-w', '--stdin'], { input: stdout })).toString().trim()
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
}

/** {@link mergeBlobs} for whole files: also settles creation, deletion and mode. */
async function merge(
  cwd: string,
  current: FileState | null,
  base: FileState | null,
  other: FileState | null,
): Promise<{ state: FileState | null } | null> {
  if (sameState(current, base)) return { state: other }
  if (sameState(other, base) || sameState(current, other)) return { state: current }
  if (!current || !base || !other) return null
  if ([current, base, other].some((state) => state.mode === SYMLINK)) return null
  const blob = await mergeBlobs(cwd, current.blob, base.blob, other.blob)
  return blob ? { state: { blob, mode: current.mode === base.mode ? other.mode : current.mode } } : null
}

/**
 * What a series of changes to one file adds up to, leaving out whatever others
 * did to it in between. `changes` are oldest first and all of the same path.
 */
export async function netChange(cwd: string, changes: readonly FileChange[]): Promise<NetChange> {
  const [first, ...rest] = changes
  let after = first.after
  let tangled = false
  for (const change of rest) {
    const merged = await merge(cwd, after, change.before, change.after)
    if (merged) after = merged.state
    else {
      after = change.after
      tangled = true
    }
  }
  return { path: first.path, before: first.before, after, tangled }
}

/** Two trees holding only the given files, before and after, for diffing them. */
export async function treesOf(cwd: string, changes: readonly FileChange[]): Promise<{ before: string; after: string }> {
  const tree = async (side: 'before' | 'after'): Promise<string> => {
    const index = path.join(tmpdir(), `operon-index-${randomUUID()}`)
    const env = { GIT_INDEX_FILE: index }
    try {
      const entries = changes.flatMap((change) => {
        const state = change[side]
        return state ? [`${state.mode} ${state.blob}\t${change.path}\0`] : []
      })
      await git(cwd, ['update-index', '-z', '--index-info'], { input: entries.join(''), env })
      return (await git(cwd, ['write-tree'], { env })).toString().trim()
    } finally {
      await fs.rm(index, { force: true })
    }
  }
  const [before, after] = await Promise.all([tree('before'), tree('after')])
  return { before, after }
}

interface OnDisk {
  state: FileState | null
  /** Changes whenever the file does, for noticing that it did. */
  stamp: string
}

const lstat = (file: string) => fs.lstat(file).catch(() => null)
// Not for a directory: taking a file out of it would look like someone's change.
const stampOf = (stat: Awaited<ReturnType<typeof lstat>>): string =>
  !stat ? '' : stat.isDirectory() ? 'directory' : `${stat.ino}:${stat.size}:${stat.ctimeMs}`

/** The files as they are on disk now, saved into the snapshot repo. In the order given. */
async function onDisk(cwd: string, files: readonly string[]): Promise<OnDisk[]> {
  const stats = await Promise.all(files.map((file) => lstat(path.join(cwd, file))))
  const blobs = new Map<string, string>()
  const save = async (file: string, args: string[], input?: string): Promise<void> => {
    blobs.set(file, (await git(cwd, ['hash-object', '-w', ...args], { input })).toString().trim())
  }
  const listed: string[] = []
  for (const [index, file] of files.entries()) {
    if (stats[index]?.isSymbolicLink()) await save(file, ['--stdin'], await fs.readlink(path.join(cwd, file)))
    else if (!stats[index]?.isFile()) continue
    // Names a line of input can't carry as they are.
    else if (/^"|[\r\n]/.test(file)) await save(file, ['--', file])
    else listed.push(file)
  }
  if (listed.length > 0) {
    const hashed = (await git(cwd, ['hash-object', '-w', '--stdin-paths'], { input: `${listed.join('\n')}\n` }))
      .toString()
      .trim()
      .split('\n')
    if (hashed.length !== listed.length) throw new Error('git hash-object skipped a file')
    for (const [index, file] of listed.entries()) blobs.set(file, hashed[index])
  }
  return files.map((file, index) => {
    const stat = stats[index]
    const blob = blobs.get(file)
    const mode = stat?.isSymbolicLink() ? SYMLINK : stat && stat.mode & 0o100 ? '100755' : '100644'
    return { state: blob ? { blob, mode } : null, stamp: stampOf(stat) }
  })
}

/**
 * Whether git would have to remove something else to put a file here: a
 * directory that has files in it, or a file where a directory has to be.
 */
async function isBlocked(cwd: string, file: string): Promise<boolean> {
  for (let dir = path.posix.dirname(file); dir !== '.'; dir = path.posix.dirname(dir)) {
    const stat = await lstat(path.join(cwd, dir))
    if (stat && !stat.isDirectory()) return true
  }
  const target = path.join(cwd, file)
  if (!(await lstat(target))?.isDirectory()) return false
  return (await fs.readdir(target, { recursive: true, withFileTypes: true })).some((entry) => !entry.isDirectory())
}

/** Put versions of files on disk. */
async function putOnDisk(cwd: string, files: ReadonlyArray<{ path: string; state: FileState }>): Promise<void> {
  if (files.length === 0) return
  // Through git rather than plain writes, so the workspace's own filters
  // (line endings, LFS) apply. A throwaway index leaves the snapshot's alone.
  const index = path.join(tmpdir(), `operon-index-${randomUUID()}`)
  const env = { GIT_INDEX_FILE: index }
  try {
    const entries = files.map((file) => `${file.state.mode} ${file.state.blob}\t${file.path}\0`).join('')
    await git(cwd, ['update-index', '-z', '--index-info'], { input: entries, env })
    await git(cwd, ['checkout-index', '-f', '-z', '--stdin'], {
      input: files.map((file) => `${file.path}\0`).join(''),
      env,
    })
  } finally {
    await fs.rm(index, { force: true })
  }
}

/** Files merged at the same time; each takes a few git processes. */
const MERGES_AT_ONCE = 8

export interface TakeBackResult {
  /** What was written, so taking it back can itself be recorded and undone. */
  changed: FileChange[]
  /** Files left alone: others changed the same lines since, or are writing there now. */
  conflicts: string[]
}

/** What taking one change out of the file on disk comes to. */
interface Planned {
  /** The file as it is now. */
  found: OnDisk
  /** The file without the change; null when others changed the same lines since. */
  merged: { state: FileState | null } | null
}

/** Works out {@link takeBack} without writing anything. In the order given. */
async function plan(cwd: string, changes: readonly FileChange[]): Promise<Planned[]> {
  const found = await onDisk(
    cwd,
    changes.map((change) => change.path),
  )
  const planned: Planned[] = []
  for (let from = 0; from < changes.length; from += MERGES_AT_ONCE) {
    planned.push(
      ...(await Promise.all(
        changes.slice(from, from + MERGES_AT_ONCE).map(async (change, index) => {
          const file = found[from + index]
          return { found: file, merged: await merge(cwd, file.state, change.after, change.before) }
        }),
      )),
    )
  }
  return planned
}

/** For each change, whether it can be taken back: cleanly, only by overwriting others' edits, or it is already gone. */
export async function canTakeBack(
  cwd: string,
  changes: readonly FileChange[],
): Promise<Array<'clean' | 'conflict' | 'gone'>> {
  const release = await repoMutex.acquire(gitdir(cwd))
  try {
    return (await plan(cwd, changes)).map(({ found, merged }) =>
      !merged ? 'conflict' : sameState(found.state, merged.state) ? 'gone' : 'clean',
    )
  } finally {
    release()
  }
}

/**
 * Take changes out of the files on disk, keeping everything else in them.
 *
 * A file that still holds exactly what the change left goes back to `before`.
 * One edited since is merged, as `git revert` would. When the two touch the
 * same lines the file is left as it is and reported, unless `overwrite` says
 * so, for all files or for some.
 *
 * Git is asked about all files at once, so thousands take seconds; only a file
 * that needs merging costs processes of its own.
 */
export async function takeBack(
  cwd: string,
  changes: readonly FileChange[],
  options: { overwrite?: boolean | ReadonlySet<string> } = {},
): Promise<TakeBackResult> {
  const { overwrite = false } = options
  const mayOverwrite = (file: string): boolean => (typeof overwrite === 'boolean' ? overwrite : overwrite.has(file))
  const release = await repoMutex.acquire(gitdir(cwd))
  try {
    const conflicts: string[] = []
    const planned: Array<FileChange & { stamp: string }> = []
    for (const [
      index,
      {
        found: { state: before, stamp },
        merged,
      },
    ] of (await plan(cwd, changes)).entries()) {
      const change = changes[index]
      if (!merged && !mayOverwrite(change.path)) {
        conflicts.push(change.path)
        continue
      }
      const after = merged ? merged.state : change.before
      if (!sameState(before, after)) planned.push({ path: change.path, before, after, stamp })
    }

    // Deletions first: a file may go back to where a directory is now.
    planned.sort((a, b) => Number(!!a.after) - Number(!!b.after))
    const deletions = planned.filter((change) => !change.after)
    const changed: FileChange[] = []
    const writes: Array<{ path: string; state: FileState }> = []
    for (const group of [deletions, planned.slice(deletions.length)]) {
      // Someone may have written to a file while the others were being read.
      const ready = await Promise.all(
        group.map(
          async (change) =>
            stampOf(await lstat(path.join(cwd, change.path))) === change.stamp &&
            !(change.after && (await isBlocked(cwd, change.path))),
        ),
      )
      for (const [index, { path: file, before, after }] of group.entries()) {
        if (!ready[index]) {
          conflicts.push(file)
          continue
        }
        if (after) writes.push({ path: file, state: after })
        else await fs.rm(path.join(cwd, file), { force: true })
        changed.push({ path: file, before, after })
      }
    }
    await putOnDisk(cwd, writes)
    return { changed, conflicts }
  } finally {
    release()
  }
}

/** Keep the file versions a turn recorded from being garbage collected. */
export async function pinStates(cwd: string, ref: string, changes: readonly FileChange[]): Promise<void> {
  const blobs = new Set(
    changes.flatMap(({ before, after }) => [before, after].flatMap((state) => (state ? [state.blob] : []))),
  )
  const release = await repoMutex.acquire(gitdir(cwd))
  try {
    const entries = [...blobs]
      .sort()
      .map((blob) => `100644 blob ${blob}\t${blob}\n`)
      .join('')
    const tree = (await git(cwd, ['mktree'], { input: entries })).toString().trim()
    await git(cwd, ['update-ref', ref, tree])
  } catch (error) {
    console.warn('[Rewind] Failed to pin file versions:', error)
  } finally {
    release()
  }
}
