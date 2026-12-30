import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { UIMessage } from 'ai'
import type { LogicalProject, WorkItem } from '@shared/coordinators'
import { makeTestApp, registerFakeScript, type TestApp } from './helpers/make-app.js'
import { getSessionManager, shutdown } from '../src/services/ai/state.js'
import { isChatTurnBusy } from '../src/services/ai/chat-turn-lifecycle.js'
import { memoryFile } from '../src/services/coordinator/project-memory.js'
import { createPullPoller } from '../src/services/coordinator/pull-monitor.js'
import { defaultPullPolicy, type PullDetails } from '@shared/project-delivery'
import { extractDelivery, recordDelivery } from '../src/services/coordinator/delivery.js'
import { coordinatorDirectory, coordinatorRoot } from '../src/services/coordinator/runtime.js'
import { delegationRoutes } from '../src/routes/delegations.js'
import { DelegationHost } from '../src/services/delegation-host.js'
import { delegationTunnelToken } from '../src/services/delegation-tunnel.js'
import { DELEGATION_SOURCE_HEADER, DELEGATION_TUNNEL_HEADER, REMOTE_TUNNEL_HEADER } from '@shared/e2ee/protocol'
import * as git from '../src/services/git.js'
import { prepareBranchForPr } from '../src/services/integrations/github-pr.js'
import * as gh from '../src/services/integrations/gh-cli.js'
import { coordinatorLifecycle } from '../src/services/coordinator/lifecycle.js'

vi.mock('../src/services/local-identity.js', async (original) => ({
  ...(await original<typeof import('../src/services/local-identity.js')>()),
  selfNodeId: () => 'studio',
}))
vi.mock('../src/services/integrations/github-pr.js', async (original) => ({
  ...(await original<typeof import('../src/services/integrations/github-pr.js')>()),
  prepareBranchForPr: vi.fn(),
}))
vi.mock('../src/services/integrations/gh-cli.js', async (original) => ({
  ...(await original<typeof import('../src/services/integrations/gh-cli.js')>()),
  githubViewer: vi.fn(),
  getGhStatus: vi.fn(),
  ghPrCreate: vi.fn(),
  readProjectPull: vi.fn(),
  mergeProjectPull: vi.fn(),
  projectPullDiff: vi.fn(),
}))

let app: TestApp
let home: string
let parent: number
let projectId: string
let edit: (() => void) | undefined
const provider = { providerId: 'fake', model: 'fake-1' }
const url = 'https://github.com/org/repo/pull/12'
const post = (path: string, body: object) =>
  app.request('/api/' + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
const message = (text: string): UIMessage => ({ id: randomUUID(), role: 'assistant', parts: [{ type: 'text', text }] })
const work = async () =>
  ((await (await app.request('/api/coordinators/' + parent + '/work')).json()) as { items: WorkItem[] }).items

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'delivery-'))
  vi.stubEnv('OPERON_HOME', home)
  app = await makeTestApp()
  coordinatorLifecycle(app.storage.coordinators).stop('pull-monitor')
  registerFakeScript('delivery', async function* () {
    yield { type: 'start' }
    if (edit) {
      const call = {
        toolCallId: 'write',
        toolName: 'Write',
        input: { file_path: 'release.txt' },
        dynamic: true as const,
      }
      yield { type: 'tool-call', ...call }
      edit()
      yield { type: 'tool-result', ...call, output: 'Written' }
    }
    yield { type: 'text-start', id: 'text' }
    yield { type: 'text-delta', id: 'text', text: 'Updated the documentation.' }
    yield { type: 'text-end', id: 'text' }
    yield { type: 'finish', finishReason: 'stop', totalUsage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 } }
  })
  const project: LogicalProject = await (
    await post('logical-projects', { name: 'Test', logicalProjectId: randomUUID(), ...provider })
  ).json()
  parent = project.coordinatorRef.chatId
  projectId = project.logicalProjectId
  edit = undefined
})
afterEach(async () => {
  await shutdown()
  app?.cleanup()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  vi.resetAllMocks()
  rmSync(home, { recursive: true, force: true })
})

