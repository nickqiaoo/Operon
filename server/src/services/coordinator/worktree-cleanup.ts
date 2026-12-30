import { execFile } from 'node:child_process'
import { realpath, stat } from 'node:fs/promises'
import { isAbsolute, resolve } from 'node:path'
import { promisify } from 'node:util'
import type { Workspace } from '../../types/project.js'

const run = promisify(execFile)

/** Why a failed dispatch's new worktree was kept, or undefined when it was removed. */
export type WorktreeKeptReason =
  | 'repository_missing'
  | 'worktree_missing'
  | 'not_this_worktree'
  | 'branch_switched'
  | 'has_commits'
  | 'branch_moved'
  | 'has_changes'
  | 'in_use'
  | 'unverifiable'
  | 'remove_refused'
  | 'branch_kept'

export interface WorktreeCleanupDeps {
  /** The repository's main checkout. */
  repositoryRoot: string | undefined
  /** Whether any chat still points at the workspace. Asked again right before removal. */
  referenced: () => boolean
  /** Forget the workspace record once its worktree is gone. */
  forget: () => void
}

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await run('git', ['-C', cwd, ...args], {
    maxBuffer: 4 * 1024 * 1024,
    env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
  })
  return stdout
}

async function tryGit(cwd: string, args: string[]): Promise<string | undefined> {
  try {
    return (await git(cwd, args)).trim()
  } catch {
    return undefined
  }
}

async function canonical(path: string) {
  return realpath(path).catch(() => resolve(path))
}

async function gitDir(cwd: string, flag: '--git-common-dir' | '--show-toplevel') {
  const out = await tryGit(cwd, ['rev-parse', flag])
  if (!out) return undefined
  return canonical(isAbsolute(out) ? out : resolve(cwd, out))
}

/**
 * Undo the worktree a dispatch created, only while it is provably untouched:
 * still this repository's worktree at its recorded path, still on its own
 * branch, HEAD and branch tip both at the base it was cut from, no tracked,
 * untracked or ignored file, and no chat using it. Anything unexpected keeps
 * it. Git deletes ignored files on `worktree remove`, hence `--ignored`. The
 * branch goes only through `update-ref -d <ref> <base>`, which refuses if the
 * branch moved in the meantime; never `branch -D`.
 */
export async function removeUntouchedWorktree(
  ws: Workspace,
  base: string,
  deps: WorktreeCleanupDeps,
): Promise<WorktreeKeptReason | undefined> {
  const root = deps.repositoryRoot
  if (!root) return 'repository_missing'
  const isDirectory = await stat(ws.worktreePath).then(
    (s) => s.isDirectory(),
    () => false,
  )
  if (!isDirectory) return 'worktree_missing'
  if (!/^[0-9a-f]{40,64}$/.test(base)) return 'unverifiable'
  const branchRef = 'refs/heads/' + ws.branchName
  if (!ws.branchName || (await tryGit(root, ['check-ref-format', branchRef])) === undefined) return 'unverifiable'

  const [mainCommon, ownCommon, top, path] = await Promise.all([
    gitDir(root, '--git-common-dir'),
    gitDir(ws.worktreePath, '--git-common-dir'),
    gitDir(ws.worktreePath, '--show-toplevel'),
    canonical(ws.worktreePath),
  ])
  if (!mainCommon || !ownCommon || !top) return 'unverifiable'
  if (mainCommon !== ownCommon || top !== path) return 'not_this_worktree'

  const verify = async (): Promise<WorktreeKeptReason | undefined> => {
    const current = await tryGit(ws.worktreePath, ['symbolic-ref', '--quiet', 'HEAD'])
    if (current !== branchRef) return 'branch_switched'
    const head = await tryGit(ws.worktreePath, ['rev-parse', '--verify', 'HEAD'])
    if (!head) return 'unverifiable'
    if (head !== base) return 'has_commits'
    const tip = await tryGit(root, ['rev-parse', '--verify', '--quiet', branchRef])
    if (tip !== base) return 'branch_moved'
    const status = await tryGit(ws.worktreePath, ['status', '--porcelain=v1', '--ignored', '--untracked-files=all'])
    if (status === undefined) return 'unverifiable'
    if (status) return 'has_changes'
    if (deps.referenced()) return 'in_use'
  }
  const first = await verify()
  if (first) return first
  // Checked once more, as close to the removal as possible.
  const second = await verify()
  if (second) return second

  // No --force: Git refuses a worktree that gained tracked or untracked changes after the check.
  try {
    await git(root, ['worktree', 'remove', ws.worktreePath])
  } catch {
    return 'remove_refused'
  }
  deps.forget()
  try {
    await git(root, ['update-ref', '-d', branchRef, base])
  } catch {
    return 'branch_kept'
  }
}
