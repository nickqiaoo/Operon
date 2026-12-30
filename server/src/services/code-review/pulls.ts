import { execFile } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import {
  parsePullUrl,
  pullUrl,
  type AuthorTurn,
  type CheckState,
  type DiffSide,
  type MergeMethod,
  type PullActivity,
  type PullCheck,
  type PullFile,
  type PullFiles,
  type PullGroup,
  type PullList,
  type PullListItem,
  type PullOverview,
  type PullPerson,
  type PullReviewer,
  type PullState,
  type PullThread,
  type PullWrite,
  type ReviewState,
} from '@shared/code-review'
import { GithubError, StalePullError, graphql, rawFile, rest, restPages } from './gh.js'

type Actor = { login?: string; avatarUrl?: string } | null | undefined

/** GitHub answers null for a deleted account. */
const person = (actor: Actor): PullPerson => ({
  login: actor?.login || 'ghost',
  ...(actor?.avatarUrl && { avatarUrl: actor.avatarUrl }),
})

export function target(url: string) {
  const ref = parsePullUrl(url)
  if (!ref) throw new GithubError('Not a GitHub pull request link.', 400)
  return { ...ref, url: pullUrl(ref), slug: `${ref.owner}/${ref.repo}` }
}

// ---------------------------------------------------------------------------
// List

const ITEM_FIELDS = `
  number title url state isDraft updatedAt additions deletions reviewDecision
  author { login avatarUrl(size: 48) }
  repository { nameWithOwner }
  commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }`

interface RawItem {
  number: number
  title: string
  url: string
  state: PullState
  isDraft: boolean
  updatedAt: string
  additions: number
  deletions: number
  reviewDecision: string | null
  author: Actor
  repository: { nameWithOwner: string }
  commits: { nodes: { commit: { statusCheckRollup: { state: string } | null } }[] }
}

function rollupState(state: string | undefined): CheckState | undefined {
  if (!state) return undefined
  if (state === 'SUCCESS') return 'passed'
  return state === 'FAILURE' || state === 'ERROR' ? 'failed' : 'pending'
}

function toItem(raw: RawItem): PullListItem {
  const checks = rollupState(raw.commits.nodes[0]?.commit.statusCheckRollup?.state)
  return {
    url: raw.url,
    repo: raw.repository.nameWithOwner,
    number: raw.number,
    title: raw.title,
    state: raw.state,
    isDraft: raw.isDraft,
    author: person(raw.author),
    updatedAt: raw.updatedAt,
    additions: raw.additions,
    deletions: raw.deletions,
    reviewDecision: raw.reviewDecision ?? '',
    ...(checks && { checks }),
  }
}

const canMerge = (permission: string | null) => ['ADMIN', 'MAINTAIN', 'WRITE'].includes(permission ?? '')

const OPEN = 'is:pr is:open archived:false sort:updated-desc'
const MERGED = 'is:pr is:merged archived:false sort:updated-desc'
/** Being assigned someone else's pull request is also being asked to look at it. */
const GROUP_QUERIES: Record<PullGroup, readonly string[]> = {
  review: [`${OPEN} user-review-requested:@me`, `${OPEN} assignee:@me -author:@me`],
  authored: [`${OPEN} author:@me`],
  team: [`${OPEN} review-requested:@me -user-review-requested:@me`],
  merged: [`${MERGED} involves:@me`],
}

/** Asked for the user's own only: GitHub works out `mergeable` for each. */
const TURN_FIELDS = `
  mergeable mergeStateStatus
  autoMergeRequest { enabledAt }
  repository { viewerPermission }
  reviewRequests(first: 20) { nodes { requestedReviewer {
    __typename
    ... on User { login }
    ... on Bot { login }
    ... on Mannequin { login }
    ... on Team { name slug }
  } } }
  latestOpinionatedReviews(first: 20) { nodes { id state author { login } } }`

interface RawTurn {
  mergeable: PullOverview['mergeable']
  mergeStateStatus: string
  autoMergeRequest: unknown
  repository: { viewerPermission: string | null }
  reviewRequests: { nodes: RawRequest[] } | null
  latestOpinionatedReviews: { nodes: RawReview[] } | null
}

