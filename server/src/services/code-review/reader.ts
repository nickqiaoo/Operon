import type { PullFile, PullFiles } from '@shared/code-review'
import { GithubError, rest } from './gh.js'
import { readChanges, readFileVersions, readPull, readRevision, readThreads, target } from './pulls.js'

/** One tool answer. Agents cut or refuse longer ones, each at its own length. */
export const MAX_CHARS = 32_000
const FILES_PER_PAGE = 400

/**
 * Every line with the number a comment on it would use: a model that has to
 * count from the hunk header gets it wrong.
 */
export function numberedPatch(patch: string): string[] {
  let before = 0
  let after = 0
  let inHunk = false
  const out: string[] = []
  for (const line of patch.trimEnd().split('\n')) {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(line)
    if (hunk) {
      before = Number(hunk[1])
      after = Number(hunk[2])
      inHunk = true
      out.push(line)
    } else if (!inHunk || line.startsWith('\\')) continue
    else if (line.startsWith('-')) out.push(`old ${before++} |${line}`)
    else {
      out.push(`${after++} |${line || ' '}`)
      if (!line.startsWith('+')) before++
    }
  }
  return out
}

/** Whole lines up to the limit, and the number of the first one left out. */
export function page(lines: readonly string[], from: number, limit = MAX_CHARS): { text: string; next?: number } {
  let size = 0
  let end = from
  while (end < lines.length) {
    size += lines[end].length + 1
    if (size > limit && end > from) break
    end++
  }
  // A single line of minified code can be longer than the whole page.
  const text = lines
    .slice(from, end)
    .join('\n')
    .slice(0, limit * 2)
  return { text, ...(end < lines.length && { next: end }) }
}

const fileLine = (file: PullFile) =>
  `${file.status} ${file.previousPath ? `${file.previousPath} -> ` : ''}${file.path} +${file.additions} -${file.deletions}` +
  (file.missing === 'binary' ? ' (binary, no diff)' : file.missing ? ' (diff unavailable; use read_file)' : '')

/**
 * What the reviewing agent sees of one pull request. All of it comes from
 * GitHub's API and stays in memory: nothing from the pull request is ever
 * written to a place where the agent, or anything else, could run it.
 *
 * The commit is settled when the agent asks for the overview, so a push while
 * it reads cannot give it half of each version.
 */
export class PullReader {
  private changes?: Promise<PullFiles>
  private tree?: Promise<string[]>
  private readonly versions = new Map<string, Promise<{ before: string; after: string }>>()

  constructor(readonly url: string) {}

  private load(): Promise<PullFiles> {
    this.changes ??= readChanges(this.url).catch((error) => {
      this.changes = undefined
      throw error
    })
    return this.changes
  }

  private async file(path: string): Promise<PullFile> {
    const found = (await this.load()).files.find((file) => file.path === path || file.previousPath === path)
    if (!found)
      throw new Error(
        `${path} is not changed by this pull request. Use read_file to read it, or changed_files for the list.`,
      )
    return found
  }

  async overview(): Promise<string> {
    const loaded = await this.changes?.catch(() => undefined)
    if (loaded && (await readRevision(this.url)).head !== loaded.head) {
      this.changes = this.tree = undefined
      this.versions.clear()
    }
    const [pr, changes] = await Promise.all([readPull(this.url), this.load()])
    const talk = pr.activity.flatMap((item) =>
      (item.kind === 'comment' || item.kind === 'review') && item.body
        ? [`- ${item.author.login}${item.kind === 'review' ? ` (${item.state})` : ''}: ${item.body.slice(0, 2_000)}`]
        : [],
    )
    const commits = pr.activity.flatMap((item) =>
      item.kind === 'commit' ? [`- ${item.sha.slice(0, 10)} ${item.message}`] : [],
    )
    return page(
      [
        `${pr.repo}#${pr.number}: ${pr.title}`,
        `head: ${changes.head}`,
        `State: ${pr.state}${pr.isDraft ? ' (draft)' : ''}. Author: ${pr.author.login}. ${pr.headRefName} into ${pr.baseRefName}.`,
        `${changes.files.length} changed files, +${pr.additions} -${pr.deletions}.${changes.truncated ? ' GitHub lists no more than 3000 files: the change is larger than what can be read.' : ''}`,
        ...(pr.runs.length
          ? [
              `Checks: ${pr.runs.map((run) => `${run.workflow ? `${run.workflow} / ` : ''}${run.name}: ${run.state}`).join('; ')}`,
            ]
          : []),
        '',
        'Description:',
        pr.body || '(none)',
        ...(commits.length ? ['', 'Commits:', ...commits] : []),
        ...(talk.length ? ['', 'Discussion:', ...talk] : []),
      ],
      0,
    ).text
  }

