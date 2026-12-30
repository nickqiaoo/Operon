import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const run = promisify(execFile)

const GH_TIMEOUT_MS = 60_000
const STATUS_CACHE_MS = 30_000

/** Read PATH after Electron has enriched it from the login shell. */
export function ghEnv(): NodeJS.ProcessEnv {
  return {
    ...process.env,
    GH_NO_UPDATE_NOTIFIER: '1',
    GH_PROMPT_DISABLED: '1',
  }
}

export interface GhStatus {
  isInstalled: boolean
  isAuthenticated: boolean
}

let statusCache: { value: GhStatus; at: number } | null = null

/**
 * Whether `gh` is usable for GitHub calls. `gh auth token` is the cheap probe:
 * unlike `gh auth status` it reads the local keyring instead of calling the
 * API, so this stays fast enough to sit behind a status endpoint. Its stdout is
 * a token — never logged, never returned.
 */
export async function getGhStatus(): Promise<GhStatus> {
  if (statusCache && Date.now() - statusCache.at < STATUS_CACHE_MS) {
    return statusCache.value
  }

  let value: GhStatus
  try {
    await run('gh', ['auth', 'token'], { env: ghEnv(), timeout: GH_TIMEOUT_MS })
    value = { isInstalled: true, isAuthenticated: true }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    // ENOENT means no gh on PATH; any other failure means gh ran and said no.
    value = { isInstalled: code !== 'ENOENT', isAuthenticated: false }
  }

  statusCache = { value, at: Date.now() }
  return value
}

/** Called after an auth change would make the cached answer wrong. */
export function forgetGhStatus(): void {
  statusCache = null
}

/** gh reports failures on stderr; surface that instead of "Command failed". */
function ghError(err: unknown, fallback: string): Error {
  const e = err as { stderr?: string; stdout?: string; message?: string }
  const detail = (e.stderr || e.stdout || e.message || '').trim()
  return new Error(detail || fallback)
}

export interface GhPrCreateOptions {
  headBranch: string
  baseBranch: string
  title: string
  body: string
  draft?: boolean
}

export interface GhPr {
  number: number
  url: string
  title: string
}

/** First URL in gh's output — it prints the PR link on success. */
function parsePrUrl(stdout: string): string | null {
  return /https?:\/\/\S+/.exec(stdout)?.[0] ?? null
}

function parsePrNumber(url: string): number {
  const match = /\/pull\/(\d+)/.exec(url)
  return match ? Number(match[1]) : 0
}

/**
 * Create the PR through the user's own `gh` login, so no token has to be
 * configured in the app. The head branch must already be pushed — gh would
 * otherwise prompt, and there is no terminal here to answer it.
 */
export async function ghPrCreate(cwd: string, options: GhPrCreateOptions): Promise<GhPr> {
  const args = [
    'pr',
    'create',
    '--head',
    options.headBranch,
    '--base',
    options.baseBranch,
    '--title',
    options.title,
    '--body',
    options.body,
  ]
  if (options.draft) args.push('--draft')

  try {
    const { stdout } = await run('gh', args, { cwd, env: ghEnv(), timeout: GH_TIMEOUT_MS })
    const url = parsePrUrl(stdout)
    if (!url) throw new Error(`gh did not return a pull request URL: ${stdout.trim()}`)
    return { number: parsePrNumber(url), url, title: options.title }
  } catch (err) {
    throw ghError(err, 'gh pr create failed')
  }
}

export interface ExistingPr {
  number: number
  url: string
  title: string
  isDraft: boolean
}

/**
 * The open PR for a branch, if there is one. Used to turn "Create PR" into
 * "View PR" instead of letting GitHub reject a duplicate.
 */
export async function ghPrForBranch(cwd: string, branch: string): Promise<ExistingPr | null> {
  try {
    const { stdout } = await run(
      'gh',
      ['pr', 'list', '--head', branch, '--state', 'open', '--limit', '1', '--json', 'number,url,title,isDraft'],
      { cwd, env: ghEnv(), timeout: GH_TIMEOUT_MS },
    )
    const parsed: unknown = JSON.parse(stdout || '[]')
    if (!Array.isArray(parsed) || parsed.length === 0) return null
    const pr = parsed[0] as ExistingPr
    return { number: pr.number, url: pr.url, title: pr.title, isDraft: pr.isDraft }
  } catch {
    // A repo gh cannot see (no access, not a GitHub remote) is not an error
    // here — it just means we have nothing to link to.
    return null
  }
}