/** GitHub's `reviewDecision` is empty where no review is required, so the reviews themselves are read. */
function authorTurn(raw: RawItem & RawTurn, checks: CheckState | undefined): AuthorTurn | undefined {
  if (raw.isDraft) return undefined
  if (raw.mergeable === 'CONFLICTING') return 'conflicts'
  // Someone asked again after they wanted changes counts as still to answer.
  const reviewers = toReviewers(
    raw.reviewRequests?.nodes ?? [],
    raw.latestOpinionatedReviews?.nodes ?? [],
    person(raw.author).login,
  )
  if (reviewers.some(({ state }) => state === 'CHANGES_REQUESTED')) return 'changes-requested'
  if (checks === 'failed') return 'checks-failed'
  const vouchedFor = checks === 'passed' || reviewers.some(({ state }) => state === 'APPROVED')
  return vouchedFor &&
    reviewers.every(({ state }) => state) &&
    !raw.autoMergeRequest &&
    canMerge(raw.repository.viewerPermission) &&
    raw.mergeable === 'MERGEABLE' &&
    ['CLEAN', 'HAS_HOOKS'].includes(raw.mergeStateStatus)
    ? 'ready'
    : undefined
}

async function search(queries: readonly string[], limit: number, own = false): Promise<PullList> {
  type Found = { issueCount: number; nodes: (RawItem | Record<string, never> | null)[] }
  const variables = Object.fromEntries(queries.map((query, i) => [`q${i}`, query]))
  const data = await graphql<Record<string, Found>>(
    `query(${queries.map((_, i) => `$q${i}: String!`).join(', ')}, $first: Int!) {
      ${queries.map((_, i) => `s${i}: search(query: $q${i}, type: ISSUE, first: $first) { issueCount nodes { ... on PullRequest { ${ITEM_FIELDS} ${own ? TURN_FIELDS : ''} } } }`).join('\n')}
    }`,
    { ...variables, first: limit },
    (found) => Object.values(found).every(Boolean),
  )
  const items = new Map<string, PullListItem>()
  let hidden = 0
  for (const found of Object.values(data)) {
    // Null: a repository whose organization has not let this login in (SSO).
    const nodes = found.nodes.filter((node): node is RawItem => !!node && 'url' in node)
    hidden += Math.max(0, found.issueCount - found.nodes.length)
    for (const node of nodes) {
      const item = toItem(node)
      const turn = own ? authorTurn(node as RawItem & RawTurn, item.checks) : undefined
      items.set(node.url, { ...item, ...(turn && { authorTurn: turn }) })
    }
  }
  const sorted = [...items.values()].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
  return { items: sorted, total: sorted.length + hidden }
}

export const listPulls = (group: PullGroup, limit: number): Promise<PullList> =>
  search(GROUP_QUERIES[group], limit, group === 'authored')

/** Pull requests the user has something to do with, open or not, matching some words. */
export const searchPulls = (words: string, limit: number): Promise<PullList> =>
  search([`is:pr archived:false involves:@me sort:updated-desc ${words.replace(/\b[\w-]+:\S*/g, ' ')}`], limit)

// ---------------------------------------------------------------------------
// Overview

type RawCheck =
  | {
      __typename: 'CheckRun'
      name: string
      status: string
      startedAt?: string | null
      conclusion: string | null
      detailsUrl: string | null
      checkSuite: { workflowRun: { workflow: { name: string } } | null } | null
    }
  | { __typename: 'StatusContext'; context: string; state: string; targetUrl: string | null }

export function toCheck(raw: RawCheck): PullCheck {
  if (raw.__typename === 'StatusContext') {
    return {
      name: raw.context,
      state: rollupState(raw.state) ?? 'pending',
      ...(raw.targetUrl && { url: raw.targetUrl }),
    }
  }
  const workflow = raw.checkSuite?.workflowRun?.workflow.name
  const state: CheckState =
    raw.status !== 'COMPLETED'
      ? 'pending'
      : raw.conclusion === 'SUCCESS'
        ? 'passed'
        : // A newer push or a failed sibling stops the rest; that says nothing against the code.
          raw.conclusion === 'CANCELLED' || raw.conclusion === 'STALE'
          ? 'cancelled'
          : raw.conclusion === 'SKIPPED' || raw.conclusion === 'NEUTRAL'
            ? 'skipped'
            : 'failed'
  const startedAt = raw.status === 'IN_PROGRESS' && raw.startedAt
  return {
    name: raw.name,
    ...(workflow && { workflow }),
    state,
    ...(startedAt && { startedAt }),
    ...(raw.detailsUrl && { url: raw.detailsUrl }),
  }
}

