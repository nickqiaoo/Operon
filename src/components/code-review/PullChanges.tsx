import { useCallback, useMemo, useRef } from "react"
import { FormattedMessage, useIntl } from "react-intl"
import { ExternalLink } from "lucide-react"
import type { DiffLineAnnotation, SelectedLineRange } from "@pierre/diffs"
import { useQueryClient } from "@tanstack/react-query"
import { takesComment, type PullFile, type PullFiles, type PullThread, type PullWrite, type ReviewReport } from "@shared/code-review"
import { ReviewSurface } from "@/components/app-shell/content/ReviewTab"
import { DiffToolbarControls } from "@/components/app-shell/content/review/ReviewToolbar"
import type { ReviewExtras, ReviewJump } from "@/components/app-shell/content/review/review-extras"
import type { FileChange, ReviewRefs } from "@/components/app-shell/content/review/types"
import type { CommentMeta } from "@/components/editor/comments/useLineComments"
import { Checkbox } from "@/components/ui/checkbox"
import { api } from "@/lib/api"
import { codeReviewKeys } from "@/lib/code-review-queries"
import { openExternalUrl } from "@/lib/open-external"
import { useCodeReviewStore, usePullState } from "@/stores/code-review-store"
import { DiffCard, type CardActions } from "./DiffCards"
import { annotationsOf, placeCards, questionAbout, rangesOf, toFileChange } from "./diff-model"

// The files are complete patches of two commits, not of a workspace.
const REFS: ReviewRefs = { scope: "lastTurn" }