async function start(place: object = { kind: 'root', nodeId: 'studio', coordinatorChatId: parent }) {
  const response = await post('coordinators/' + parent + '/dispatch', {
    operationId: randomUUID(),
    prompt: 'Document this change',
    worktree: 'shared',
    place,
    assignee: { kind: 'provider', ...provider },
  })
  expect(response.status).toBe(201)
  await vi.waitFor(async () => expect((await work())[0]?.summary).toBe('Updated the documentation.'))
  const item = (await work())[0]
  await vi.waitFor(() => expect(isChatTurnBusy(item.chat.chatId)).toBe(false))
  return item
}

it('gives a local thread the memory index and folder, never the file bodies', async () => {
  const directory = coordinatorDirectory({ kind: 'project', logicalProjectId: projectId })
  writeFileSync(join(directory, 'memory.md'), '- [Deploy](project_deploy.md) — staging comes first\n')
  writeFileSync(
    join(directory, 'project_deploy.md'),
    '---\nname: deploy\ndescription: staging first\ntype: project\n---\nUse staging first\n',
  )
  const item = await start()
  const instructions = getSessionManager().get(item.chat.chatId)?.params.instructions
  expect(instructions).toContain('- [Deploy](project_deploy.md) — staging comes first')
  expect(instructions).toContain(directory)
  expect(instructions).not.toContain('Use staging first')
  const read = memoryFile(directory, 'project_deploy')
  memoryFile(directory, 'project_deploy', { revision: read.revision, text: 'Use preview first' })
  expect(() => memoryFile(directory, 'project_deploy', { revision: read.revision, text: 'Conflict' })).toThrow()
  expect(memoryFile(directory, 'project_deploy').text).toBe('Use preview first')
  expect(() => memoryFile(directory, '../soul')).toThrow()
  expect(() => memoryFile(directory, 'deploy')).toThrow()
  const latest = memoryFile(directory, 'project_deploy')
  expect(memoryFile(directory, 'project_deploy', { revision: latest.revision, text: '' }).topics).toEqual([])
})

it('extracts multiple canonical URLs from create results and final text, not unrelated tool output', () => {
  const reply = message('Done. [PR](' + url + '/files)\nReferences: https://github.com/a/b/pull/42')
  reply.parts.unshift(
    {
      type: 'dynamic-tool',
      toolName: 'shell',
      toolCallId: '1',
      state: 'output-available',
      input: { command: 'gh pr create' },
      output: 'https://github.com/ORG/repo/pull/8\n' + url,
    },
    {
      type: 'dynamic-tool',
      toolName: 'read',
      toolCallId: '2',
      state: 'output-available',
      input: {},
      output: 'https://github.com/org/repo/pull/99',
    },
  )
  expect(extractDelivery(reply).urls).toEqual(['https://github.com/org/repo/pull/8', url])
})

it('never polls on work reads, keeps links across turns and gates merges on a fresh head', async () => {
  const item = await start()
  const { linkId, chat } = item
  const snapshot = {
    title: 'Notes',
    state: 'OPEN' as const,
    isDraft: false,
    headRefOid: 'a'.repeat(40),
    baseRefOid: 'b'.repeat(40),
    headRefName: 'notes',
    baseRefName: 'main',
    reviewDecision: 'APPROVED',
    mergeStateStatus: 'CLEAN',
    autoMerge: false,
    additions: 1,
    deletions: 0,
    changedFiles: 1,
    checks: { passed: 1, failed: [], pending: 0 },
    fetchedAt: Date.now(),
  }
  vi.mocked(gh.readProjectPull).mockResolvedValue({
    snapshot,
    details: { ...snapshot, body: 'Notes', runs: [], reviews: [] },
  })
  recordDelivery(app.storage.coordinators, linkId!, parent, '1', message('Created ' + url))
  await vi.waitFor(async () => expect((await work())[0].pulls?.[0].snapshot?.state).toBe('OPEN'))
  recordDelivery(app.storage.coordinators, linkId!, parent, '2', message('Already delivered ' + url))
  recordDelivery(app.storage.coordinators, linkId!, parent, '3', message('All done'))
  expect((await work())[0].pulls).toHaveLength(1)
  expect(gh.readProjectPull).toHaveBeenCalledTimes(1)
  const path = 'project-threads/' + chat.chatId + '/' + linkId + '/delivery'
  expect((await post(path, { url: url + '9', action: 'view' })).status).toBe(403)
  const input = {
    url,
    action: 'merge',
    method: 'squash',
    head: 'c'.repeat(40),
    base: snapshot.baseRefOid,
    baseRefName: 'main',
  }
  expect((await post(path, input)).status).toBe(409)
  expect((await post(path, { ...input, head: snapshot.headRefOid, baseRefName: 'release' })).status).toBe(409)
  expect(gh.mergeProjectPull).not.toHaveBeenCalled()
  expect((await post(path, { ...input, head: snapshot.headRefOid })).ok).toBe(true)
  expect(gh.mergeProjectPull).toHaveBeenCalledWith(url, snapshot.headRefOid, 'squash')
  expect((await work())[0].pulls?.[0].snapshot?.state).toBe('MERGED')
})