type RawReview = { id: string; author: Actor; state: ReviewState }
type RawRequest = {
  requestedReviewer: { __typename: string; login?: string; avatarUrl?: string; name?: string; slug?: string } | null
}

/** Who has answered, then who is still asked. Asked again means their earlier answer no longer stands. */
export function toReviewers(
  requests: readonly RawRequest[],
  reviews: readonly RawReview[],
  author: string,
): PullReviewer[] {
  const waiting = requests.flatMap(({ requestedReviewer: r }): PullReviewer[] => {
    if (!r) return []
    return r.__typename === 'Team'
      ? [{ login: r.name || r.slug || 'Team', isTeam: true, ...(r.avatarUrl && { avatarUrl: r.avatarUrl }) }]
      : [person(r)]
  })
  const asked = new Set(waiting.map((r) => r.login))
  const answered = reviews
    .filter((r) => r.author?.login && r.author.login !== author && !asked.has(r.author.login) && r.state !== 'PENDING')
    .map((r): PullReviewer => ({ ...person(r.author), state: r.state }))
  return [...answered, ...waiting]
}

interface RawActivity {
  __typename: string
  id: string
  createdAt?: string
  submittedAt?: string | null
  body?: string
  url?: string
  state?: ReviewState
  author?: Actor
  actor?: Actor
  comments?: { totalCount: number }
  commit?: {
    oid: string
    messageHeadline: string
    committedDate: string
    url: string
    author: { name: string | null; user: Actor } | null
  }
}

const EVENTS: Record<string, Extract<PullActivity, { kind: 'event' }>['event']> = {
  MergedEvent: 'merged',
  ClosedEvent: 'closed',
  ReopenedEvent: 'reopened',
  ReadyForReviewEvent: 'ready',
  HeadRefForcePushedEvent: 'force-pushed',
}

export function toActivity(raw: RawActivity | null): PullActivity[] {
  if (!raw) return []
  const { id } = raw
  if (raw.__typename === 'IssueComment') {
    return [
      {
        kind: 'comment',
        id,
        author: person(raw.author),
        at: raw.createdAt ?? '',
        body: raw.body ?? '',
        url: raw.url ?? '',
      },
    ]
  }
  if (raw.__typename === 'PullRequestReview') {
    // The user's own unsent review, begun on github.com.
    if (!raw.submittedAt || !raw.state || raw.state === 'PENDING') return []
    const comments = raw.comments?.totalCount ?? 0
    // A reply on a line makes an empty review around itself.
    if (raw.state === 'COMMENTED' && !raw.body && !comments) return []
    return [
      {
        kind: 'review',
        id,
        author: person(raw.author),
        at: raw.submittedAt,
        body: raw.body ?? '',
        url: raw.url ?? '',
        state: raw.state,
        comments,
      },
    ]
  }
  if (raw.__typename === 'PullRequestCommit' && raw.commit) {
    const { commit } = raw
    const author = commit.author?.user ? person(commit.author.user) : { login: commit.author?.name || 'ghost' }
    return [
      {
        kind: 'commit',
        id,
        author,
        at: commit.committedDate,
        sha: commit.oid,
        message: commit.messageHeadline,
        url: commit.url,
      },
    ]
  }
  const event = EVENTS[raw.__typename]
  return event ? [{ kind: 'event', id, author: person(raw.actor), at: raw.createdAt ?? '', event }] : []
}