/** A pull request as the assistant reads it: where it stands, not its diff. */
export interface GhPrSummary {
  number: number
  title: string
  url: string
  state: string
  isDraft: boolean
  headRefName: string
  baseRefName: string
  author: string
  updatedAt: string
  /** APPROVED / CHANGES_REQUESTED / REVIEW_REQUIRED / '' */
  reviewDecision: string
  checks: { passed: number; failed: string[]; pending: number }
}

const PR_FIELDS =
  'number,title,url,state,isDraft,headRefName,baseRefName,author,updatedAt,reviewDecision,statusCheckRollup'

type RawCheck = { name?: string; context?: string; conclusion?: string | null; status?: string; state?: string }
type RawPr = Omit<GhPrSummary, 'author' | 'checks' | 'reviewDecision'> & {
  author?: { login?: string } | null
  reviewDecision?: string | null
  statusCheckRollup?: RawCheck[] | null
}

/** CheckRuns carry status + conclusion; legacy StatusContexts carry state. */
function summarizeChecks(rollup: RawCheck[] | null | undefined): GhPrSummary['checks'] {
  const checks = { passed: 0, failed: [] as string[], pending: 0 }
  for (const c of rollup ?? []) {
    const outcome = (c.conclusion || c.state || '').toUpperCase()
    if (c.status && c.status.toUpperCase() !== 'COMPLETED') checks.pending++
    else if (['SUCCESS', 'NEUTRAL', 'SKIPPED'].includes(outcome)) checks.passed++
    else if (outcome === 'PENDING' || outcome === 'EXPECTED' || !outcome) checks.pending++
    else checks.failed.push(c.name || c.context || 'check')
  }
  return checks
}

function toSummary(pr: RawPr): GhPrSummary {
  return {
    number: pr.number,
    title: pr.title,
    url: pr.url,
    state: pr.state,
    isDraft: pr.isDraft,
    headRefName: pr.headRefName,
    baseRefName: pr.baseRefName,
    author: pr.author?.login ?? '',
    updatedAt: pr.updatedAt,
    reviewDecision: pr.reviewDecision ?? '',
    checks: summarizeChecks(pr.statusCheckRollup),
  }
}

/** The repository's pull requests, newest first. */
export async function ghPrList(
  cwd: string,
  state: 'open' | 'closed' | 'merged' | 'all' = 'open',
  limit = 20,
): Promise<GhPrSummary[]> {
  try {
    const { stdout } = await run(
      'gh',
      ['pr', 'list', '--state', state, '--limit', String(limit), '--json', PR_FIELDS],
      {
        cwd,
        env: ghEnv(),
        timeout: GH_TIMEOUT_MS,
      },
    )
    return (JSON.parse(stdout || '[]') as RawPr[]).map(toSummary)
  } catch (err) {
    throw ghError(err, 'gh pr list failed')
  }
}

/** One pull request, with its description and latest comments. */
export async function ghPrView(
  cwd: string,
  number: number,
): Promise<GhPrSummary & { body: string; comments: Array<{ author: string; body: string }> }> {
  try {
    const { stdout } = await run('gh', ['pr', 'view', String(number), '--json', `${PR_FIELDS},body,comments`], {
      cwd,
      env: ghEnv(),
      timeout: GH_TIMEOUT_MS,
    })
    const pr = JSON.parse(stdout) as RawPr & {
      body?: string
      comments?: Array<{ author?: { login?: string }; body?: string }>
    }
    return {
      ...toSummary(pr),
      body: pr.body ?? '',
      comments: (pr.comments ?? []).slice(-5).map((c) => ({ author: c.author?.login ?? '', body: c.body ?? '' })),
    }
  } catch (err) {
    throw ghError(err, 'gh pr view failed')
  }
}

type ReviewEntry = { id?: string; author?: { login?: string }; state: string; body: string }
type InlineComment = {
  id?: number
  user?: { login?: string }
  body: string
  path: string
  line?: number
  html_url: string
}
type PullView = Omit<
  import('@shared/project-delivery').PullDetails,
  'checks' | 'autoMerge' | 'runs' | 'reviews' | 'comments' | 'author'
> & {
  author?: { login?: string }
  comments?: { id?: string; author?: { login?: string }; body: string; url: string }[]
  statusCheckRollup?: (RawCheck & { detailsUrl?: string; targetUrl?: string })[]
  autoMergeRequest?: unknown
  reviews?: ReviewEntry[]
}

