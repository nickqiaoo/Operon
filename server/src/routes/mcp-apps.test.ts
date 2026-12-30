import { createHash, randomUUID } from 'node:crypto'
import { symlink } from 'node:fs/promises'
import { expect, it } from 'vitest'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mcpAppRoutes } from './mcp-apps.js'
import { isBuiltinCanvasTarget } from '../services/operon-runtime/builtin-canvas.js'
import type { Workspace } from '../types/project.js'

it('binds reads and writes to the workspace in storage', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workspace-file-'))
  const app = mcpAppRoutes({ getWorkspace: (id) => (id === 1 ? ({ worktreePath: root } as Workspace) : null) })
  const post = (action: string, body: object) =>
    app.request('/workspace-file/' + action, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
  try {
    await writeFile(join(root, 'a.drawio'), 'old')
    for (const action of ['read', 'write']) {
      for (const fields of [{ root: '/', path: 'a.drawio' }, { path: '/a.drawio' }, { path: '../outside' }]) {
        expect((await post(action, { workspaceId: 1, ...fields, text: 'new' })).status).toBe(400)
      }
    }
    expect((await post('read', { workspaceId: 2, path: 'a.drawio' })).status).toBe(404)
    const read = await post('read', { workspaceId: 1, path: 'a.drawio' })
    expect(await read.json()).toMatchObject({ text: 'old' })
    expect((await post('write', { workspaceId: 1, path: 'a.drawio', text: 'new' })).status).toBe(200)
    expect(await readFile(join(root, 'a.drawio'), 'utf8')).toBe('new')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('opens a file outside every workspace by its absolute path, held to its folder', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'loose-file-'))
  const secret = await mkdtemp(join(tmpdir(), 'loose-secret-'))
  const app = mcpAppRoutes({ getWorkspace: () => null })
  const post = (action: string, body: object) =>
    app.request('/workspace-file/' + action, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
  try {
    const path = join(dir, 'a.drawio')
    await writeFile(path, 'old')
    expect(await (await post('read', { path })).json()).toMatchObject({ text: 'old', writable: true })
    expect((await post('write', { path, text: 'new' })).status).toBe(200)
    expect(await readFile(path, 'utf8')).toBe('new')
    for (const other of ['a.drawio', dir + '/../x.drawio'])
      expect((await post('read', { path: other })).status).toBe(400)
    await writeFile(join(secret, 'b.drawio'), 'private')
    await symlink(join(secret, 'b.drawio'), join(dir, 'link.drawio'))
    expect((await post('read', { path: join(dir, 'link.drawio') })).status).toBe(502)
  } finally {
    await Promise.all([dir, secret].map((path) => rm(path, { recursive: true, force: true })))
  }
})

it('binds watches to the SSE lifetime and exposes only workspace file metadata', async () => {
  const root = await mkdtemp(join(tmpdir(), 'watch-route-'))
  const outside = await mkdtemp(join(tmpdir(), 'watch-outside-'))
  const router = mcpAppRoutes({ getWorkspace: (id) => (id === 1 ? ({ worktreePath: root } as Workspace) : null) })
  const post = (action: string, data: object) =>
    router.request('/workspace-file/' + action, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(data),
    })
  const stream = await router.request('/workspace-file/watch-events')
  const reader = stream.body!.getReader()
  const frame = async () => JSON.parse(new TextDecoder().decode((await reader.read()).value).replace(/^data: /, ''))
  try {
    const { connectionId } = await frame()
    const key = { connectionId, watchId: randomUUID() }
    const location = { workspaceId: 1, path: 'a.drawio' }
    const subscribe = (fields: object) => post('watch', { ...location, ...key, ...fields })
    for (const path of ['/etc/a', '../escape', 'C:\\outside', 'C:other', 'missing/diagram', 'link', 'dangling']) {
      if (path === 'link') await symlink(outside, join(root, path))
      if (path === 'dangling') await symlink(join(outside, 'absent'), join(root, path))
      expect((await subscribe({ path })).status).toBe(400)
    }
    expect((await subscribe({ root: '/' })).status).toBe(400)
    expect((await subscribe({ workspaceId: 2 })).status).toBe(404)
    expect((await post('stat', location)).status).toBe(200)
    expect(await (await post('stat', location)).json()).toEqual({ exists: false, etag: null, writable: false })
    expect((await subscribe({})).status).toBe(200)
    expect((await subscribe({})).status).toBe(409)
    await writeFile(join(root, location.path), 'secret content')
    expect(await frame()).toEqual({ watchId: key.watchId, path: location.path })
    const etag = createHash('sha256').update('secret content').digest('hex')
    expect(await (await post('read', location)).json()).toMatchObject({ etag })
    expect(await (await post('stat', location)).json()).toEqual({ exists: true, writable: true, etag })
    await reader.cancel()
    expect((await subscribe({ watchId: randomUUID() })).status).toBe(409)
  } finally {
    await reader.cancel()
    await Promise.all([root, outside].map((path) => rm(path, { recursive: true, force: true })))
  }
})

it('recognizes only the builtin canvas loopback URL in isBuiltinCanvasTarget', () => {
  expect(
    isBuiltinCanvasTarget({
      transport: 'http',
      url: 'http://127.0.0.1:3100/api/canvas-workflow-mcp',
    }),
  ).toBe(true)
  expect(
    isBuiltinCanvasTarget({
      transport: 'http',
      url: 'https://example.com/api/canvas-workflow-mcp',
    }),
  ).toBe(false)
  expect(
    isBuiltinCanvasTarget({
      transport: 'http',
      url: 'http://127.0.0.1:3100/api/other',
    }),
  ).toBe(false)
  expect(
    isBuiltinCanvasTarget({
      transport: 'stdio',
      command: 'node',
    }),
  ).toBe(false)
})
