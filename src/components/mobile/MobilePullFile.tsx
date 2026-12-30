import { useMemo, useState } from 'react'
import { FormattedMessage, useIntl } from 'react-intl'
import type { FileDiffOptions } from '@pierre/diffs'
import { PatchDiff } from '@pierre/diffs/react'
import { PIERRE_HSCROLL_CSS, PIERRE_PARSE_DIFF_OPTIONS } from '@shared/tool-rendering/diff'
import { PIERRE_HIGHLIGHTER, PIERRE_THEME } from '@shared/tool-rendering/pierre-theme'
import type { PullFile, PullFiles } from '@shared/code-review'
import { DiffCard } from '@/components/code-review/DiffCards'
import { FileNote } from '@/components/code-review/PullChanges'
import type { usePullCards } from '@/components/code-review/use-pull-review'
import type { CommentMeta } from '@/components/editor/comments/useLineComments'
import { Button } from '@/components/ui/button'
import { useLoadPullFile } from '@/lib/code-review-queries'
import { useCodeReviewStore } from '@/stores/code-review-store'
import { useThemeStore } from '@/stores/theme-store'
import {
  fileNavigation,
  MobilePageBar,
  NATIVE_FOOTER_SPACE,
  useFloatingHeaderOffset,
  useNativeFloatingControls,
  type MobileHeaderFooter,
} from './MobileHeader'

/** Drawing more changed lines than this holds a phone up for seconds, so it waits to be asked. */
const HEAVY = 2000

/** One file's diff, with what is said about its lines. Mounted per file. */
export function MobilePullFile({
  url,
  file,
  changes: { files, head, base },
  review: { cards, annotations, seen, actions },
  active,
  keyboardOpen = false,
  onBack,
  onOpen,
}: {
  url: string
  file: PullFile
  changes: PullFiles
  review: ReturnType<typeof usePullCards>
  active: boolean
  keyboardOpen?: boolean
  onBack: () => void
  onOpen: (path: string) => void
}) {
  const intl = useIntl()
  const offset = useFloatingHeaderOffset()
  const nativeFloating = useNativeFloatingControls()
  const loadVersions = useLoadPullFile(url)
  const theme = useThemeStore((s) => s.theme)
  const lines = file.additions + file.deletions
  const [asked, setAsked] = useState(false)
  const options = useMemo<FileDiffOptions<CommentMeta, undefined>>(
    () => ({
      diffStyle: 'unified',
      diffIndicators: 'bars',
      lineDiffType: 'none',
      overflow: 'scroll',
      hunkSeparators: 'line-info',
      disableFileHeader: true,
      themeType: theme,
      theme: PIERRE_THEME,
      preferredHighlighter: PIERRE_HIGHLIGHTER,
      parseDiffOptions: PIERRE_PARSE_DIFF_OPTIONS,
      unsafeCSS: PIERRE_HSCROLL_CSS,
      // The lines between the changes, once they are asked for.
      loadDiffFiles: async () => {
        const { before, after } = await loadVersions({
          path: file.path,
          previousPath: file.previousPath,
          status: file.status,
          head,
          base,
        })
        return {
          oldFile: { name: file.previousPath ?? file.path, contents: before },
          newFile: { name: file.path, contents: after },
        }
      },
    }),
    [theme, loadVersions, file.path, file.previousPath, file.status, head, base],
  )

  const viewed = seen.has(file.path)
  const at = files.indexOf(file)
  // The next one still to look at, from here on and then from the top.
  const next = [...files.slice(at + 1), ...files.slice(0, at)].find(({ path }) => !seen.has(path))
  const go = () => {
    if (!viewed) useCodeReviewStore.getState().setViewed(url, file.path, file.sha)
    if (next) onOpen(next.path)
    else onBack()
  }

  const actionLabel = !next
    ? intl.formatMessage({ id: 'common.done', defaultMessage: 'Done' })
    : viewed
      ? intl.formatMessage({ id: 'codeReview.nextFile', defaultMessage: 'Next file' })
      : intl.formatMessage({ id: 'codeReview.viewedNext', defaultMessage: 'Viewed, next file' })
  const viewedCaption = intl.formatMessage(
    { id: 'codeReview.viewedCount', defaultMessage: '{viewed}/{total} viewed' },
    { viewed: seen.size, total: files.length },
  )
  const nativeFooter: MobileHeaderFooter | undefined =
    nativeFloating && !keyboardOpen
      ? {
          caption: viewedCaption,
          actions: [{ id: 'next', label: actionLabel, onClick: go }],
        }
      : undefined

  return (
    <div className="flex h-full min-h-0 flex-col">
      {active && <MobilePageBar navigation={fileNavigation(file.path, onBack)} footer={nativeFooter} />}
      <div
        className="pierre-hscroll min-h-0 flex-1 overflow-y-auto"
        style={{
          paddingTop: offset ? `calc(${offset} + 0.75rem)` : undefined,
          paddingBottom: nativeFooter && NATIVE_FOOTER_SPACE,
        }}
      >
        <div className="sticky left-0 w-screen">
          <FileNote file={file} loose={cards.get(file.path)?.loose} actions={actions} />
        </div>
        {file.patch &&
          (lines > HEAVY && !asked ? (
            <div className="sticky left-0 flex w-screen flex-col items-center gap-3 px-6 py-16 text-center text-sm text-muted-foreground">
              <p>
                <FormattedMessage
                  id="codeReview.file.heavy"
                  defaultMessage="{count, number} changed lines. Showing them may take a moment."
                  values={{ count: lines }}
                />
              </p>
              <Button variant="secondary" className="h-11 px-5" onClick={() => setAsked(true)}>
                <FormattedMessage id="codeReview.file.show" defaultMessage="Show changes" />
              </Button>
            </div>
          ) : (
            <PatchDiff<CommentMeta>
              patch={file.patch}
              className="pierre-diff-file-view"
              options={options}
              lineAnnotations={annotations.get(file.path)}
              // From the line numbers to the edge of the screen, and still while the code goes sideways under it.
              renderAnnotation={({ metadata }) =>
                metadata && (
                  <div className="sticky left-[var(--diffs-column-number-width,0px)] w-[calc(100vw-var(--diffs-column-number-width,0px))] space-y-2 px-3 py-2">
                    {cards
                      .get(file.path)
                      ?.lines.get(metadata.commentId)
                      ?.map((card) => (
                        <DiffCard key={card.id} card={card} actions={actions} />
                      ))}
                  </div>
                )
              }
            />
          ))}
      </div>
      {!nativeFloating && (
        <div
          className="flex shrink-0 items-center gap-3 border-t border-border/40 pl-4 pr-4 pt-2 group-data-[keyboard-open=true]/mobile-shell:hidden"
          style={{ paddingBottom: 'max(env(safe-area-inset-bottom), 0.5rem)' }}
        >
          <span className="flex-1 text-[13px] tabular-nums text-muted-foreground">{viewedCaption}</span>
          <Button variant="secondary" className="h-11 px-5" onClick={go}>
            {actionLabel}
          </Button>
        </div>
      )}
    </div>
  )
}