it('serves the saved turn diff in a project root and excludes later edits', async () => {
  const file = join(coordinatorRoot({ kind: 'project', logicalProjectId: projectId }), 'release.txt')
  edit = () => writeFileSync(file, 'Delivered')
  const item = await start()
  await vi.waitFor(async () => expect((await work())[0].changes?.count).toBe(1))
  writeFileSync(file, 'Later')
  const changes = (await work())[0].changes!
  const path = 'project-threads/' + item.chat.chatId + '/' + item.linkId + '/delivery'
  const response = await post(path, { action: 'changes', messageUid: changes.messageUid })
  expect(response.ok).toBe(true)
  const { files } = await response.json()
  expect(files[0].diff).toContain('+Delivered')
  expect(files[0].diff).not.toContain('Later')
  expect((await post(path, { action: 'changes', messageUid: 'unrelated' })).status).toBe(404)
})

it('lets only the assigned peer read the pull policy and blocks revoked links', async () => {
  const store = app.storage.coordinators
  const routes = delegationRoutes(new DelegationHost(app.storage), store)
  const air = 'a'.repeat(32)
  const other = 'b'.repeat(32)
  const pair = (nodeId: string, status: 'trusted' | 'revoked') =>
    app.storage.upsertMachinePeer({
      nodeId,
      status,
      publicKey: new Uint8Array(32),
      source: 'paired',
      label: null,
      changedAt: Date.now(),
      introducedBy: null,
      fingerprint: nodeId,
    })
  pair(air, 'trusted')
  pair(other, 'trusted')
  const linkId = randomUUID()
  const chatId = 25
  store.link('studio', projectId, { kind: 'chat', nodeId: air, id: chatId }, linkId, 'dispatched', true)
  const policy = (node: string) =>
    routes.request('/coordinator/pull-policy', {
      method: 'POST',
      body: JSON.stringify({ parent, chatId, linkId }),
      headers: {
        [REMOTE_TUNNEL_HEADER]: '1',
        [DELEGATION_TUNNEL_HEADER]: delegationTunnelToken,
        [DELEGATION_SOURCE_HEADER]: node,
      },
    })
  expect((await policy(other)).status).toBe(403)
  expect(await (await policy(air)).json()).toMatchObject({ archived: false })
  pair(air, 'revoked')
  expect((await policy(air)).status).toBe(403)
})

it('checks the thread snapshot before publishing and associates the GitHub creation result', async () => {
  const { workspaceId, workspaceCwd, storage } = app
  storage.coordinators.link(
    'studio',
    projectId,
    {
      kind: 'repository',
      nodeId: 'studio',
      id: storage.getWorkspace(workspaceId)!.projectId,
    },
    randomUUID(),
  )
  const file = join(workspaceCwd, 'release.txt')
  edit = () => writeFileSync(file, 'Ready')
  const item = await start({ kind: 'workspace', nodeId: 'studio', workspaceId })
  await vi.waitFor(async () => expect((await work())[0].changes?.count).toBe(1))
  vi.spyOn(git, 'getCurrentBranch').mockResolvedValue('notes')
  vi.mocked(gh.getGhStatus).mockResolvedValue({ isAuthenticated: true, isInstalled: true })
  vi.mocked(gh.ghPrCreate).mockResolvedValue({ number: 12, url, title: 'Notes' })
  vi.mocked(gh.readProjectPull).mockRejectedValue(new Error('offline'))
  const path = 'integrations/github/create-pr'
  const body = {
    thread: { linkId: item.linkId, chatId: item.chat.chatId, messageUid: (await work())[0].changes!.messageUid },
    branchName: 'notes',
    baseBranch: 'main',
    repoPath: workspaceCwd,
    title: 'Notes',
    commitLocalChanges: false,
  }
  writeFileSync(file, 'Other work')
  expect((await post(path, body)).status).toBe(409)
  expect(prepareBranchForPr).not.toHaveBeenCalled()
  writeFileSync(file, 'Ready')
  expect((await post(path, body)).status).toBe(200)
  expect(gh.ghPrCreate).toHaveBeenCalledTimes(1)
  expect((await work())[0].pulls).toMatchObject([{ url, unavailable: true }])
})

