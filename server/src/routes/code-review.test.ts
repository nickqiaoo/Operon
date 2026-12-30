import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import type { ReviewChat } from '@shared/code-review'
import { GithubError, StalePullError } from '../services/code-review/gh.js'
import type * as Pulls from '../services/code-review/pulls.js'
import type { PullReader } from '../services/code-review/reader.js'
import { CODE_REVIEW_TOOLS, resolveReviewMcp } from '../services/mcp-config.js'
import { operonMcpApprovals } from '../services/mcp-approval.js'
import { SqliteStorage } from '../storage/sqlite.js'

const pulls = vi.hoisted(() => ({ readPull: vi.fn(), writePull: vi.fn(), listPulls: vi.fn() }))
vi.mock('../services/code-review/pulls.js', async (original) => ({ ...(await original<typeof Pulls>()), ...pulls }))
const { codeReviewRoutes } = await import('./code-review.js')
const { buildCodeReviewMcpServer } = await import('./code-review-mcp.js')

const url = 'https://github.com/a/b/pull/1'
const head = 'a'.repeat(40)

describe('/api/code-review', () => {
  let storage: SqliteStorage
  let app: ReturnType<typeof codeReviewRoutes>
  const post = (path: string, body: unknown) => app.request(path, { method: 'POST', body: JSON.stringify(body) })
  beforeEach(() => {
    vi.resetAllMocks()
    storage = new SqliteStorage(':memory:')
    app = codeReviewRoutes(storage)
  })
  afterEach(() => {
    storage.getDatabase().close()
  })

  it('reads a pull request by any of its links', async () => {
    pulls.readPull.mockResolvedValue({ title: 'T' })
    expect(await (await app.request(`/pull?url=${encodeURIComponent(`${url}/files#r1`)}`)).json()).toEqual({
      title: 'T',
    })
    expect(pulls.readPull).toHaveBeenCalledWith(url)
    expect((await app.request('/pull?url=https://example.com')).status).toBe(400)
  })

  it("says what went wrong without looking like this server's own 401", async () => {
    pulls.readPull
      .mockRejectedValueOnce(new GithubError('Bad credentials', 401))
      .mockRejectedValueOnce(new GithubError('Not Found', 404))
      .mockRejectedValueOnce(new StalePullError('New commits'))
    const answers = []
    for (let i = 0; i < 3; i++) {
      const res = await app.request(`/pull?url=${url}`)
      answers.push([res.status, ((await res.json()) as { code: string }).code])
    }
    expect(answers).toEqual([
      [502, 'signed-out'],
      [404, 'not-found'],
      [409, 'stale'],
    ])
  })

  it('passes on only writes that are whole', async () => {
    expect((await post('/write', { action: 'merge', url, head, method: 'squash' })).status).toBe(200)
    expect(pulls.writePull).toHaveBeenCalledWith({ action: 'merge', url, head, method: 'squash' })
    pulls.writePull.mockClear()
    for (const bad of [
      { action: 'merge', url, method: 'squash' },
      { action: 'merge', url, head: 'main', method: 'squash' },
      { action: 'comment', url, body: '  ' },
      { action: 'request-review', url, login: 'a/../b' },
      { action: 'delete', url },
      {
        action: 'review',
        url,
        head,
        event: 'COMMENT',
        body: '',
        comments: [{ path: '../x', line: 1, side: 'RIGHT', body: 'x' }],
      },
    ])
      expect((await post('/write', bad)).status).toBe(400)
    expect(pulls.writePull).not.toHaveBeenCalled()
  })

  it('opens one conversation per pull request and deletes no other kind', async () => {
    const chat = (await (await post('/chats', { url, title: 'T', providerId: 'codex' })).json()) as ReviewChat
    expect(await (await post('/chats', { url: `${url}/files`, title: 'T', providerId: 'codex' })).json()).toEqual(chat)
    const mine = storage.createChat({ tp: 'chat', title: 'Mine', updatedAt: 1 })
    expect((await app.request(`/chats/${mine}`, { method: 'DELETE' })).status).toBe(404)
    expect((await app.request(`/chats/${chat.chatId}`, { method: 'DELETE' })).status).toBe(200)
    expect(await (await app.request('/chats')).json()).toEqual({ chats: [] })
    expect(storage.getChatMeta(mine)).toBeDefined()
  })
})

describe('the code_review tools', () => {
  async function connect(reader?: Partial<PullReader>) {
    const [serverSide, clientSide] = InMemoryTransport.createLinkedPair()
    const client = new Client({ name: 'test', version: '1' })
    await buildCodeReviewMcpServer(reader as PullReader | undefined).connect(serverSide)
    await client.connect(clientSide)
    return client
  }
  const text = (result: Awaited<ReturnType<Client['callTool']>>) => (result.content as { text: string }[])[0].text

  it('only read', async () => {
    const { tools } = await (await connect()).listTools()
    expect(tools.map((tool) => tool.name).sort()).toEqual([...CODE_REVIEW_TOOLS].sort())
    expect(tools.every((tool) => tool.annotations?.readOnlyHint)).toBe(true)
  })

  it('answer nothing outside a review', async () => {
    const result = await (await connect()).callTool({ name: 'pull_request', arguments: {} })
    expect(result.isError).toBe(true)
  })

  it('check their arguments', async () => {
    const read = vi.fn(async () => 'text')
    const client = await connect({ read })
    expect(text(await client.callTool({ name: 'read_file', arguments: { path: './a.ts' } }))).toBe('text')
    expect(read).toHaveBeenCalledWith('a.ts', 'new', 1, undefined)
    expect((await client.callTool({ name: 'read_file', arguments: { path: '../a.ts' } })).isError).toBe(true)
    expect((await client.callTool({ name: 'constructor', arguments: {} })).isError).toBe(true)
    expect(read).toHaveBeenCalledTimes(1)
  })

  it('are all a review gets, and run without asking', () => {
    const mounts = resolveReviewMcp('claude-code', 7)!
    expect(Object.keys(mounts.servers)).toEqual(['code_review'])
    expect(JSON.stringify(mounts.servers)).toContain('chatId=7')
    expect(JSON.stringify(resolveReviewMcp('opencode', 7)!.servers)).not.toContain('chatId=7')
    expect(operonMcpApprovals('claude-code', mounts)).toEqual([
      { server: 'code_review', tools: [...CODE_REVIEW_TOOLS] },
    ])
  })
})
