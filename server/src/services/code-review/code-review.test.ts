import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as Gh from './gh.js'

const gh = vi.hoisted(() => ({ rest: vi.fn(), restPages: vi.fn(), graphql: vi.fn(), rawFile: vi.fn() }))
vi.mock('./gh.js', async (original) => ({ ...(await original<typeof Gh>()), ...gh }))

const { GithubError, StalePullError, toGithubError } = await import('./gh.js')
const { diffTexts, listPulls, readChanges, searchPulls, toActivity, toCheck, toReviewers, withHeaders, writePull } =
  await import('./pulls.js')
const { PullReader, numberedPatch, page } = await import('./reader.js')
const { openReviewChat, readReviewReport, reviewInstructions } = await import('./chat.js')
const { SqliteStorage } = await import('../../storage/sqlite.js')

const url = 'https://github.com/a/b/pull/1'
const HEAD = 'a'.repeat(40)
const BASE = 'b'.repeat(40)
const revision = (head = HEAD) => ({
  repository: { pullRequest: { headRefOid: head, baseRefOid: BASE, baseRefName: 'main', state: 'OPEN', title: 'T' } },
})
const raw = (over: object = {}) => ({
  sha: 's',
  filename: 'a.ts',
  status: 'modified',
  additions: 1,
  deletions: 1,
  changes: 2,
  patch: '@@ -1 +1 @@\n-x\n+y',
  ...over,
})

beforeEach(() => {
  vi.resetAllMocks()
  gh.graphql.mockResolvedValue(revision())
})

