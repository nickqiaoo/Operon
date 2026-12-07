import type { AppBridge } from '@modelcontextprotocol/ext-apps/app-bridge'
import { expect, it, vi } from 'vitest'
import { bindFile } from './file-bridge'

const mocks = vi.hoisted(() => ({
  transport: { baseUrl: async () => '/relay/remote', authHeaders: () => ({}) },
  request: vi.fn(),
  stream: vi.fn(),
  close: vi.fn(),
  read: vi.fn(),
  stat: vi.fn(),
  write: vi.fn(),
}))
vi.mock('@/lib/api-client', () => ({
  requestVia: mocks.request,
  transportFor: (id: string) => {
    expect(id).toBe('remote')
    return mocks.transport
  },
}))
vi.mock('@/lib/sse', () => ({ subscribeSse: mocks.stream }))
vi.mock('@/lib/mcp-app-queries', () => ({
  readAppFile: mocks.read,
  statAppFile: mocks.stat,
  writeAppFile: mocks.write,
}))

it('shares the remote stream, suppresses a slow self-write, and reconciles once on reconnect', async () => {
  mocks.request.mockResolvedValue({})
  mocks.stream.mockReturnValue({ close: mocks.close })
  mocks.read.mockResolvedValue({ etag: 'initial', writable: true, text: 'original' })
  mocks.stat.mockResolvedValue({ etag: 'initial', writable: true, exists: true })
  const make = (path: string) => {
    const handlers = new Map<string, (request: { params: { uri: string; text?: string } }) => Promise<unknown>>()
    const send = vi.fn()
    const host = {
      onreadresource: undefined as undefined | ((params: { uri: string }) => Promise<unknown>),
      transport: { send },
      setRequestHandler: (schema: { shape: { method: { value: string } } }, fn: Parameters<typeof handlers.set>[1]) =>
        handlers.set(schema.shape.method.value, fn),
    }
    const file = { uri: 'file:' + path, workspaceId: 1, relativePath: path, path, root: '/dir', nodeId: 'remote' }
    const close = bindFile(host as unknown as AppBridge, file)
    return {
      send,
      close,
      read: () => host.onreadresource!({ uri: file.uri }),
      run: (method: string) => handlers.get(method)!({ params: { uri: file.uri, text: 'saved' } }),
    }
  }
  const a = make('a'),
    b = make('b')
  await Promise.all([a.read(), b.read()])
  const initial = [a.run('resources/subscribe'), b.run('resources/subscribe')]
  expect(mocks.stream).toHaveBeenCalledOnce()
  const stream = mocks.stream.mock.calls[0][0]
  expect(await stream.url()).toBe('/relay/remote/mcp-apps/workspace-file/watch-events')
  stream.onEvent({ connectionId: 'first' })
  await Promise.all(initial)
  await vi.waitFor(() => expect(mocks.stat).toHaveBeenCalledTimes(2))
  const id = JSON.parse(mocks.request.mock.calls[0][2].body).watchId
  await b.run('resources/unsubscribe')
  expect(mocks.close).not.toHaveBeenCalled()
  let finish!: () => void
  mocks.write.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = () => resolve({ outcome: 'saved', etag: 'own' })
      }),
  )
  const saving = a.run('openai/resources/write')
  await vi.waitFor(() => expect(mocks.write).toHaveBeenCalledOnce())
  mocks.stat.mockResolvedValue({ etag: 'own', writable: true, exists: true })
  stream.onEvent({ watchId: id, path: 'a' })
  finish()
  await saving
  await vi.waitFor(() => expect(mocks.stat).toHaveBeenCalledTimes(3))
  expect(a.send).not.toHaveBeenCalled()
  stream.onError()
  mocks.stat.mockResolvedValue({ etag: 'external', writable: true, exists: true })
  stream.onEvent({ connectionId: 'second' })
  await vi.waitFor(() => expect(a.send).toHaveBeenCalledOnce())
  expect(mocks.stat).toHaveBeenCalledTimes(4)
  expect(a.send.mock.calls[0][0]).toMatchObject({
    method: 'notifications/resources/updated',
    params: { uri: 'file:a' },
  })
  a.close()
  stream.onEvent({ watchId: id, path: 'a' })
  expect(mocks.close).toHaveBeenCalledOnce()
  expect(mocks.read).toHaveBeenCalledTimes(2)
})
