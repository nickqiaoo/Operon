import { createContext, type ReactNode } from 'react'
import type { DiffLineAnnotation, FileDiffLoadedChangedFiles, SelectedLineRange } from '@pierre/diffs'
import type { CommentMeta } from '@/components/editor/comments/useLineComments'
import type { FileChange } from './types'

/**
 * What a host puts into the diffs in place of the workspace's own: its cards
 * under the lines, what the gutter button does, and where whole files come
 * from. The Code Review page is one; the workspace's Review tab has none.
 */
export interface ReviewExtras {
  /** By path. Keep a file's array when nothing in it changed: a new one lays the whole file out again. */
  annotations: ReadonlyMap<string, DiffLineAnnotation<CommentMeta>[]>
  /** The cards on one annotated line, by its metadata's `commentId`. */
  render: (path: string, commentId: string) => ReactNode
  onAddComment: (path: string, range: SelectedLineRange) => void
  /** Both versions of a file, asked for when an unchanged region is first opened. */
  loadFile: (file: FileChange) => Promise<FileDiffLoadedChangedFiles>
  /** At the right of a file's header. */
  headerAction?: (file: FileChange) => ReactNode
  /** Above a file's diff: what has no line to sit under. */
  note?: (file: FileChange) => ReactNode
  /** Files to keep folded; one that joins folds, one that leaves unfolds. */
  folded: ReadonlySet<string>
}

export const ReviewExtrasContext = createContext<ReviewExtras | null>(null)

/** A place to scroll to. `nonce` makes going to the same one again count. */
export interface ReviewJump {
  path: string
  side: 'LEFT' | 'RIGHT'
  line?: number
  nonce: number
}

const ROW_HEIGHT = 18
const SEPARATOR_HEIGHT = 28

/** Roughly how far down its file a line is drawn: enough for the virtualizer to render it. */
export function lineOffset(patch: string, side: 'LEFT' | 'RIGHT', line: number): number {
  let left = 0
  let right = 0
  let offset = 0
  let inHunk = false
  for (const text of patch.split('\n')) {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(text)
    if (hunk) {
      left = Number(hunk[1])
      right = Number(hunk[2])
      inHunk = true
      offset += SEPARATOR_HEIGHT
      continue
    }
    if (!inHunk || text.startsWith('\\')) continue
    if ((side === 'LEFT' ? left : right) >= line) return offset
    if (!text.startsWith('+')) left++
    if (!text.startsWith('-')) right++
    offset += ROW_HEIGHT
  }
  return offset
}