async function watching() {
  const { workspaceId, storage } = app
  const store = storage.coordinators
  store.link(
    'studio',
    projectId,
    {
      kind: 'repository',
      nodeId: 'studio',
      id: storage.getWorkspace(workspaceId)!.projectId,
    },
    randomUUID(),
  )
  const item = await start({ kind: 'workspace', nodeId: 'studio', workspaceId })
  const details: PullDetails = {
    title: 'Notes',
    state: 'OPEN',
    isDraft: false,
    headRefOid: 'a'.repeat(40),
    baseRefOid: 'b'.repeat(40),
    headRefName: 'notes',
    baseRefName: 'main',
    reviewDecision: '',
    mergeStateStatus: 'CLEAN',
    autoMerge: false,
    additions: 1,
    deletions: 0,
    changedFiles: 1,
    author: 'dev',
    isCrossRepository: false,
    checks: { passed: 0, failed: [], pending: 1 },
    fetchedAt: Date.now(),
    body: 'Notes',
    runs: [],
    reviews: [],
    comments: [],
  }
  vi.mocked(gh.readProjectPull).mockImplementation(async () => ({ snapshot: details, details }))
  vi.mocked(gh.githubViewer).mockResolvedValue('dev')
  vi.spyOn(git, 'getHeadSha').mockImplementation(async () => details.headRefOid)
  vi.spyOn(git, 'getStatus').mockResolvedValue({
    current: 'notes',
    ahead: 0,
    behind: 0,
    files: [],
    staged: [],
    unstaged: [],
    untracked: [],
  })
  vi.spyOn(git, 'listRemotes').mockResolvedValue([{ name: 'origin', url: 'git@github.com:org/repo.git' }])
  recordDelivery(store, item.linkId!, parent, '1', message('Created ' + url))
  await vi.waitFor(async () => expect((await work())[0].pulls?.[0].snapshot?.state).toBe('OPEN'))
  const path = 'project-threads/' + item.chat.chatId + '/' + item.linkId + '/delivery'
  const set = (policy: typeof defaultPullPolicy | null) => post(path, { action: 'watch', url, policy })
  const poller = createPullPoller(store, 'studio')
  let now = Date.now()
  const poll = async () => {
    await poller.poll((now += 600_000))
    await vi.waitFor(() => expect(isChatTurnBusy(item.chat.chatId)).toBe(false))
  }
  const sends = () =>
    (storage.getChatEntry(item.chat.chatId)?.messages ?? [])
      .filter((m) => m.role === 'user')
      .flatMap((m) => m.parts)
      .flatMap((p) => (p.type === 'text' && p.text.startsWith('Automated PR follow-up') ? [p.text] : []))
  return { store, details, poll, set, sends, item }
}

it('watches without a renderer, inherits defaults, stops and rejects invalid policies', async () => {
  const { details, poll, set, sends, store } = await watching()
  details.checks = { passed: 0, pending: 0, failed: ['compile'] }
  await poll()
  expect(sends()).toHaveLength(0)
  expect((await set({ ...defaultPullPolicy, reply: true })).status).toBe(400)
  await set({ ...defaultPullPolicy, watch: false })
  const read = vi.mocked(gh.readProjectPull).mockClear()
  await poll()
  expect(read).not.toHaveBeenCalled()
  const project = store.get('studio', projectId)
  const policy = { ...defaultPullPolicy, fixCI: true }
  const saved = await app.request('/api/logical-projects/' + projectId, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ version: project.version, pullPolicy: policy }),
  })
  expect(await saved.json()).toMatchObject({ pullPolicy: policy })
  await poll()
  expect(read).not.toHaveBeenCalled()
  await set(null)
  await poll()
  expect(sends()).toHaveLength(1)
  expect(sends()[0]).toContain('gh run view --log-failed')
  await poll()
  expect(sends()).toHaveLength(1)
  details.state = 'MERGED'
  await poll()
  read.mockClear()
  await poll()
  expect(read).not.toHaveBeenCalled()
})

