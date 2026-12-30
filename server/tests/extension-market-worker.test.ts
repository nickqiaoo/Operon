import { describe, expect, it, vi } from 'vitest'
import worker from '../../cloudflare/extension-market/src/index'

const request = (path: string, method = 'GET') =>
  new Request(`https://extensions.operon.chatcode.top${path}`, { method })
function environment() {
  return {
    ASSETS: { fetch: vi.fn(async () => new Response('missing', { status: 404 })) },
    BUCKET: {
      get: vi.fn(async () => ({ body: new Blob(['zip']).stream(), size: 3 })),
      head: vi.fn(async () => ({ size: 3 })),
    },
  }
}
describe('unified extension market', () => {
  it('serves the app catalog at its namespaced static path', async () => {
    const env = environment()
    env.ASSETS.fetch.mockResolvedValue(Response.json({ extensions: [] }))
    const req = request('/apps/index.json')
    const result = await worker.fetch(req, env)
    expect(await result.json()).toEqual({ extensions: [] })
    expect(env.ASSETS.fetch).toHaveBeenCalledWith(req)
    expect(env.BUCKET.get).not.toHaveBeenCalled()
  })
  it('serves large archives from R2 and supports HEAD', async () => {
    const env = environment()
    expect(await (await worker.fetch(request('/apps/example.zip'), env)).text()).toBe('zip')
    expect(env.BUCKET.get).toHaveBeenCalledWith('example.zip')
    const head = await worker.fetch(request('/apps/example.zip', 'HEAD'), env)
    expect(head.headers.get('Content-Length')).toBe('3')
    expect(await head.text()).toBe('')
  })
  it('rejects nested app paths without accessing storage', async () => {
    const env = environment()
    expect((await worker.fetch(request('/apps/nested/file.zip'), env)).status).toBe(404)
    expect(env.ASSETS.fetch).not.toHaveBeenCalled()
  })
  it('preserves the framework catalog endpoint', async () => {
    const env = environment()
    env.ASSETS.fetch.mockResolvedValue(Response.json({ schemaVersion: 1, extensions: [] }))
    expect(await (await worker.fetch(request('/v1/extensions'), env)).json()).toEqual({
      schemaVersion: 1,
      extensions: [],
    })
  })
})