const OVERVIEW = `query($owner: String!, $repo: String!, $number: Int!) {
  viewer { login avatarUrl }
  repository(owner: $owner, name: $repo) {
    viewerPermission mergeCommitAllowed squashMergeAllowed rebaseMergeAllowed viewerDefaultMergeMethod
    pullRequest(number: $number) {
      ${ITEM_FIELDS}
      body createdAt headRefName baseRefName headRefOid baseRefOid changedFiles mergeable mergeStateStatus viewerDidAuthor
      autoMergeRequest { enabledAt }
      totalCommentsCount
      checks: commits(last: 1) { nodes { commit { statusCheckRollup { contexts(first: 100) { nodes {
        __typename
        ... on CheckRun { name status startedAt conclusion detailsUrl checkSuite { workflowRun { workflow { name } } } }
        ... on StatusContext { context state targetUrl }
      } } } } } }
      reviewRequests(first: 50) { nodes { requestedReviewer {
        __typename
        ... on User { login avatarUrl(size: 48) }
        ... on Bot { login avatarUrl(size: 48) }
        ... on Mannequin { login avatarUrl(size: 48) }
        ... on Team { name slug avatarUrl(size: 48) }
      } } }
      latestReviews(first: 50) { nodes { id state author { login avatarUrl(size: 48) } } }
      timelineItems(last: 100, itemTypes: [ISSUE_COMMENT, PULL_REQUEST_REVIEW, PULL_REQUEST_COMMIT, MERGED_EVENT, CLOSED_EVENT, REOPENED_EVENT, READY_FOR_REVIEW_EVENT, HEAD_REF_FORCE_PUSHED_EVENT]) {
        pageInfo { hasPreviousPage }
        nodes {
          __typename
          ... on IssueComment { id createdAt body url author { login avatarUrl(size: 48) } }
          ... on PullRequestReview { id submittedAt body url state author { login avatarUrl(size: 48) } comments { totalCount } }
          ... on PullRequestCommit { id commit { oid messageHeadline committedDate url author { name user { login avatarUrl(size: 48) } } } }
          ... on MergedEvent { id createdAt actor { login avatarUrl(size: 48) } }
          ... on ClosedEvent { id createdAt actor { login avatarUrl(size: 48) } }
          ... on ReopenedEvent { id createdAt actor { login avatarUrl(size: 48) } }
          ... on ReadyForReviewEvent { id createdAt actor { login avatarUrl(size: 48) } }
          ... on HeadRefForcePushedEvent { id createdAt actor { login avatarUrl(size: 48) } }
        }
      }
    }
  }
}`

interface RawOverview {
  viewer: { login: string; avatarUrl: string }
  repository: null | {
    viewerPermission: string | null
    mergeCommitAllowed: boolean
    squashMergeAllowed: boolean
    rebaseMergeAllowed: boolean
    viewerDefaultMergeMethod: string
    pullRequest:
      | null
      | (RawItem & {
          body: string
          createdAt: string
          headRefName: string
          baseRefName: string
          headRefOid: string
          baseRefOid: string
          changedFiles: number
          mergeable: PullOverview['mergeable']
          mergeStateStatus: string
          viewerDidAuthor: boolean
          autoMergeRequest: unknown
          totalCommentsCount: number | null
          checks: { nodes: { commit: { statusCheckRollup: { contexts: { nodes: (RawCheck | null)[] } } | null } }[] }
          reviewRequests: { nodes: RawRequest[] } | null
          latestReviews: { nodes: RawReview[] } | null
          timelineItems: { pageInfo: { hasPreviousPage: boolean }; nodes: (RawActivity | null)[] }
        })
  }
}

export async function readPull(url: string): Promise<PullOverview> {
  const { owner, repo, number } = target(url)
  const data = await graphql<RawOverview>(OVERVIEW, { owner, repo, number }, (found) => !!found.repository?.pullRequest)
  const repository = data.repository
  const pr = repository?.pullRequest
  if (!repository || !pr) throw new GithubError('Pull request not found.', 404)
  const author = person(pr.author).login
  const permission = repository.viewerPermission ?? ''
  const allowed: [MergeMethod, boolean][] = [
    ['merge', repository.mergeCommitAllowed],
    ['squash', repository.squashMergeAllowed],
    ['rebase', repository.rebaseMergeAllowed],
  ]
  const preferred = repository.viewerDefaultMergeMethod.toLowerCase()
  return {
    ...toItem(pr),
    body: pr.body,
    createdAt: pr.createdAt,
    headRefName: pr.headRefName,
    baseRefName: pr.baseRefName,
    headRefOid: pr.headRefOid,
    baseRefOid: pr.baseRefOid,
    changedFiles: pr.changedFiles,
    commentCount: pr.totalCommentsCount ?? 0,
    mergeable: pr.mergeable,
    mergeStateStatus: pr.mergeStateStatus,
    autoMerge: !!pr.autoMergeRequest,
    runs: (pr.checks.nodes[0]?.commit.statusCheckRollup?.contexts.nodes ?? []).flatMap((raw) =>
      raw ? [toCheck(raw)] : [],
    ),
    reviewers: toReviewers(pr.reviewRequests?.nodes ?? [], pr.latestReviews?.nodes ?? [], author),
    activity: pr.timelineItems.nodes.flatMap(toActivity),
    activityTruncated: pr.timelineItems.pageInfo.hasPreviousPage,
    viewer: {
      ...person(data.viewer),
      isAuthor: pr.viewerDidAuthor,
      canMerge: canMerge(permission),
      canRequestReviews: pr.viewerDidAuthor || ['ADMIN', 'MAINTAIN', 'WRITE', 'TRIAGE'].includes(permission),
    },
    mergeMethods: allowed
      .filter(([, on]) => on)
      .map(([method]) => method)
      .sort((a, b) => Number(b === preferred) - Number(a === preferred)),
  }
}