describe('what GitHub says', () => {
  it('tells a cancelled check from a failed one', () => {
    const run = (status: string, conclusion: string | null) =>
      toCheck({
        __typename: 'CheckRun',
        name: 'test',
        status,
        conclusion,
        detailsUrl: null,
        checkSuite: { workflowRun: { workflow: { name: 'CI' } } },
      })
    expect(run('COMPLETED', 'SUCCESS')).toEqual({ name: 'test', workflow: 'CI', state: 'passed' })
    expect(run('COMPLETED', 'CANCELLED').state).toBe('cancelled')
    expect(run('COMPLETED', 'NEUTRAL').state).toBe('skipped')
    expect(run('COMPLETED', 'TIMED_OUT').state).toBe('failed')
    expect(toCheck({ __typename: 'StatusContext', context: 'ci/x', state: 'ERROR', targetUrl: 'u' })).toEqual({
      name: 'ci/x',
      state: 'failed',
      url: 'u',
    })
  })

  it('tells a check that runs from one that waits for its turn', () => {
    const run = (status: string, conclusion: string | null = null) =>
      toCheck({
        __typename: 'CheckRun',
        name: 'test',
        status,
        startedAt: 't',
        conclusion,
        detailsUrl: null,
        checkSuite: null,
      })
    expect(run('IN_PROGRESS')).toEqual({ name: 'test', state: 'pending', startedAt: 't' })
    expect(run('QUEUED')).toEqual({ name: 'test', state: 'pending' })
    expect(run('COMPLETED', 'SUCCESS')).toEqual({ name: 'test', state: 'passed' })
  })

  it('lists who answered and who is still asked', () => {
    const reviews = (['author', 'ann', 'bob'] as const).map((login) => ({
      id: login,
      author: { login },
      state: 'APPROVED' as const,
    }))
    expect(
      toReviewers(
        [
          { requestedReviewer: { __typename: 'User', login: 'bob' } },
          { requestedReviewer: { __typename: 'Team', slug: 'core' } },
          { requestedReviewer: null },
        ],
        reviews,
        'author',
      ),
    ).toEqual([{ login: 'ann', state: 'APPROVED' }, { login: 'bob' }, { login: 'core', isTeam: true }])
  })

  it('leaves unsent and empty reviews out of the activity', () => {
    const review = (over: object) =>
      toActivity({
        __typename: 'PullRequestReview',
        id: 'r',
        submittedAt: 't',
        state: 'COMMENTED',
        body: '',
        comments: { totalCount: 0 },
        ...over,
      })
    expect(review({})).toEqual([])
    expect(review({ state: 'PENDING', body: 'x' })).toEqual([])
    expect(review({ comments: { totalCount: 2 } })).toMatchObject([
      { kind: 'review', comments: 2, author: { login: 'ghost' } },
    ])
    expect(toActivity({ __typename: 'SomethingNew', id: 'x' })).toEqual([])
  })

  it("explains a refusal in GitHub's words", () => {
    expect(
      toGithubError({
        stderr: 'gh: Validation Failed (HTTP 422)',
        stdout: '{"message":"Validation Failed","errors":["Can not approve your own pull request"]}',
      }),
    ).toMatchObject({ status: 422, message: 'Can not approve your own pull request' })
    expect(toGithubError({ stderr: 'To get started, run: gh auth login' }).status).toBe(401)
    expect(toGithubError({ code: 'ENOENT' }).status).toBe(503)
  })

  it("does not let a search reach past the user's own pull requests", async () => {
    gh.graphql.mockResolvedValue({ s0: { issueCount: 0, nodes: [] } })
    await searchPulls('fix repo:x/y login', 5)
    expect(gh.graphql.mock.calls[0][1].q0).toBe('is:pr archived:false involves:@me sort:updated-desc fix   login')
  })

  it('queries recently merged pull requests involving the user', async () => {
    gh.graphql.mockResolvedValue({ s0: { issueCount: 0, nodes: [] } })
    await listPulls('merged', 20)
    expect(gh.graphql.mock.calls[0][1].q0).toBe('is:pr is:merged archived:false sort:updated-desc involves:@me')
  })

  it("says of the user's own pull requests when it is their turn", async () => {
    const turn = async (over: object = {}, checks: string | null = 'SUCCESS') => {
      gh.graphql.mockResolvedValue({
        s0: {
          issueCount: 1,
          nodes: [
            {
              url,
              number: 1,
              title: 'T',
              state: 'OPEN',
              isDraft: false,
              updatedAt: 't',
              additions: 1,
              deletions: 0,
              reviewDecision: null,
              author: { login: 'me' },
              repository: { nameWithOwner: 'a/b', viewerPermission: 'ADMIN' },
              commits: { nodes: [{ commit: { statusCheckRollup: checks && { state: checks } } }] },
              mergeable: 'MERGEABLE',
              mergeStateStatus: 'CLEAN',
              autoMergeRequest: null,
              reviewRequests: { nodes: [] },
              latestOpinionatedReviews: { nodes: [] },
              ...over,
            },
          ],
        },
      })
      return (await listPulls('authored', 20)).items[0].authorTurn
    }
    const asked = { reviewRequests: { nodes: [{ requestedReviewer: { __typename: 'User', login: 'ann' } }] } }
    const said = (state: string) => ({
      latestOpinionatedReviews: { nodes: [{ id: 'r', state, author: { login: 'ann' } }] },
    })
    expect(await turn()).toBe('ready')
    expect(await turn(said('APPROVED'), null)).toBe('ready')
    expect(await turn({ mergeable: 'CONFLICTING', mergeStateStatus: 'DIRTY' })).toBe('conflicts')
    expect(await turn(said('CHANGES_REQUESTED'))).toBe('changes-requested')
    expect(await turn({ mergeStateStatus: 'UNSTABLE' }, 'FAILURE')).toBe('checks-failed')

    expect(await turn({ mergeStateStatus: 'BLOCKED' }, 'PENDING')).toBeUndefined()
    expect(await turn({ mergeStateStatus: 'BLOCKED' })).toBeUndefined()
    expect(await turn(asked)).toBeUndefined()
    expect(await turn({ ...said('CHANGES_REQUESTED'), ...asked })).toBeUndefined()
    expect(await turn({}, null)).toBeUndefined()
    expect(await turn({ isDraft: true }, 'FAILURE')).toBeUndefined()
    expect(await turn({ mergeable: 'UNKNOWN', mergeStateStatus: 'UNKNOWN' })).toBeUndefined()
    expect(await turn({ autoMergeRequest: { enabledAt: 't' } })).toBeUndefined()
    expect(await turn({ repository: { nameWithOwner: 'a/b', viewerPermission: 'READ' } })).toBeUndefined()
  })
})

