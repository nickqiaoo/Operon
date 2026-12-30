import { useState } from 'react'
import { FormattedMessage } from 'react-intl'
import { AlertTriangle, ChevronDown, ChevronUp, SquarePen, Undo2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

export interface TurnDiffFile {
  path: string
  status: string
  additions: number
  deletions: number
  /** The change may not be this chat's; undoing leaves it out unless picked. */
  uncertain?: boolean
  /** With `uncertain`: it probably isn't, so it is listed apart and not counted. */
  likelyOther?: boolean
}

interface TurnDiffCardProps {
  files: TurnDiffFile[]
  /**
   * Only offered on the newest turn that changed files, where rewinding to the
   * start of the turn is exactly "undo this turn". Older turns rewind from the
   * user message instead, where the checkpoint actually sits.
   */
  onUndo?: () => void
  onReview?: () => void
  className?: string
}

const INITIAL_VISIBLE = 3

function FileRow({ file }: { file: TurnDiffFile }) {
  return (
    <div className="flex items-center justify-between gap-3 px-4 py-2 text-sm">
      <span className="flex min-w-0 items-center gap-1.5">
        <span className="truncate text-foreground/72" title={file.path}>
          {file.path}
        </span>
        {file.uncertain && !file.likelyOther ? (
          <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-status-warn" aria-hidden />
        ) : null}
      </span>
      <span className="shrink-0 text-xs tabular-nums">
        <span className="text-diff-add">+{file.additions}</span>{' '}
        <span className="text-diff-remove">-{file.deletions}</span>
      </span>
    </div>
  )
}

/**
 * Per-turn diff summary card (Codex-style): "Edited N files" with totals, a
 * collapsible per-file list, and Undo (rewind) + Review actions.
 */
export function TurnDiffCard({ files: allFiles, onUndo, onReview, className }: TurnDiffCardProps) {
  const [expanded, setExpanded] = useState(false)
  const [othersShown, setOthersShown] = useState(false)
  const files = allFiles.filter((file) => !file.likelyOther)
  const others = allFiles.filter((file) => file.likelyOther)

  if (files.length === 0) return null

  const totalAdded = files.reduce((sum, f) => sum + f.additions, 0)
  const totalRemoved = files.reduce((sum, f) => sum + f.deletions, 0)
  const visible = expanded ? files : files.slice(0, INITIAL_VISIBLE)
  const hiddenCount = files.length - visible.length

  return (
    <div
      className={cn(
        'rounded-xl border border-border/60 bg-popover/90 shadow-input dark:border-border/35 dark:bg-popover/75',
        className,
      )}
    >
      {/* Header */}
      <div className="flex items-center justify-between gap-2 px-4 py-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-muted/70 text-muted-foreground">
            <SquarePen className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <div className="text-sm font-medium truncate">
              <FormattedMessage
                id="editor.turnDiff.edited"
                defaultMessage="{count, plural, one {Edited # file} other {Edited # files}}"
                values={{ count: files.length }}
              />
            </div>
            <div className="text-xs">
              <span className="text-diff-add">+{totalAdded}</span>{' '}
              <span className="text-diff-remove">-{totalRemoved}</span>
            </div>
          </div>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          {onUndo ? (
            <Button size="sm" variant="ghost" className="h-7 gap-1.5 text-xs" onClick={onUndo}>
              <Undo2 className="h-3.5 w-3.5" />
              <FormattedMessage id="editor.rewind.undo" defaultMessage="Undo" />
            </Button>
          ) : null}
          {onReview ? (
            <Button size="sm" variant="outline" className="h-7 text-xs" onClick={onReview}>
              <FormattedMessage id="tab.review.label" defaultMessage="Review" />
            </Button>
          ) : null}
        </div>
      </div>

      {files.some((file) => file.uncertain) ? (
        <div className="flex items-start gap-2 border-t border-border/40 px-4 py-2 text-xs text-muted-foreground">
          <AlertTriangle className="mt-px h-3.5 w-3.5 shrink-0 text-status-warn" />
          <FormattedMessage
            id="editor.turnDiff.uncertain"
            defaultMessage="Files marked with a warning sign changed while something else was also running here, so those changes may not be from this chat."
          />
        </div>
      ) : null}

      {/* File list */}
      <div className="border-t border-border/40">
        {visible.map((file) => (
          <FileRow key={file.path} file={file} />
        ))}

        {files.length > INITIAL_VISIBLE ? (
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="flex w-full items-center gap-1.5 px-4 py-2 text-xs text-muted-foreground hover:text-foreground transition-colors"
          >
            {expanded ? (
              <>
                <ChevronUp className="h-3.5 w-3.5" />
                <FormattedMessage id="editor.turnDiff.showLess" defaultMessage="Show less" />
              </>
            ) : (
              <>
                <ChevronDown className="h-3.5 w-3.5" />
                <FormattedMessage
                  id="editor.turnDiff.showMore"
                  defaultMessage="Show {count, plural, one {# more file} other {# more files}}"
                  values={{ count: hiddenCount }}
                />
              </>
            )}
          </button>
        ) : null}
      </div>

      {others.length > 0 ? (
        <div className="border-t border-border/40">
          <button
            type="button"
            aria-expanded={othersShown}
            onClick={() => setOthersShown((v) => !v)}
            className="flex w-full items-center gap-1.5 px-4 py-2 text-xs text-muted-foreground hover:text-foreground transition-colors"
          >
            {othersShown ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
            <FormattedMessage
              id="editor.turnDiff.others"
              defaultMessage="{count, plural, one {# more file} other {# more files}} may be from another chat"
              values={{ count: others.length }}
            />
          </button>
          {othersShown ? others.map((file) => <FileRow key={file.path} file={file} />) : null}
        </div>
      ) : null}
    </div>
  )
}
