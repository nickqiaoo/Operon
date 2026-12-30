import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { ghEnv } from '../integrations/gh-cli.js'

const run = promisify(execFile)
const TIMEOUT_MS = 60_000
/** Paged file lists of a big pull request run to several MB. */
const MAX_BUFFER = 64 * 1024 * 1024

/** GitHub refused, or could not be reached. The message is what it said, fit to show. */
export class GithubError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly body?: string,
  ) {
    super(message)
  }
}

/** The request no longer matches the pull request (new commits were pushed). */
export class StalePullError extends Error {}

/** `gh: Not Found (HTTP 404)`, with GitHub's reasons from the response body when there are any. */
export function toGithubError(error: unknown): GithubError {
  const e = error as { stderr?: string; stdout?: string; message?: string; code?: unknown }
  if (e.code === 'ENOENT') return new GithubError('GitHub CLI is not installed.', 503)
  const stderr = (e.stderr ?? '').trim()
  const status = Number(/\(HTTP (\d{3})\)/.exec(stderr)?.[1]) || (/auth login|not logged/i.test(stderr) ? 401 : 502)
  let detail = ''
  try {
    const body = JSON.parse(e.stdout ?? '') as { message?: string; errors?: (string | { message?: string })[] }
    const reasons = (body.errors ?? []).map((item) => (typeof item === 'string' ? item : item.message)).filter(Boolean)
    detail = reasons.length ? reasons.join(' ') : (body.message ?? '')
  } catch {
    /* not every failure answers with JSON */
  }
  detail ||= stderr.split('\n')[0].replace(/^gh: /, '') || e.message || 'GitHub request failed'
  return new GithubError(detail, status, e.stdout)
}

async function gh(args: string[], input?: unknown): Promise<string> {
  try {
    const pending = run('gh', args, { env: ghEnv(), timeout: TIMEOUT_MS, maxBuffer: MAX_BUFFER })
    // A body goes over stdin: comments can outgrow an argument list, and stay out of `ps`.
    pending.child.stdin?.on('error', () => {})
    pending.child.stdin?.end(input === undefined ? undefined : JSON.stringify(input))
    return (await pending).stdout
  } catch (error) {
    throw toGithubError(error)
  }
}

export async function rest<T>(
  path: string,
  options: { method?: string; body?: unknown; accept?: string } = {},
): Promise<T> {
  const args = ['api', '--hostname', 'github.com', path]
  if (options.method) args.push('--method', options.method)
  if (options.accept) args.push('-H', `Accept: ${options.accept}`)
  if (options.body !== undefined) args.push('--input', '-')
  const out = await gh(args, options.body)
  return (out.trim() ? JSON.parse(out) : undefined) as T
}

/** Every page of a list endpoint, joined. */
export async function restPages<T>(path: string): Promise<T[]> {
  const pages = JSON.parse(await gh(['api', '--hostname', 'github.com', '--paginate', '--slurp', path])) as T[][]
  return pages.flat()
}

/** A file's bytes at one commit, as text. */
export async function rawFile(repo: string, path: string, ref: string): Promise<string> {
  const encoded = path.split('/').map(encodeURIComponent).join('/')
  return gh([
    'api',
    '--hostname',
    'github.com',
    '-H',
    'Accept: application/vnd.github.raw+json',
    `repos/${repo}/contents/${encoded}?ref=${encodeURIComponent(ref)}`,
  ])
}

/**
 * One GraphQL request. `partial` keeps the answer when GitHub filled in all but
 * some fields: a login without the org scope cannot read team names, and that
 * should not hide the rest of the pull request.
 */
export async function graphql<T>(
  query: string,
  variables: Record<string, unknown> = {},
  partial?: (data: T) => boolean,
): Promise<T> {
  const args = ['api', '--hostname', 'github.com', 'graphql', '--input', '-']
  let out: string
  try {
    out = await gh(args, { query, variables })
  } catch (error) {
    if (partial && error instanceof GithubError && error.body) {
      try {
        const { data } = JSON.parse(error.body) as { data?: T | null }
        if (data && partial(data)) return data
      } catch {
        /* not a GraphQL answer */
      }
    }
    throw error
  }
  return (JSON.parse(out) as { data: T }).data
}
