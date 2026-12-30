import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import {
  mergeBlock,
  takesComment,
  type PullFile,
  type PullFiles,
  type PullThread,
  type PullWrite,
  type ReviewReport,
} from '@shared/code-review'
import {
  refreshPull,
  usePull,
  usePullFiles,
  usePullThreads,
  usePullWrite,
  useReviewReport,
} from '@/lib/code-review-queries'
import { pendingComments, useCodeReviewStore, usePullState } from '@/stores/code-review-store'
import type { CardActions } from './DiffCards'
import { annotationsOf, placeCards, questionAbout, rangesOf } from './diff-model'

const NO_THREADS: never[] = []

/**
 * One pull request: what GitHub has, and the review that is not sent yet. The
 * page and the phone's page are both drawn from this. `changes`: its files have been
 * looked at, so what is said about their lines is needed too.
 */
export function usePullReview(url: string, { active, changes }: { active: boolean; changes: boolean }) {
  const client = useQueryClient()
  const pull = usePull(url, active)
  const pr = pull.data
  const recordedUrl = useRef<string | null>(null)
  useEffect(() => {
    if (!active || !pr) return
    const updateOnly = recordedUrl.current === pr.url
    useCodeReviewStore.getState().rememberPull(pr, updateOnly)
    recordedUrl.current = pr.url
  }, [active, pr])
  // Ahead of the click: GitHub takes seconds to answer.
  const files = usePullFiles(url, pr?.headRefOid, active)
  const threads = usePullThreads(url, active && changes)
  const report = useReviewReport(url, changes)
  const { mutateAsync: write } = usePullWrite(url)
  const { drafts } = usePullState(url)
  const pending = useMemo(() => pendingComments(drafts), [drafts])
  // Those whose line is still in the diff; without the diff there is nothing to check against.
  const sendable = useMemo(() => {
    if (!files.data) return pending
    const ranges = rangesOf(files.data.files)
    return pending.filter(({ path, side, line, startLine }) => {
      const lines = ranges.get(path)
      return lines && takesComment(lines, side, line, startLine)
    })
  }, [pending, files.data])
  const refresh = useCallback(() => refreshPull(client, url), [client, url])
  return {
    pull,
    pr,
    files,
    write,
    pending,
    sendable,
    refresh,
    threads: threads.data ?? NO_THREADS,
    report: report.data ?? null,
    refreshing: files.isFetching || threads.isFetching,
    filesError: files.isError && !files.data ? messageOf(files.error) : null,
    /** The version a review is of: the one whose diff is on screen. */
    head: files.data?.head ?? pr?.headRefOid ?? '',
    // On one's own there is nothing to approve: only comments to send.
    canSubmit: !!pr && (pr.viewer.isAuthor || pr.state !== 'OPEN' ? pending.length > 0 : true),
    block: pr ? mergeBlock(pr) : null,
  }
}

export const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** What is said about the lines of the diff, and what can be done with it. Without `ask` there is no AI to turn to. */
export function usePullCards({
  url,
  changes,
  threads,
  report,
  write,
  ask,
}: {
  url: string
  changes: PullFiles | undefined
  threads: readonly PullThread[]
  report: ReviewReport | null
  write: (input: PullWrite) => Promise<unknown>
  ask?: (text: string) => void
}) {
  const { drafts, viewed, dismissed } = usePullState(url)
  const files = changes?.files
  const head = changes?.head ?? ''
  const byPath = useMemo(() => new Map(files?.map((file): [string, PullFile] => [file.path, file])), [files])
  const ranges = useMemo(() => rangesOf(files ?? []), [files])
  const cards = useMemo(
    () => placeCards({ ranges, threads, drafts, report, dismissed, head }),
    [ranges, threads, drafts, report, dismissed, head],
  )
  // Built on the last ones: a file whose cards did not change keeps its list, and is not drawn again.
  const [annotated, setAnnotated] = useState(() => ({ cards, annotations: annotationsOf(cards, new Map()) }))
  if (annotated.cards !== cards) setAnnotated({ cards, annotations: annotationsOf(cards, annotated.annotations) })
  const { annotations } = annotated
  // A file that changed since has another version, and so is no longer looked at.
  const seen = useMemo(
    () => new Set(files?.filter((file) => viewed[file.path] === file.sha).map((file) => file.path)),
    [files, viewed],
  )
  const actions = useMemo<CardActions>(
    () => ({
      url,
      head,
      write,
      canComment: ({ path, side, line, startLine }) => {
        const lines = ranges.get(path)
        return !!lines && takesComment(lines, side, line, startLine)
      },
      ask: ask && ((at, question) => ask(questionAbout(at, byPath.get(at.path)?.patch ?? '', question))),
    }),
    [url, head, write, ranges, ask, byPath],
  )
  return { byPath, cards, annotations, seen, actions }
}