// Always address the repository explicitly. A thread can deliver PRs across repos.
export async function readProjectPull(url: string, details: boolean) {
  const fields = [PR_FIELDS, 'headRefOid,baseRefOid,mergeStateStatus,autoMergeRequest,additions,deletions,changedFiles']
  if (details) fields.push('body,reviews,comments,isCrossRepository')
  const { stdout } = await run('gh', ['pr', 'view', url, '--json', fields.join(',')], {
    env: ghEnv(),
    timeout: GH_TIMEOUT_MS,
    maxBuffer: 8 * 1024 * 1024,
  })
  const p: PullView = JSON.parse(stdout)
  // gh pr view includes conversation comments and review summaries, but not inline discussions.
  const match = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)$/.exec(url)
  let inline: InlineComment[] | undefined = []
  if (details && match && p.reviews?.length) {
    inline = await run(
      'gh',
      [
        'api',
        '--hostname',
        'github.com',
        'repos/' + match[1] + '/pulls/' + match[2] + '/comments?sort=created&direction=desc&per_page=100',
      ],
      { env: ghEnv(), timeout: GH_TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024 },
    )
      .then((result) => JSON.parse(result.stdout) as InlineComment[])
      .catch(() => undefined)
  }
  const snapshot: import('@shared/project-delivery').PullSnapshot = {
    updatedAt: p.updatedAt,
    ...(details && inline && { commentCount: (p.comments?.length ?? 0) + inline.length }),
    title: p.title,
    state: p.state,
    isDraft: p.isDraft,
    headRefOid: p.headRefOid,
    baseRefOid: p.baseRefOid,
    headRefName: p.headRefName,
    baseRefName: p.baseRefName,
    reviewDecision: p.reviewDecision || '',
    mergeStateStatus: p.mergeStateStatus,
    autoMerge: !!p.autoMergeRequest,
    additions: p.additions,
    deletions: p.deletions,
    changedFiles: p.changedFiles,
    checks: summarizeChecks(p.statusCheckRollup),
    fetchedAt: Date.now(),
  }
  return {
    snapshot,
    details: {
      ...snapshot,
      body: p.body ?? '',
      author: p.author?.login,
      isCrossRepository: p.isCrossRepository,
      inlineUnavailable: inline == null,
      comments: [
        ...(p.comments ?? []).map((c) => ({
          id: c.id,
          author: c.author?.login ?? 'Unknown',
          body: c.body,
          url: c.url,
        })),
        ...(inline ?? []).map((c) => ({
          id: c.id ? String(c.id) : undefined,
          author: c.user?.login ?? 'Unknown',
          body: c.body,
          path: c.path,
          line: c.line,
          url: c.html_url,
        })),
      ],
      reviews: (p.reviews ?? []).map((r) => ({
        id: r.id,
        author: r.author?.login ?? 'Unknown',
        state: r.state,
        body: r.body,
      })),
      runs: (p.statusCheckRollup ?? []).map((c) => ({
        name: c.name || c.context || 'Check',
        status: c.conclusion || c.state || c.status || 'Pending',
        url: c.detailsUrl || c.targetUrl,
      })),
    },
  }
}

export async function githubViewer() {
  const { stdout } = await run('gh', ['api', '--hostname', 'github.com', 'user', '--jq', '.login'], {
    env: ghEnv(),
    timeout: GH_TIMEOUT_MS,
  })
  return stdout.trim()
}

export async function projectPullDiff(url: string) {
  return (
    await run('gh', ['pr', 'diff', url, '--color', 'never'], {
      env: ghEnv(),
      timeout: GH_TIMEOUT_MS,
      maxBuffer: 12 * 1024 * 1024,
    })
  ).stdout
}

export async function mergeProjectPull(url: string, sha: string, method: string) {
  const [, repo, number] = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)$/.exec(url) ?? []
  if (!repo || !number) throw new Error('Invalid pull request')
  const { stdout } = await run(
    'gh',
    [
      'api',
      '--hostname',
      'github.com',
      '--method',
      'PUT',
      'repos/' + repo + '/pulls/' + number + '/merge',
      '-f',
      'sha=' + sha,
      '-f',
      'merge_method=' + method,
    ],
    { env: ghEnv(), timeout: GH_TIMEOUT_MS },
  )
  if (JSON.parse(stdout).merged !== true) throw new Error('Merge declined')
}