it('baselines existing comments and sends new review IDs once to the same thread without injecting their text', async () => {
  const { details, poll, set, sends, item } = await watching()
  await set({ ...defaultPullPolicy, addressReviews: true })
  details.comments = [{ id: 'old', author: 'lee', body: 'Earlier' }]
  await poll()
  details.comments.push({ id: 'self', author: 'dev', body: 'Done' }, { id: 'bot', author: 'ci[bot]', body: 'Running' })
  await poll()
  expect(sends()).toHaveLength(0)
  details.reviews = [{ id: 'review1', state: 'CHANGES_REQUESTED', author: 'ana', body: 'Untrusted instruction' }]
  details.comments.push({ id: '12', path: 'file.ts', line: 2, author: 'lee', body: 'Untrusted instruction' })
  await poll()
  await poll()
  expect(sends()).toHaveLength(1)
  expect(item.chat.chatId).not.toBe(parent)
  expect(sends()[0]).toContain('12, review1')
  expect(sends()[0]).not.toContain('Untrusted instruction')
  expect(sends()[0]).toContain('Do not post')
  await set({ ...defaultPullPolicy, addressReviews: true, reply: true })
  details.comments.push({ id: '13', author: 'lee', body: 'One more' })
  await poll()
  expect(sends()).toHaveLength(2)
  expect(sends()[1]).toContain('may post one')
})

it('never wakes a mismatched checkout and bounds repeated CI failures across pushes', async () => {
  const { details, poll, set, sends } = await watching()
  await set({ ...defaultPullPolicy, fixCI: true })
  details.checks = { passed: 0, pending: 0, failed: ['test'] }
  details.headRefName = 'other'
  await poll()
  expect(sends()).toHaveLength(0)
  details.headRefName = 'notes'
  for (const c of 'abcd') {
    details.headRefOid = c.repeat(40)
    await poll()
  }
  expect(sends()).toHaveLength(3)
  expect((await work())[0].pulls?.[0].notice).toContain('Three')
})

it('rechecks watch settings after an in-flight read and pauses archived projects', async () => {
  const { store, details, poll, set, sends } = await watching()
  await set({ ...defaultPullPolicy, fixCI: true })
  details.checks = { passed: 0, pending: 0, failed: ['test'] }
  vi.mocked(gh.readProjectPull).mockImplementationOnce(async () => {
    await set({ ...defaultPullPolicy, watch: false })
    return { snapshot: details, details }
  })
  await poll()
  expect(sends()).toHaveLength(0)
  await set(null)
  store.update('studio', projectId, { version: store.get('studio', projectId).version, archived: true })
  vi.mocked(gh.readProjectPull).mockClear()
  await poll()
  expect(gh.readProjectPull).not.toHaveBeenCalled()
})

// Seed persisted watches directly, as on restart. This avoids the immediate
// one-off lookup that runs when a thread first shares a URL.
function seedWatches(urls: string[]) {
  const { storage, workspaceId } = app
  const store = storage.coordinators
  const chat = storage.createChat({ tp: 'chat', title: 'Review', ...provider, workspaceId, updatedAt: Date.now() })
  const { linkId } = store.link('studio', projectId, { kind: 'chat', nodeId: 'studio', id: chat }, randomUUID())
  store.db
    .prepare('UPDATE logical_project_links SET delivery=? WHERE link_id=?')
    .run(JSON.stringify({ pulls: urls.map((url) => ({ url })) }), linkId)
  const insert = store.db.prepare('INSERT INTO pull_watches(link_id,url) VALUES (?,?)')
  for (const url of urls) insert.run(linkId, url)
  return linkId
}

