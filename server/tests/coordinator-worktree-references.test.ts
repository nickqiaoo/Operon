import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { SqliteStorage } from '../src/storage/sqlite.js'
import { discardUnusedWorktree } from '../src/services/coordinator/service.js'
import type { Workspace } from '../src/types/project.js'

// Real temp git repository and real SQLite store: the failed-dispatch cleanup must keep a
// worktree that something other than a chat still points at.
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
let storage: SqliteStorage
let projectId: number
let ws: Workspace
let base: string

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'wt-refs-')))
  const root = join(dir, 'repo')
  execFileSync('git', ['init', '-q', '-b', 'main', root], { env })
  git(root, 'commit', '-q', '--allow-empty', '-m', 'init')
  base = git(root, 'rev-parse', 'HEAD')
  const path = join(dir, 'wt')
  git(root, 'worktree', 'add', '-q', '-b', 'thread-1', path, base)
  storage = new SqliteStorage(join(dir, 'test.db'))
  projectId = storage.createProject({ name: 'repo', rootPath: root }).id
  ws = storage.createWorkspace(projectId, { name: 'thread-1', branchName: 'thread-1', worktreePath: path })
})

afterEach(() => {
  storage.close()
  rmSync(dir, { recursive: true, force: true })
})

function expectKept() {
  expect(existsSync(ws.worktreePath)).toBe(true)
  expect(storage.getWorkspace(ws.id)).not.toBeNull()
  expect(git(join(dir, 'repo'), 'rev-parse', 'refs/heads/thread-1')).toBe(base)
}

describe('discardUnusedWorktree references', () => {
  it('keeps a worktree, its record and branch when a task points at it and no chat does', async () => {
    const task = storage.taskCreate({ projectId, title: 'Build' })
    storage.taskUpdate(task.id, { workspaceId: ws.id })
    expect(storage.getDatabase().prepare('SELECT count(*) n FROM chats WHERE workspace_id=?').get(ws.id)).toEqual({
      n: 0,
    })
    expect(await discardUnusedWorktree(storage.coordinators, ws, base)).toBe('in_use')
    expectKept()
  })

  it('keeps it for a finished task too', async () => {
    const task = storage.taskCreate({ projectId, title: 'Build' })
    storage.taskUpdate(task.id, { workspaceId: ws.id, status: 'done' })
    expect(await discardUnusedWorktree(storage.coordinators, ws, base)).toBe('in_use')
    expectKept()
  })

  it('keeps it for a scheduled job, even a disabled one', async () => {
    const now = Date.now()
    storage.upsertCronjob({
      id: 0,
      name: 'nightly',
      enabled: false,
      taskType: 'chat',
      workspaceId: ws.id,
      providerId: 'codex',
      prompt: 'p',
      schedule: { type: 'daily', time: '09:00', days: [1] },
      createdAt: now,
      updatedAt: now,
    })
    expect(await discardUnusedWorktree(storage.coordinators, ws, base)).toBe('in_use')
    expectKept()
  })

  it('keeps it for a canvas workflow', async () => {
    storage.createCanvasWorkflow({ name: 'flow', workspaceId: ws.id, nodes: [], edges: [] })
    expect(await discardUnusedWorktree(storage.coordinators, ws, base)).toBe('in_use')
    expectKept()
  })

  it('still keeps it for a chat', async () => {
    storage.createChat({ tp: 'chat', title: 'c', workspaceId: ws.id, updatedAt: Date.now() })
    expect(await discardUnusedWorktree(storage.coordinators, ws, base)).toBe('in_use')
    expectKept()
  })

  it('ignores history-only notifications and removes an otherwise unused worktree', async () => {
    storage
      .getDatabase()
      .prepare(
        `INSERT INTO notifications (kind,severity,workspace_id,title,source_key,created_at,updated_at)
      VALUES ('chat_complete','info',?,'done','chat:1',0,0)`,
      )
      .run(ws.id)
    expect(await discardUnusedWorktree(storage.coordinators, ws, base)).toBeUndefined()
    expect(existsSync(ws.worktreePath)).toBe(false)
    expect(storage.getWorkspace(ws.id)).toBeNull()
    expect(git(join(dir, 'repo'), 'branch', '--list', 'thread-1')).toBe('')
  })
})