describe('changes', () => {
  it('gives each hunk the headers of its kind of change', () => {
    expect(withHeaders({ path: 'n', status: 'A' }, '@@')).toBe(
      'diff --git a/n b/n\nnew file mode 100644\n--- /dev/null\n+++ b/n\n@@\n',
    )
    expect(withHeaders({ path: 'n', previousPath: 'o', status: 'R' }, '@@')).toContain(
      'rename from o\nrename to n\n--- a/o\n+++ b/n',
    )
    expect(withHeaders({ path: 'n', status: 'D' }, '@@')).toContain('--- a/n\n+++ /dev/null')
  })

  it('compares two texts itself, and says nothing for equal ones', async () => {
    expect(await diffTexts('x\nsame\n', 'y\nsame\n')).toBe('@@ -1,2 +1,2 @@\n-x\n+y\n same')
    expect(await diffTexts('x\n', 'x\n')).toBe('')
  })

  it('rebuilds a diff GitHub left out, and marks what has none', async () => {
    gh.restPages.mockResolvedValue([
      raw({ filename: 'big.ts', patch: undefined }),
      raw({ filename: 'p.png', changes: 0, patch: undefined }),
      raw({ filename: 'new', previous_filename: 'old', status: 'renamed', changes: 0, patch: undefined }),
      raw({ filename: 'lost.ts', patch: undefined }),
    ])
    gh.rest.mockResolvedValue({ merge_base_commit: { sha: 'fork' } })
    gh.rawFile.mockImplementation(async (_slug: string, path: string, ref: string) => {
      if (path === 'lost.ts') throw new GithubError('Too large', 403)
      return ref === 'fork' ? 'x\n' : 'y\n'
    })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { files } = await readChanges(url)
    warn.mockRestore()
    expect(files.map((f) => [f.path, f.missing, !!f.patch])).toEqual([
      ['big.ts', undefined, true],
      ['p.png', 'binary', false],
      ['new', undefined, false],
      ['lost.ts', 'failed', false],
    ])
    expect(files[2].previousPath).toBe('old')
  })

  it('starts over when a push lands between the pages, and gives up the second time', async () => {
    gh.restPages.mockResolvedValue([raw()])
    gh.graphql.mockResolvedValueOnce(revision()).mockResolvedValue(revision('c'.repeat(40)))
    expect((await readChanges(url)).head).toBe('c'.repeat(40))
    let n = 0
    gh.graphql.mockImplementation(async () => revision(String(n++).padStart(40, '0')))
    await expect(readChanges(url)).rejects.toBeInstanceOf(StalePullError)
  })
})

describe('writes', () => {
  it('sends a review with its comments on the commit it was written on', async () => {
    await writePull({
      action: 'review',
      url,
      head: HEAD,
      event: 'COMMENT',
      body: '',
      comments: [
        { path: 'a', line: 3, startLine: 1, side: 'RIGHT', body: 'x' },
        { path: 'a', line: 3, startLine: 3, side: 'LEFT', body: 'y' },
      ],
    })
    expect(gh.rest).toHaveBeenCalledWith('repos/a/b/pulls/1/reviews', {
      method: 'POST',
      body: {
        commit_id: HEAD,
        event: 'COMMENT',
        comments: [
          { path: 'a', line: 3, side: 'RIGHT', body: 'x', start_line: 1, start_side: 'RIGHT' },
          { path: 'a', line: 3, side: 'LEFT', body: 'y' },
        ],
      },
    })
  })

  it('neither reviews nor merges once new commits are there', async () => {
    gh.graphql.mockResolvedValue(revision('c'.repeat(40)))
    await expect(writePull({ action: 'merge', url, head: HEAD, method: 'squash' })).rejects.toBeInstanceOf(
      StalePullError,
    )
    await expect(
      writePull({ action: 'review', url, head: HEAD, event: 'APPROVE', body: '', comments: [] }),
    ).rejects.toBeInstanceOf(StalePullError)
    expect(gh.rest).not.toHaveBeenCalled()
  })

  it('has GitHub check the commit again, and does not take a refusal for a merge', async () => {
    gh.rest.mockResolvedValue({ merged: false, message: 'Base branch was modified' })
    await expect(writePull({ action: 'merge', url, head: HEAD, method: 'squash' })).rejects.toThrow(
      'Base branch was modified',
    )
    expect(gh.rest.mock.calls[0][1]).toEqual({ method: 'PUT', body: { sha: HEAD, merge_method: 'squash' } })
  })
})

