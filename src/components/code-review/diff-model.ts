import type { DiffLineAnnotation } from '@pierre/diffs'
import {
  diffRanges,
  takesComment,
  type DiffSide,
  type LineRange,
  type PullFile,
  type PullThread,
  type ReviewFinding,
  type ReviewReport,
} from '@shared/code-review'
import type { CommentMeta } from '@/components/editor/comments/useLineComments'
import type { FileChange } from '@/components/app-shell/content/review/types'
import { countDiffMetrics } from '@/components/app-shell/content/review/diff-utils'
import type { DraftComment } from '@/stores/code-review-store'

export type ReviewCard =
  | { kind: 'thread'; id: string; thread: PullThread }
  | { kind: 'draft'; id: string; draft: DraftComment }
  | { kind: 'finding'; id: string; finding: ReviewFinding; outdated: boolean }

/** Cards by path: those on a line the diff shows, under the line's key, and the rest. */
export interface FileCards {
  lines: Map<string, ReviewCard[]>
  loose: ReviewCard[]
}

export type FileRanges = ReadonlyMap<string, Record<DiffSide, LineRange[]>>

export const lineKey = (side: DiffSide, line: number) => `${side}:${line}`

/** What the diff view draws. A file without text to compare keeps its header, so it is still in the list. */
export function toFileChange(file: PullFile): FileChange {
  const before = file.previousPath ?? file.path
  const diff = file.patch || `diff --git a/${before} b/${file.path}\n--- a/${before}\n+++ b/${file.path}\n`
  return {
    path: file.path,
    status: file.status,
    diff,
    ...countDiffMetrics(diff),
    additions: file.additions,
    deletions: file.deletions,
  }
}

export const rangesOf = (files: readonly PullFile[]): FileRanges =>
  new Map(files.map((file) => [file.path, diffRanges(file.patch)]))

export function placeCards({
  ranges,
  threads,
  drafts,
  report,
  dismissed,
  head,
}: {
  ranges: FileRanges
  threads: readonly PullThread[]
  drafts: readonly DraftComment[]
  report: ReviewReport | null
  dismissed: readonly string[]
  head: string
}): Map<string, FileCards> {
  const files = new Map<string, FileCards>()
  const place = (path: string, side: DiffSide, line: number | null, card: ReviewCard) => {
    let file = files.get(path)
    if (!file) files.set(path, (file = { lines: new Map(), loose: [] }))
    const shown = ranges.get(path)
    if (line === null || !shown || !takesComment(shown, side, line)) return void file.loose.push(card)
    const key = lineKey(side, line)
    const cards = file.lines.get(key)
    if (cards) cards.push(card)
    else file.lines.set(key, [card])
  }
  for (const thread of threads) place(thread.path, thread.side, thread.line, { kind: 'thread', id: thread.id, thread })
  for (const finding of report?.findings ?? []) {
    if (!dismissed.includes(finding.id))
      place(finding.path, finding.side, finding.line, {
        kind: 'finding',
        id: finding.id,
        finding,
        outdated: report?.head !== head,
      })
  }
  for (const draft of drafts) place(draft.path, draft.side, draft.line, { kind: 'draft', id: draft.id, draft })
  return files
}

/** The annotated lines of each file, keeping the array of every file whose lines are the ones it had. */
export function annotationsOf(
  cards: ReadonlyMap<string, FileCards>,
  before: ReadonlyMap<string, DiffLineAnnotation<CommentMeta>[]>,
) {
  const next = new Map<string, DiffLineAnnotation<CommentMeta>[]>()
  for (const [path, { lines }] of cards) {
    if (!lines.size) continue
    const had = before.get(path)
    if (had?.length === lines.size && had.every((a) => a.metadata && lines.has(a.metadata.commentId))) {
      next.set(path, had)
      continue
    }
    next.set(
      path,
      [...lines.keys()].map((key) => {
        const [side, line] = key.split(':')
        return {
          side: side === 'LEFT' ? ('deletions' as const) : ('additions' as const),
          lineNumber: Number(line),
          metadata: { commentId: key, location: '', text: '', startEditing: false },
        }
      }),
    )
  }
  return next
}

/** The text of some lines as the patch has them, for quoting to the AI. */
export function quoteLines(patch: string, side: DiffSide, first: number, last: number): string {
  let left = 0
  let right = 0
  let inHunk = false
  const out: string[] = []
  for (const text of patch.split('\n')) {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(text)
    if (hunk) {
      left = Number(hunk[1])
      right = Number(hunk[2])
      inHunk = true
      continue
    }
    if (!inHunk || text.startsWith('\\')) continue
    const old = text.startsWith('-')
    const added = text.startsWith('+')
    const line = side === 'LEFT' ? left : right
    if ((side === 'LEFT' ? !added : !old) && line >= first && line <= last) out.push(text.slice(1))
    if (!added) left++
    if (!old) right++
  }
  return out.join('\n')
}

/** A question about some lines, as the AI gets it. */
export function questionAbout(
  at: { path: string; side: DiffSide; line: number; startLine?: number },
  patch: string,
  question: string,
): string {
  const first = at.startLine ?? at.line
  const where = `\`${at.path}\` ${first === at.line ? `line ${at.line}` : `lines ${first}-${at.line}`}${at.side === 'LEFT' ? ' (removed)' : ''}`
  const code = quoteLines(patch, at.side, first, at.line)
  const fence = '`'.repeat(Math.max(3, ...[...code.matchAll(/`+/g)].map((run) => run[0].length + 1)))
  return `${where}\n\n${code ? `${fence}\n${code}\n${fence}\n\n` : ''}${question}`
}

/** An AI finding as the comment its author would read. */
export const findingComment = (finding: ReviewFinding) =>
  finding.body ? `**${finding.title}**\n\n${finding.body}` : finding.title