export function PullChanges({ url, changes, threads, report, error, refreshing, onRefresh, write, ask, jump }: {
  url: string
  changes: PullFiles | undefined
  threads: readonly PullThread[]
  report: ReviewReport | null
  error: string | null
  refreshing: boolean
  onRefresh: () => void
  write: (input: PullWrite) => Promise<unknown>
  ask: (text: string) => void
  jump?: ReviewJump
}) {
  const intl = useIntl()
  const client = useQueryClient()
  const { drafts, viewed, dismissed } = usePullState(url)
  const { addDraft, setViewed } = useCodeReviewStore.getState()
  const files = changes?.files
  const head = changes?.head ?? ""
  const base = changes?.base ?? ""
  const byPath = useMemo(() => new Map(files?.map((file): [string, PullFile] => [file.path, file])), [files])
  const shown = useMemo(() => files?.map(toFileChange) ?? null, [files])
  const ranges = useMemo(() => rangesOf(files ?? []), [files])
  const cards = useMemo(() => placeCards({ ranges, threads, drafts, report, dismissed, head }), [ranges, threads, drafts, report, dismissed, head])
  const lastAnnotations = useRef<ReadonlyMap<string, DiffLineAnnotation<CommentMeta>[]>>(new Map())
  const annotations = useMemo(() => lastAnnotations.current = annotationsOf(cards, lastAnnotations.current), [cards])
  // A file that changed since has another version, and so is no longer looked at.
  const folded = useMemo(() => new Set(files?.filter((file) => viewed[file.path] === file.sha).map((file) => file.path)), [files, viewed])

  const actions = useMemo<CardActions>(() => ({
    url, head, write,
    canComment: ({ path, side, line, startLine }) => {
      const lines = ranges.get(path)
      return !!lines && takesComment(lines, side, line, startLine)
    },
    ask: (at, question) => ask(questionAbout(at, byPath.get(at.path)?.patch ?? "", question)),
  }), [url, head, write, ranges, ask, byPath])

  const onAddComment = useCallback((path: string, range: SelectedLineRange) => {
    const side = (range.side ?? range.endSide) === "deletions" ? "LEFT" : "RIGHT"
    const first = Math.min(range.start, range.end)
    const line = Math.max(range.start, range.end)
    const already = useCodeReviewStore.getState().pulls[url]?.drafts
      .some((d) => d.path === path && d.side === side && d.line === line && d.editing !== undefined)
    if (!already) addDraft(url, { id: crypto.randomUUID(), head, path, side, line, ...(first < line && { startLine: first }), body: "", editing: "" })
  }, [url, head, addDraft])

  const loadFile = useCallback(async (file: FileChange) => {
    const { previousPath, status } = byPath.get(file.path) ?? file as FileChange & { previousPath?: string }
    const { before, after } = await client.fetchQuery({
      queryKey: codeReviewKeys.file(url, file.path, head, base),
      queryFn: () => api.reviewFile({ url, path: file.path, previousPath, status, head, base }),
      staleTime: Infinity,
    })
    return { oldFile: { name: previousPath ?? file.path, contents: before }, newFile: { name: file.path, contents: after } }
  }, [byPath, client, url, head, base])

  const viewedLabel = intl.formatMessage({ id: "codeReview.viewed", defaultMessage: "Viewed" })
  const extras = useMemo<ReviewExtras>(() => ({
    annotations, folded, onAddComment, loadFile,
    render: (path, key) => (
      <div data-review-line={key} className="space-y-2 px-3 py-2">
        {cards.get(path)?.lines.get(key)?.map((card) => <DiffCard key={card.id} card={card} actions={actions} />)}
      </div>
    ),
    headerAction: ({ path }) => (
      <label className="flex shrink-0 cursor-pointer items-center gap-1.5 pl-1 text-muted-foreground hover:text-foreground">
        <Checkbox className="size-3.5" checked={folded.has(path)} aria-label={`${viewedLabel}: ${path}`}
          onCheckedChange={(on) => setViewed(url, path, on === true ? byPath.get(path)?.sha ?? "" : null)} />
        {viewedLabel}
      </label>
    ),
    note: ({ path }) => {
      const file = byPath.get(path)
      const loose = cards.get(path)?.loose
      const empty = file && !file.patch
      if (!loose?.length && !empty) return null
      return (
        <div className="space-y-2 px-3 py-2">
          {empty && <p className="flex items-center gap-2 text-xs text-muted-foreground">
            {file.missing === "binary" ? <FormattedMessage id="codeReview.file.binary" defaultMessage="This file has no text to compare." />
              : file.missing ? <FormattedMessage id="codeReview.file.failed" defaultMessage="This file is too large to show here." />
              : <FormattedMessage id="codeReview.file.renamed" defaultMessage="Renamed from {path}" values={{ path: file.previousPath ?? path }} />}
            {file.missing && <GithubLink url={`${url}/files`} />}
          </p>}
          {loose?.map((card) => <DiffCard key={card.id} card={card} actions={actions} />)}
        </div>
      )
    },
  }), [annotations, folded, onAddComment, loadFile, cards, actions, byPath, viewedLabel, setViewed, url])

  return (
    <ReviewSurface
      rootPath=""
      loadedFiles={shown}
      refs={REFS}
      error={error}
      isRefreshing={refreshing}
      onRefresh={onRefresh}
      extras={extras}
      jump={jump}
      renderToolbar={(controls, _totals, pager) => (
        <div className="flex h-9 items-center gap-3 border-b border-border/40 pl-3 pr-2 text-xs text-muted-foreground">
          {pager}
          {!!shown?.length && <span className="shrink-0 tabular-nums">
            <FormattedMessage id="codeReview.viewedCount" defaultMessage="{viewed}/{total} viewed" values={{ viewed: folded.size, total: shown.length }} />
          </span>}
          {changes?.truncated && <span className="flex min-w-0 items-center gap-1.5 text-status-warn">
            <span className="truncate"><FormattedMessage id="codeReview.truncated" defaultMessage="Only the first 3,000 files" /></span><GithubLink url={`${url}/files`} />
          </span>}
          <DiffToolbarControls {...controls} className="ml-auto" />
        </div>
      )}
    />
  )
}

function GithubLink({ url }: { url: string }) {
  return (
    <button type="button" className="inline-flex shrink-0 items-center gap-1 text-foreground hover:underline" onClick={() => openExternalUrl(url)}>
      <FormattedMessage id="project.pull.viewOnGitHub" defaultMessage="View on GitHub" /><ExternalLink className="size-3" />
    </button>
  )
}