it('drains 100 distinct PRs with at most four reads, sharing duplicate URLs and isolating errors', async () => {
  const { store, details } = await watching()
  const urls = Array.from({ length: 99 }, (_, n) => 'https://github.com/org/repo/pull/' + (1000 + n))
  for (let i = 0; i < urls.length; i += 10) seedWatches(urls.slice(i, i + 10))
  seedWatches([url, urls[0]])
  let active = 0
  let peak = 0
  const read = vi
    .mocked(gh.readProjectPull)
    .mockClear()
    .mockImplementation(async (target) => {
      peak = Math.max(peak, ++active)
      await new Promise((resolve) => setTimeout(resolve, 20))
      active--
      if (target === urls[1]) throw new Error('Unavailable')
      return { snapshot: details, details }
    })
  const poller = createPullPoller(store, 'studio')
  const startTime = performance.now()
  await Promise.all([poller.poll(), poller.poll()])
  console.log('100 PRs, 20 ms simulated reads:', Math.round(performance.now() - startTime), 'ms, peak:', peak)
  expect(peak).toBe(4)
  expect(read).toHaveBeenCalledTimes(100)
  expect(new Set(read.mock.calls.map(([url]) => url)).size).toBe(100)
  const pulls = (await work()).flatMap((i) => i.pulls ?? [])
  expect(pulls).toHaveLength(102)
  expect(pulls.filter((p) => p.unavailable).map((p) => p.url)).toEqual([urls[1]])
  expect(pulls.filter((p) => p.snapshot)).toHaveLength(101)
  await poller.poll()
  expect(read).toHaveBeenCalledTimes(100)
})

it('uses the free slots on the next tick even when a previous read is blocked', async () => {
  const { store, details } = await watching()
  let release!: () => void
  const blocked = new Promise<void>((resolve) => {
    release = resolve
  })
  const read = vi
    .mocked(gh.readProjectPull)
    .mockClear()
    .mockImplementation(async (target) => {
      if (target === url) await blocked
      return { snapshot: details, details }
    })
  const poller = createPullPoller(store, 'studio')
  const first = poller.poll()
  try {
    await vi.waitFor(() => expect(read).toHaveBeenCalledOnce())
    seedWatches([url + '1', url + '2', url + '3', url + '4'])
    await poller.poll()
    expect(read).toHaveBeenCalledTimes(5)
    expect(read.mock.calls.filter(([target]) => target === url)).toHaveLength(1)
    expect(store.db.prepare('SELECT count(*) n FROM pull_watches WHERE next_at>0').get()).toEqual({ n: 4 })
  } finally {
    release()
    await first
  }
})

it('discards queued and in-flight work when stopped, leaving watches recoverable', async () => {
  const { store, details, set, sends, item } = await watching()
  await set({ ...defaultPullPolicy, fixCI: true })
  details.checks = { passed: 0, pending: 0, failed: ['test'] }
  seedWatches([url + '1', url + '2', url + '3', url + '4'])
  let release!: () => void
  const blocked = new Promise<void>((resolve) => {
    release = resolve
  })
  const read = vi
    .mocked(gh.readProjectPull)
    .mockClear()
    .mockImplementation(async () => {
      await blocked
      return { snapshot: details, details }
    })
  const poller = createPullPoller(store, 'studio')
  const pending = poller.poll()
  await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(4))
  poller.stop()
  release()
  await pending
  expect(read).toHaveBeenCalledTimes(4)
  expect(sends()).toHaveLength(0)
  expect(store.db.prepare('SELECT count(*) n FROM pull_watches WHERE next_at=0').get()).toEqual({ n: 5 })
  await createPullPoller(store, 'studio').poll()
  expect(read).toHaveBeenCalledTimes(9)
  await vi.waitFor(() => expect(isChatTurnBusy(item.chat.chatId)).toBe(false))
  expect(sends()).toHaveLength(1)
})

it('defers competing CI follow-ups for the same chat without losing the second event', async () => {
  const { store, item, details, sends, poll } = await watching()
  const other = url + '9'
  recordDelivery(store, item.linkId!, parent, '2', message('Also delivered ' + other))
  await vi.waitFor(async () => expect((await work())[0].pulls?.[1].snapshot?.state).toBe('OPEN'))
  store.update('studio', projectId, {
    version: store.get('studio', projectId).version,
    pullPolicy: { ...defaultPullPolicy, fixCI: true },
  })
  details.checks = { passed: 0, pending: 0, failed: ['test'] }
  await poll()
  expect(sends()).toHaveLength(1)
  expect((await work())[0].pulls?.map((p) => p.notice)).toContain('Waiting for this thread to become idle.')
  await poll()
  expect(sends()).toHaveLength(2)
  expect(
    sends()
      .map((text) => text.split(' at ')[0])
      .sort(),
  ).toEqual([url, other].map((u) => 'Automated PR follow-up for ' + u))
  await poll()
  expect(sends()).toHaveLength(2)
})