/** The commits a pull request is between right now: the cheapest thing to ask. */
export async function readRevision(
  url: string,
): Promise<{ head: string; base: string; baseRefName: string; state: PullState; title: string }> {
  const { owner, repo, number } = target(url)
  type Found = {
    repository: null | {
      pullRequest: null | {
        headRefOid: string
        baseRefOid: string
        baseRefName: string
        state: PullState
        title: string
      }
    }
  }
  const data = await graphql<Found>(
    `
      query ($owner: String!, $repo: String!, $number: Int!) {
        repository(owner: $owner, name: $repo) {
          pullRequest(number: $number) {
            headRefOid
            baseRefOid
            baseRefName
            state
            title
          }
        }
      }
    `,
    { owner, repo, number },
  )
  const pr = data.repository?.pullRequest
  if (!pr) throw new GithubError('Pull request not found.', 404)
  return { head: pr.headRefOid, base: pr.baseRefOid, baseRefName: pr.baseRefName, state: pr.state, title: pr.title }
}

async function requireHead(url: string, head: string): Promise<void> {
  if ((await readRevision(url)).head !== head) throw new StalePullError('New commits were pushed to this pull request.')
}

// ---------------------------------------------------------------------------
// Line conversations

interface RawThread {
  id: string
  path: string
  line: number | null
  startLine: number | null
  diffSide: DiffSide
  isResolved: boolean
  isOutdated: boolean
  viewerCanResolve: boolean
  viewerCanUnresolve: boolean
  viewerCanReply: boolean
  comments: { nodes: { id: string; createdAt: string; body: string; url: string; state: string; author: Actor }[] }
}

export async function readThreads(url: string): Promise<PullThread[]> {
  const { owner, repo, number } = target(url)
  type Found = {
    repository: {
      pullRequest: {
        reviewThreads: { pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: RawThread[] }
      }
    }
  }
  const threads: PullThread[] = []
  let after: string | null = null
  // 1000 conversations; past that the page is unusable anyway.
  for (let page = 0; page < 10; page++) {
    const data: Found = await graphql<Found>(
      `
        query ($owner: String!, $repo: String!, $number: Int!, $after: String) {
          repository(owner: $owner, name: $repo) {
            pullRequest(number: $number) {
              reviewThreads(first: 100, after: $after) {
                pageInfo {
                  hasNextPage
                  endCursor
                }
                nodes {
                  id
                  path
                  line
                  startLine
                  diffSide
                  isResolved
                  isOutdated
                  viewerCanResolve
                  viewerCanUnresolve
                  viewerCanReply
                  comments(first: 50) {
                    nodes {
                      id
                      createdAt
                      body
                      url
                      state
                      author {
                        login
                        avatarUrl(size: 48)
                      }
                    }
                  }
                }
              }
            }
          }
        }
      `,
      { owner, repo, number, after },
    )
    const found = data.repository.pullRequest.reviewThreads
    for (const raw of found.nodes) {
      const comments = raw.comments.nodes
        .filter((c) => c.state !== 'PENDING')
        .map((c) => ({ id: c.id, author: person(c.author), at: c.createdAt, body: c.body, url: c.url }))
      if (!comments.length) continue
      threads.push({
        id: raw.id,
        path: raw.path,
        line: raw.line,
        startLine: raw.startLine,
        side: raw.diffSide,
        isResolved: raw.isResolved,
        isOutdated: raw.isOutdated,
        canResolve: raw.viewerCanResolve,
        canUnresolve: raw.viewerCanUnresolve,
        canReply: raw.viewerCanReply,
        comments,
      })
    }
    if (!found.pageInfo.hasNextPage) break
    after = found.pageInfo.endCursor
  }
  return threads
}