describe('what the agent reads', () => {
  it('numbers each line as a comment on it would', () => {
    expect(
      numberedPatch('--- a/x\n+++ b/x\n@@ -5,3 +5,3 @@\n a\n--- b\n+c\n d\n\\ No newline at end of file\n'),
    ).toEqual(['@@ -5,3 +5,3 @@', '5 | a', 'old 6 |--- b', '6 |+c', '7 | d'])
  })

  it('cuts at whole lines and always moves on', () => {
    expect(page(['aaaa', 'bbbb', 'cc'], 0, 10)).toEqual({ text: 'aaaa\nbbbb', next: 2 })
    expect(page(['aaaa', 'bbbb', 'cc'], 2, 10)).toEqual({ text: 'cc' })
    expect(page(['x'.repeat(50), 'y'], 0, 10)).toEqual({ text: 'x'.repeat(20), next: 1 })
  })

  it("reads files of the pull request's commits only", async () => {
    gh.restPages.mockResolvedValue([raw({ filename: 'new.ts', status: 'added' })])
    gh.rawFile.mockResolvedValue('one\ntwo')
    const reader = new PullReader(url)
    expect(await reader.read('other.ts', 'new', 2)).toBe('other.ts (new, 2 lines)\n2 |two')
    expect(gh.rawFile).toHaveBeenCalledWith('a/b', 'other.ts', HEAD)
    await expect(reader.read('new.ts', 'old', 1)).rejects.toThrow('does not exist in the old version')
    await expect(reader.diff(['nope.ts'], 0)).rejects.toThrow('not changed by this pull request')
  })

  it('cannot search another repository', async () => {
    gh.rest.mockResolvedValue({ total_count: 0, items: [] })
    await new PullReader(url).search('token repo:x/secret org:y')
    expect(decodeURIComponent(gh.rest.mock.calls[0][0])).toMatch(/q=token repo:a\/b$/)
    await expect(new PullReader(url).search('repo:x/secret')).rejects.toThrow()
  })
})

describe('the conversation about a pull request', () => {
  let storage: InstanceType<typeof SqliteStorage>
  beforeEach(() => {
    storage = new SqliteStorage(':memory:')
  })
  afterEach(() => {
    storage.getDatabase().close()
  })

  it('is one per pull request and stays out of the history', () => {
    const first = openReviewChat(storage, { url, title: 'T', providerId: 'codex' })
    expect(openReviewChat(storage, { url, title: 'New title', providerId: 'opencode' })).toEqual(first)
    expect(openReviewChat(storage, { url: `${url}2`, title: 'U', providerId: 'codex' }).chatId).not.toBe(first.chatId)
    expect(storage.listReviewChats()).toHaveLength(2)
    storage.createChat({ tp: 'chat', title: 'Mine', updatedAt: 1 })
    expect(storage.listChatEntries().map((chat) => chat.title)).toEqual(['Mine'])
    expect(storage.getChatMeta(first.chatId)).toMatchObject({ tp: 'review', metadata: { codeReview: { url } } })
  })

  it('gives the findings of the last answer that had some', () => {
    const text = (role: string, body: string) => ({ role, parts: [{ type: 'text', text: body }] })
    const block = (head: string) =>
      `Done.\n\n\`\`\`operon-review\n{"head":"${head}","summary":"s","findings":[]}\n\`\`\``
    const chat = (...messages: ReturnType<typeof text>[]) =>
      storage.createChat({
        tp: 'review',
        title: 'T',
        updatedAt: 1,
        messages: messages.map((message, i) => ({ id: `m${i}`, ...message })),
      })
    const found = [text('assistant', block('one')), text('user', block('user')), text('assistant', 'Because.')]
    expect(readReviewReport(storage, chat(...found))?.head).toBe('one')
    // Further back than the first few messages read.
    const talk = Array.from({ length: 9 }, () => text('assistant', 'More.'))
    expect(readReviewReport(storage, chat(...found, ...talk))?.head).toBe('one')
    expect(readReviewReport(storage, chat(...talk))).toBeNull()
    expect(readReviewReport(storage, 999_999)).toBeNull()
  })

  it('asks for a block the page can read', async () => {
    const { lastReviewReport } = await import('@shared/code-review')
    expect(lastReviewReport(reviewInstructions(url))?.findings).toMatchObject([
      { path: 'src/file.ts', line: 12, startLine: 10 },
    ])
  })
})
