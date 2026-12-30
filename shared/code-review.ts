/** The Code Review page: pull requests read and written through the user's own `gh` login. */

export interface PullRef {
  owner: string
  repo: string
  number: number
}

const PULL_URL = /^https:\/\/(?:www\.)?github\.com\/([\w.-]+)\/([\w.-]+)\/pull\/(\d+)(?=[/?#]|$)/

/** The pull request a GitHub link points at, sub-pages (`/files`) and anchors included. */
export function parsePullUrl(url: string): PullRef | null {
  const match = PULL_URL.exec(url.trim())
  return match ? { owner: match[1], repo: match[2], number: Number(match[3]) } : null
}

/** The one spelling of a pull request's address used as its key everywhere. */
export function pullUrl({ owner, repo, number }: PullRef): string {
  return `https://github.com/${owner}/${repo}/pull/${number}`
}

export const PULL_GROUPS = ['review', 'authored', 'team', 'merged'] as const
export type PullGroup = (typeof PULL_GROUPS)[number]

export type PullState = 'OPEN' | 'CLOSED' | 'MERGED'
export type CheckState = 'passed' | 'failed' | 'pending' | 'cancelled' | 'skipped'

export interface PullPerson {
  login: string
  avatarUrl?: string
}

/** What the user has to do next on a pull request of their own. */
export type AuthorTurn = 'conflicts' | 'changes-requested' | 'checks-failed' | 'ready'

export interface PullListItem {
  url: string
  /** `owner/repo` */
  repo: string
  number: number
  title: string
  state: PullState
  isDraft: boolean
  author: PullPerson
  updatedAt: string
  additions: number
  deletions: number
  reviewDecision: string
  /** The head commit's checks as one word; absent when it has none. */
  checks?: CheckState
  /** Only in the user's own open ones, and absent while it is others or the checks that are awaited. */
  authorTurn?: AuthorTurn
}

export interface PullList {
  items: PullListItem[]
  total: number
}

export interface PullCheck {
  name: string
  /** The GitHub Actions workflow it belongs to. */
  workflow?: string
  state: CheckState
  /** Set while it runs. A pending one without it is still waiting for its turn. */
  startedAt?: string
  url?: string
}

export type ReviewState = 'APPROVED' | 'CHANGES_REQUESTED' | 'COMMENTED' | 'DISMISSED' | 'PENDING'
export type ReviewEvent = 'APPROVE' | 'REQUEST_CHANGES' | 'COMMENT'
export type MergeMethod = 'merge' | 'squash' | 'rebase'

/** Someone asked to review, or who has. `state` is absent while they are still to answer. */
export interface PullReviewer extends PullPerson {
  state?: ReviewState
  isTeam?: boolean
}

export type PullActivity =
  | { kind: 'comment'; id: string; author: PullPerson; at: string; body: string; url: string }
  | {
      kind: 'review'
      id: string
      author: PullPerson
      at: string
      body: string
      url: string
      state: ReviewState
      comments: number
    }
  | { kind: 'commit'; id: string; author: PullPerson; at: string; sha: string; message: string; url: string }
  | {
      kind: 'event'
      id: string
      author: PullPerson
      at: string
      event: 'merged' | 'closed' | 'reopened' | 'ready' | 'force-pushed'
    }

export interface PullOverview extends PullListItem {
  body: string
  createdAt: string
  headRefName: string
  baseRefName: string
  headRefOid: string
  baseRefOid: string
  changedFiles: number
  commentCount: number
  mergeable: 'MERGEABLE' | 'CONFLICTING' | 'UNKNOWN'
  mergeStateStatus: string
  autoMerge: boolean
  runs: PullCheck[]
  reviewers: PullReviewer[]
  activity: PullActivity[]
  /** Older activity GitHub has that is not in `activity`. */
  activityTruncated: boolean
  viewer: PullPerson & { isAuthor: boolean; canMerge: boolean; canRequestReviews: boolean }
  mergeMethods: MergeMethod[]
}

/** Why the Merge button is off, or null when it can be pressed. */
export type MergeBlock =
  | 'closed'
  | 'draft'
  | 'permission'
  | 'conflicts'
  | 'checks-failed'
  | 'checks-pending'
  | 'changes-requested'
  | 'review-required'
  | 'behind'
  | 'blocked'
  | 'unknown'

export function mergeBlock(pr: PullOverview): MergeBlock | null {
  if (pr.state !== 'OPEN') return 'closed'
  if (pr.isDraft) return 'draft'
  if (!pr.viewer.canMerge) return 'permission'
  if (pr.mergeable === 'CONFLICTING' || pr.mergeStateStatus === 'DIRTY') return 'conflicts'
  if (pr.mergeable === 'UNKNOWN') return 'unknown'
  if (pr.mergeStateStatus === 'BEHIND') return 'behind'
  if (pr.mergeStateStatus === 'BLOCKED') {
    if (pr.reviewDecision === 'CHANGES_REQUESTED') return 'changes-requested'
    if (pr.reviewDecision === 'REVIEW_REQUIRED') return 'review-required'
    if (pr.runs.some((run) => run.state === 'failed' || run.state === 'cancelled')) return 'checks-failed'
    if (pr.runs.some((run) => run.state === 'pending')) return 'checks-pending'
    return 'blocked'
  }
  return null
}

/** `RIGHT` is the new version of the file, `LEFT` the old one, as GitHub names them. */
export type DiffSide = 'LEFT' | 'RIGHT'

export interface PullThreadComment {
  id: string
  author: PullPerson
  at: string
  body: string
  url: string
}

/** A conversation on a line of the diff. */
export interface PullThread {
  id: string
  path: string
  /** Null when the line it was made on is gone from the current diff. */
  line: number | null
  startLine: number | null
  side: DiffSide
  isResolved: boolean
  isOutdated: boolean
  canResolve: boolean
  canUnresolve: boolean
  canReply: boolean
  comments: PullThreadComment[]
}

export interface PullFile {
  path: string
  previousPath?: string
  status: 'A' | 'M' | 'D' | 'R'
  additions: number
  deletions: number
  /** Unified diff; empty when there is no text to compare. */
  patch: string
  /** What the new version is, so an unchanged file keeps its Viewed mark across pushes. */
  sha: string
  /** `binary` has no text diff, `failed` has one that could not be read. */
  missing?: 'binary' | 'failed'
}

export interface PullFiles {
  head: string
  base: string
  files: PullFile[]
  /** GitHub lists no more than 3000 files. */
  truncated: boolean
}

export interface DraftReviewComment {
  path: string
  line: number
  startLine?: number
  side: DiffSide
  body: string
}

export type PullWrite = { url: string } & (
  | { action: 'comment'; body: string }
  | { action: 'reply'; threadId: string; body: string }
  | { action: 'resolve'; threadId: string; resolved: boolean }
  | { action: 'review'; head: string; event: ReviewEvent; body: string; comments: DraftReviewComment[] }
  | { action: 'request-review'; login: string }
  | { action: 'merge'; head: string; method: MergeMethod }
)

/** The private AI conversation about one pull request. */
export interface ReviewChat {
  url: string
  chatId: number
  title: string
  providerId?: string
}

export interface ReviewFinding {
  id: string
  /** 0 is the most serious. */
  priority: 0 | 1 | 2 | 3
  title: string
  body: string
  path: string
  line: number
  startLine?: number
  side: DiffSide
}

export interface ReviewReport {
  /** The commit the findings were made on. */
  head: string
  summary: string
  findings: ReviewFinding[]
}

/** The fence language the reviewer's findings come back in; the chat draws it as a list. */
export const REVIEW_FENCE = 'operon-review'

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function lineNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : undefined
}

/** Reads one `operon-review` fence. Findings that name no file and line are dropped: they have nowhere to go. */
export function parseReviewReport(source: string): ReviewReport | null {
  let raw: unknown
  try {
    raw = JSON.parse(source)
  } catch {
    return null
  }
  if (typeof raw !== 'object' || raw === null) return null
  const { head, summary, findings } = raw as Record<string, unknown>
  const seen = new Set<string>()
  const list = (Array.isArray(findings) ? findings : []).flatMap((entry: unknown): ReviewFinding[] => {
    if (typeof entry !== 'object' || entry === null) return []
    const item = entry as Record<string, unknown>
    const path = text(item.path).replace(/^\.?\//, '')
    const line = lineNumber(item.line)
    const title = text(item.title)
    if (!path || !line || !title) return []
    const start = lineNumber(item.startLine)
    const priority = item.priority
    const side: DiffSide = item.side === 'LEFT' ? 'LEFT' : 'RIGHT'
    const id = `${path}:${side}:${line}:${title}`
    if (seen.has(id)) return []
    seen.add(id)
    return [
      {
        id,
        path,
        line,
        side,
        title,
        body: text(item.body),
        priority: priority === 0 || priority === 1 || priority === 2 || priority === 3 ? priority : 2,
        ...(start && start < line ? { startLine: start } : {}),
      },
    ]
  })
  return { head: text(head), summary: text(summary), findings: list.sort((a, b) => a.priority - b.priority) }
}

/** The last report in a message's text, if it wrote one. */
export function lastReviewReport(markdown: string): ReviewReport | null {
  const fences = [...markdown.matchAll(/^(`{3,})operon-review[^\n]*\n([\s\S]*?)\n\1[ \t]*$/gm)]
  for (const fence of fences.reverse()) {
    const report = parseReviewReport(fence[2])
    if (report) return report
  }
  return null
}

export type LineRange = readonly [first: number, last: number]

/** The lines a patch shows on each side: the only ones GitHub takes a comment on. */
export function diffRanges(patch: string): Record<DiffSide, LineRange[]> {
  const ranges: Record<DiffSide, LineRange[]> = { LEFT: [], RIGHT: [] }
  for (const [, left, leftCount = '1', right, rightCount = '1'] of patch.matchAll(
    /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm,
  )) {
    if (Number(leftCount)) ranges.LEFT.push([Number(left), Number(left) + Number(leftCount) - 1])
    if (Number(rightCount)) ranges.RIGHT.push([Number(right), Number(right) + Number(rightCount) - 1])
  }
  return ranges
}

/** Whether a comment on these lines can be sent: all of them in one hunk. */
export function takesComment(
  ranges: Record<DiffSide, readonly LineRange[]>,
  side: DiffSide,
  line: number,
  startLine = line,
): boolean {
  return ranges[side].some(([first, last]) => startLine >= first && line <= last)
}