  async files(offset: number): Promise<string> {
    const { files, head } = await this.load()
    const shown = files.slice(offset, offset + FILES_PER_PAGE).map(fileLine)
    const next = offset + shown.length
    return [
      `head: ${head}. ${files.length} changed files.`,
      ...shown,
      ...(next < files.length ? [`More: call again with offset ${next}.`] : []),
    ].join('\n')
  }

  async diff(paths: readonly string[], offset: number): Promise<string> {
    const lines: string[] = []
    for (const path of paths) {
      const file = await this.file(path)
      lines.push(`=== ${fileLine(file)}`, ...numberedPatch(file.patch))
    }
    const { text, next } = page(lines, offset)
    return next === undefined ? text : `${text}\n\nNot all shown. Call again with the same paths and offset ${next}.`
  }

  async read(path: string, version: 'new' | 'old', startLine: number, endLine?: number): Promise<string> {
    const { files, head, base } = await this.load()
    const changed = files.find((file) => file.path === path || file.previousPath === path)
    const status = changed?.status ?? 'M'
    if (changed && ((version === 'new' && status === 'D') || (version === 'old' && status === 'A'))) {
      throw new Error(`${path} does not exist in the ${version} version.`)
    }
    // Only the wanted side: the other may not exist, or be large.
    const side = version === 'new' ? 'A' : 'D'
    const key = `${version}:${path}`
    let whole = this.versions.get(key)
    if (!whole) {
      whole = readFileVersions(this.url, {
        path: changed?.path ?? path,
        previousPath: changed?.previousPath,
        status: side,
        head,
        base,
      })
      whole.catch(() => this.versions.delete(key))
      if (this.versions.size >= 40) this.versions.clear()
      this.versions.set(key, whole)
    }
    const { before, after } = await whole.catch((error: unknown) => {
      if (error instanceof GithubError && error.status === 404)
        throw new Error(`${path} does not exist in the ${version} version. Use find_files.`)
      throw error
    })
    const text = version === 'new' ? after : before
    if (text.includes('\0')) throw new Error(`${path} is a binary file.`)
    const all = text.split('\n').map((line, index) => `${index + 1} |${line}`)
    const { text: shown, next } = page(all.slice(0, endLine), Math.min(startLine - 1, all.length))
    return `${path} (${version}, ${all.length} lines)\n${shown}${next === undefined ? '' : `\n\nNot all shown. Continue with start_line ${next + 1}.`}`
  }

  async find(words: string): Promise<string> {
    const { head } = await this.load()
    this.tree ??= rest<{ tree: { path: string; type: string }[] }>(
      `repos/${target(this.url).slug}/git/trees/${head}?recursive=1`,
    )
      .then((found) => found.tree.filter((entry) => entry.type === 'blob').map((entry) => entry.path))
      .catch((error) => {
        this.tree = undefined
        throw error
      })
    const wanted = words.toLowerCase().split(/\s+/).filter(Boolean)
    const found = (await this.tree).filter((path) => wanted.every((word) => path.toLowerCase().includes(word)))
    if (!found.length) return 'No file matches.'
    return found.length > 300
      ? `${found.slice(0, 300).join('\n')}\n(${found.length} files match; use more words)`
      : found.join('\n')
  }

  async search(query: string): Promise<string> {
    const { slug } = target(this.url)
    type Found = { total_count: number; items: { path: string; text_matches?: { fragment: string }[] }[] }
    // A qualifier in the words could reach into another repository.
    const words = query.replace(/\b[\w-]+:\S*/g, ' ').trim()
    if (!words) throw new Error('Search for words or a symbol, without qualifiers.')
    const found = await rest<Found>(`search/code?per_page=30&q=${encodeURIComponent(`${words} repo:${slug}`)}`, {
      accept: 'application/vnd.github.text-match+json',
    })
    if (!found.items.length) return 'No match on the default branch.'
    return page(
      [
        `${found.total_count} files match on the default branch. This pull request's own changes are not searched.`,
        ...found.items.flatMap((item) => [
          `=== ${item.path}`,
          ...(item.text_matches ?? []).slice(0, 3).map((match) => match.fragment),
        ]),
      ],
      0,
    ).text
  }

  async comments(): Promise<string> {
    const threads = await readThreads(this.url)
    if (!threads.length) return 'No comments on the code.'
    return page(
      threads.flatMap((thread) => [
        `=== ${thread.path}${thread.line ? `:${thread.side === 'LEFT' ? 'old ' : ''}${thread.line}` : ''}${thread.isResolved ? ' (resolved)' : thread.isOutdated ? ' (outdated)' : ''}`,
        ...thread.comments.map((comment) => `${comment.author.login}: ${comment.body}`),
      ]),
      0,
    ).text
  }
}