// ---------------------------------------------------------------------------
// Changes

interface RawFile {
  sha: string | null
  filename: string
  previous_filename?: string
  status: string
  additions: number
  deletions: number
  changes: number
  patch?: string
}

const FILE_STATUS: Record<string, PullFile['status']> = { added: 'A', copied: 'A', removed: 'D', renamed: 'R' }

/** GitHub sends hunks only; the headers say whether the file is new, gone or renamed. */
export function withHeaders(file: Pick<PullFile, 'path' | 'previousPath' | 'status'>, hunks: string): string {
  const before = file.previousPath ?? file.path
  const lines = [`diff --git a/${before} b/${file.path}`]
  if (file.status === 'A') lines.push('new file mode 100644')
  if (file.status === 'D') lines.push('deleted file mode 100644')
  if (file.previousPath) lines.push(`rename from ${before}`, `rename to ${file.path}`)
  lines.push(
    file.status === 'A' ? '--- /dev/null' : `--- a/${before}`,
    file.status === 'D' ? '+++ /dev/null' : `+++ b/${file.path}`,
  )
  return `${lines.join('\n')}\n${hunks}\n`
}

/** A commit pair never changes, so neither does where it forked. */
const forkPoints = new Map<string, Promise<string>>()

/** The commit a pull request's changes are counted from. Not the base branch's tip, which moves on. */
function forkPoint(slug: string, base: string, head: string): Promise<string> {
  const key = `${slug}:${base}:${head}`
  let found = forkPoints.get(key)
  if (!found) {
    found = rest<{ merge_base_commit: { sha: string } }>(`repos/${slug}/compare/${base}...${head}?per_page=1`).then(
      (r) => r.merge_base_commit.sha,
    )
    found.catch(() => forkPoints.delete(key))
    if (forkPoints.size > 200) forkPoints.clear()
    forkPoints.set(key, found)
  }
  return found
}

export type FileVersions = { path: string; previousPath?: string; status: string; head: string; base: string }

/** Both whole versions of a file, for unfolding what a diff leaves out. */
export async function readFileVersions(url: string, file: FileVersions): Promise<{ before: string; after: string }> {
  const { slug } = target(url)
  const [before, after] = await Promise.all([
    file.status === 'A'
      ? ''
      : forkPoint(slug, file.base, file.head).then((ref) => rawFile(slug, file.previousPath ?? file.path, ref)),
    file.status === 'D' ? '' : rawFile(slug, file.path, file.head),
  ])
  return { before, after }
}

/** The hunks between two texts, made by git so that a file of any size compares the way GitHub would. */
export async function diffTexts(before: string, after: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'operon-review-'))
  try {
    await Promise.all([writeFile(path.join(dir, 'a'), before), writeFile(path.join(dir, 'b'), after)])
    const args = ['diff', '--no-index', '--no-color', '--no-ext-diff', '--no-textconv', '--', 'a', 'b']
    const out = await promisify(execFile)('git', args, { cwd: dir, maxBuffer: 64 * 1024 * 1024 }).then(
      (r) => r.stdout,
      (error: { code?: unknown; stdout?: string }) => {
        // 1 only says that they differ.
        if (error.code === 1 && error.stdout) return error.stdout
        throw error
      },
    )
    const start = out.indexOf('\n@@ ')
    return start < 0 ? '' : out.slice(start + 1).trimEnd()
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

/** GitHub leaves the patch out of a file it finds too big. More of those than this is not worth the requests. */
const MAX_REBUILT = 30

async function readFiles(url: string, head: string, base: string): Promise<PullFile[]> {
  const { slug, number } = target(url)
  const raw = await restPages<RawFile>(`repos/${slug}/pulls/${number}/files?per_page=100`)
  let rebuilt = 0
  const queue: (() => Promise<void>)[] = []
  const files = raw.map((entry): PullFile => {
    const status = FILE_STATUS[entry.status] ?? 'M'
    const file: PullFile = {
      path: entry.filename,
      status,
      additions: entry.additions,
      deletions: entry.deletions,
      patch: '',
      sha: entry.sha ?? '',
      ...(status === 'R' && entry.previous_filename && { previousPath: entry.previous_filename }),
    }
    if (entry.patch) file.patch = withHeaders(file, entry.patch)
    else if (entry.changes === 0) {
      // A pure rename or mode change is complete without a diff; anything else is not text.
      if (status !== 'R') file.missing = 'binary'
    } else {
      file.missing = 'failed'
      if (rebuilt++ < MAX_REBUILT)
        queue.push(async () => {
          try {
            const { before, after } = await readFileVersions(url, { ...file, head, base })
            const hunks = await diffTexts(before, after)
            if (!hunks) return
            file.patch = withHeaders(file, hunks)
            delete file.missing
          } catch (error) {
            console.warn('[code-review] could not compare', file.path, error instanceof Error ? error.message : error)
          }
        })
    }
    return file
  })
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      for (let next = queue.shift(); next; next = queue.shift()) await next()
    }),
  )
  return files
}

