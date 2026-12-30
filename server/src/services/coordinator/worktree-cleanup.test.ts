import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Workspace } from '../../types/project.js'
import { removeUntouchedWorktree } from './worktree-cleanup.js'

const env = {
  ...process.env,
  GIT_AUTHOR_NAME: 't',
  GIT_AUTHOR_EMAIL: 't@example.invalid',
  GIT_COMMITTER_NAME: 't',
  GIT_COMMITTER_EMAIL: 't@example.invalid',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
}
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-C', cwd, ...args], { env, encoding: 'utf8' }).trim()

let dir: string
let root: string
let base: string
let ws: Workspace
let forget: ReturnType<typeof vi.fn>
let referenced = false

const deps = () => ({ repositoryRoot: root, referenced: () => referenced, forget })
const branchExists = (name: string) => git(root, 'branch', '--list', name) !== ''

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'wt-cleanup-')))
  root = join(dir, 'repo')
  execFileSync('git', ['init', '-q', '-b', 'main', root], { env })
  writeFileSync(join(root, '.gitignore'), 'local.env\n')
  writeFileSync(join(root, 'a.txt'), 'a\n')
  git(root, 'add', '.')
  git(root, 'commit', '-qm', 'init')
  base = git(root, 'rev-parse', 'HEAD')
  const path = join(dir, 'wt')
  git(root, 'worktree', 'add', '-q', '-b', 'thread-1', path, base)
  ws = { id: 9, projectId: 1, branchName: 'thread-1', worktreePath: path } as Workspace
  forget = vi.fn()
  referenced = false
})

afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe('removeUntouchedWorktree', () => {
  it('removes an untouched worktree and its branch, then forgets the record', async () => {
    expect(await removeUntouchedWorktree(ws, base, deps())).toBeUndefined()
    expect(existsSync(ws.worktreePath)).toBe(false)
    expect(branchExists('thread-1')).toBe(false)
    expect(forget).toHaveBeenCalledTimes(1)
  })

  it('keeps a worktree holding only an ignored local file', async () => {
    writeFileSync(join(ws.worktreePath, 'local.env'), 'SECRET=1\n')
    expect(await removeUntouchedWorktree(ws, base, deps())).toBe('has_changes')
    expect(existsSync(join(ws.worktreePath, 'local.env'))).toBe(true)
    expect(branchExists('thread-1')).toBe(true)
    expect(forget).not.toHaveBeenCalled()
  })

  it('keeps untracked and modified files', async () => {
    writeFileSync(join(ws.worktreePath, 'new.txt'), 'n\n')
    expect(await removeUntouchedWorktree(ws, base, deps())).toBe('has_changes')
    rmSync(join(ws.worktreePath, 'new.txt'))
    writeFileSync(join(ws.worktreePath, 'a.txt'), 'changed\n')
    expect(await removeUntouchedWorktree(ws, base, deps())).toBe('has_changes')
    expect(branchExists('thread-1')).toBe(true)
  })

  it('keeps the user’s commit after they switch the worktree to another branch at the base', async () => {
    writeFileSync(join(ws.worktreePath, 'work.txt'), 'w\n')
    git(ws.worktreePath, 'add', '.')
    git(ws.worktreePath, 'commit', '-qm', 'user work')
    const work = git(ws.worktreePath, 'rev-parse', 'HEAD')
    git(ws.worktreePath, 'switch', '-q', '-c', 'other', base)
    expect(await removeUntouchedWorktree(ws, base, deps())).toBe('branch_switched')
    expect(git(root, 'rev-parse', 'refs/heads/thread-1')).toBe(work)
    expect(existsSync(ws.worktreePath)).toBe(true)
  })

  it('keeps a branch whose tip moved even while HEAD is detached at the base', async () => {
    git(ws.worktreePath, 'commit', '-q', '--allow-empty', '-m', 'moved')
    git(ws.worktreePath, 'switch', '-q', '--detach', base)
    expect(await removeUntouchedWorktree(ws, base, deps())).toBe('branch_switched')
    git(ws.worktreePath, 'switch', '-q', 'thread-1')
    expect(await removeUntouchedWorktree(ws, base, deps())).toBe('has_commits')
    expect(branchExists('thread-1')).toBe(true)
  })

  it('deletes the branch only at the base it checked: a branch moved during removal is kept', async () => {
    const elsewhere = git(root, 'commit-tree', git(root, 'rev-parse', 'HEAD^{tree}'), '-p', base, '-m', 'racing commit')
    // The record is forgotten between removing the worktree and deleting the branch; move the branch there.
    const racing = {
      ...deps(),
      forget: vi.fn(() => {
        git(root, 'update-ref', 'refs/heads/thread-1', elsewhere)
      }),
    }
    expect(await removeUntouchedWorktree(ws, base, racing)).toBe('branch_kept')
    expect(git(root, 'rev-parse', 'refs/heads/thread-1')).toBe(elsewhere)
  })

  it('keeps a worktree a chat started using, checked again right before removal', async () => {
    let asks = 0
    const late = { ...deps(), referenced: () => ++asks > 1 }
    expect(await removeUntouchedWorktree(ws, base, late)).toBe('in_use')
    expect(asks).toBe(2)
    expect(existsSync(ws.worktreePath)).toBe(true)
  })

  it('keeps anything that is not this repository’s worktree at the recorded path', async () => {
    const other = join(dir, 'other')
    execFileSync('git', ['init', '-q', '-b', 'thread-1', other], { env })
    git(other, 'commit', '-q', '--allow-empty', '-m', 'x')
    expect(await removeUntouchedWorktree({ ...ws, worktreePath: other }, base, deps())).toBe('not_this_worktree')
    expect(await removeUntouchedWorktree(ws, base, { ...deps(), repositoryRoot: undefined })).toBe('repository_missing')
    expect(await removeUntouchedWorktree({ ...ws, worktreePath: join(dir, 'gone') }, base, deps())).toBe(
      'worktree_missing',
    )
    expect(await removeUntouchedWorktree(ws, 'not-a-sha', deps())).toBe('unverifiable')
    expect(existsSync(other)).toBe(true)
    expect(forget).not.toHaveBeenCalled()
  })
})