/** The changed files, all of one version: a push while the pages load would mix two. */
export async function readChanges(url: string): Promise<PullFiles> {
  let revision = await readRevision(url)
  for (let attempt = 0; ; attempt++) {
    const files = await readFiles(url, revision.head, revision.base)
    const after = await readRevision(url)
    if (after.head === revision.head)
      return { head: revision.head, base: revision.base, files, truncated: files.length >= 3000 }
    if (attempt) throw new StalePullError('This pull request is being updated. Try again in a moment.')
    revision = after
  }
}

// ---------------------------------------------------------------------------
// Writes. Each is something the user pressed a button for.

export async function reviewerChoices(url: string, query: string): Promise<PullPerson[]> {
  const { owner, repo } = target(url)
  type Found = { repository: { assignableUsers: { nodes: Actor[] } } }
  const data = await graphql<Found>(
    `
      query ($owner: String!, $repo: String!, $query: String) {
        repository(owner: $owner, name: $repo) {
          assignableUsers(first: 30, query: $query) {
            nodes {
              login
              avatarUrl(size: 48)
            }
          }
        }
      }
    `,
    { owner, repo, query: query || null },
  )
  return data.repository.assignableUsers.nodes.map(person)
}

export async function writePull(input: PullWrite): Promise<void> {
  const { slug, number, url } = target(input.url)
  switch (input.action) {
    case 'comment':
      await rest(`repos/${slug}/issues/${number}/comments`, { method: 'POST', body: { body: input.body } })
      return
    case 'reply':
      await graphql(
        `
          mutation ($id: ID!, $body: String!) {
            addPullRequestReviewThreadReply(input: { pullRequestReviewThreadId: $id, body: $body }) {
              comment {
                id
              }
            }
          }
        `,
        { id: input.threadId, body: input.body },
      )
      return
    case 'resolve': {
      const mutation = input.resolved ? 'resolveReviewThread' : 'unresolveReviewThread'
      await graphql(`mutation($id: ID!) { ${mutation}(input: { threadId: $id }) { thread { id } } }`, {
        id: input.threadId,
      })
      return
    }
    case 'review':
      await requireHead(url, input.head)
      await rest(`repos/${slug}/pulls/${number}/reviews`, {
        method: 'POST',
        body: {
          commit_id: input.head,
          event: input.event,
          ...(input.body && { body: input.body }),
          comments: input.comments.map((c) => ({
            path: c.path,
            line: c.line,
            side: c.side,
            body: c.body,
            ...(c.startLine && c.startLine < c.line && { start_line: c.startLine, start_side: c.side }),
          })),
        },
      })
      return
    case 'request-review':
      await rest(`repos/${slug}/pulls/${number}/requested_reviewers`, {
        method: 'POST',
        body: { reviewers: [input.login] },
      })
      return
    case 'merge': {
      await requireHead(url, input.head)
      const result = await rest<{ merged?: boolean; message?: string }>(`repos/${slug}/pulls/${number}/merge`, {
        // GitHub checks the commit again itself, so a push in between cannot slip in.
        method: 'PUT',
        body: { sha: input.head, merge_method: input.method },
      })
      if (result.merged !== true)
        throw new GithubError(result.message || 'GitHub did not merge this pull request.', 409)
    }
  }
}
