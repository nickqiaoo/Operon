import { useCallback, useEffect, useRef } from 'react'
import type { FileTree, FileTreeRowDecoration, FileTreeRowDecorationContext } from '@pierre/trees'
import { useLatest } from '@/hooks/useLatest'

/**
 * `+28 -10` at the end of a changed file's row, shared by the review tab's
 * changed-files tree and the file browser's tree (while its diff is on).
 */
export interface LineStat {
  additions: number
  deletions: number
}

/**
 * The line counts stay whole and the file name gives way, fading out at its
 * right edge (Codex). Pierre does the opposite by default: the decoration lane
 * is `flex: 1 1 0; overflow: hidden`, so a long name squeezed `+28 -10` down
 * to `8 -10`, while the name kept its middle ellipsis.
 *
 * The fade only shows when the name actually overflows: the name box is a
 * scroll container (`overflow: hidden`), and an animation tied to its own
 * inline scroll timeline only takes effect while that timeline is active,
 * i.e. while there is something to scroll. Same idea as `scroll-fade-y`.
 */
export const LINE_STAT_CSS = `
  [data-item-section='decoration'] {
    flex: 0 0 auto;
    overflow: visible;
    margin-inline-start: auto;
    padding-inline-start: 4px;
    font-variant-numeric: tabular-nums;
  }
  /* inline-flex drops the parts' spaces; the gap stands in for them. */
  [data-item-section='decoration'] > span { overflow: visible; gap: 0.35em; }
  /* Pierre's 6px row gap would open a blank band between the fading name
     and the counts; the fade already separates them. */
  [data-item-type='file'] > [data-item-section='content'] { gap: 0; }

  @keyframes operon-name-fade {
    from, to { mask-image: linear-gradient(to right, black calc(100% - 14px), rgb(0 0 0 / 0.35)); }
  }
  [data-item-type='file'] > [data-item-section='content'] > [data-truncate-container] {
    direction: ltr;
    text-overflow: clip;
    white-space: pre;
    animation: operon-name-fade linear both;
    animation-timeline: scroll(self inline);
  }
  [data-item-type='file'] > [data-item-section='content'] > [data-truncate-container] :is([data-truncate-priority], [data-truncate-container]) {
    display: inline;
    direction: ltr;
    text-overflow: clip;
    overflow: visible;
  }
`

/** Pierre's icon options, also re-applied to make it redraw the stats. */
export const TREE_ICONS = { set: 'complete' as const, colored: true }

/**
 * `+28 -10` beside a changed file, like Codex's review tree. Drawn inside
 * Pierre's shadow DOM, which inherits our custom properties, so the diff
 * tokens keep their light / dark values. A side with no lines is left out.
 */
export function lineStatDecoration(stat: LineStat | undefined): FileTreeRowDecoration | null {
  if (stat == null || (stat.additions === 0 && stat.deletions === 0)) return null
  const parts = [
    ...(stat.additions > 0 ? [{ text: `+${stat.additions}`, color: 'var(--color-diff-add)' }] : []),
    ...(stat.deletions > 0 ? [{ text: `-${stat.deletions}`, color: 'var(--color-diff-remove)' }] : []),
  ]
  return { text: parts.map((part) => part.text).join(' '), parts }
}

/**
 * Pierre's `renderRowDecoration` for line counts. Pierre keeps the renderer
 * from its first render, so this one is stable and reads the latest stats
 * through a ref. Keys are tree paths, which for files match git's paths.
 */
export function useLineStatRenderer(lineStats: ReadonlyMap<string, LineStat> | null | undefined) {
  const lineStatsRef = useLatest(lineStats)
  return useCallback(
    ({ item }: FileTreeRowDecorationContext) =>
      item.kind === 'file' ? lineStatDecoration(lineStatsRef.current?.get(item.path)) : null,
    [lineStatsRef],
  )
}

/**
 * Same paths, new line counts (a file edited again, the diff toggled): Pierre
 * has no call to redraw decorations, so re-apply the unchanged icons, which
 * redraws the rows.
 */
export function useRedrawOnLineStats(model: FileTree, lineStats: ReadonlyMap<string, LineStat> | null | undefined) {
  // The first render already drew the stats it was created with.
  const drawnRef = useRef(lineStats)
  useEffect(() => {
    if (lineStats === drawnRef.current) return
    drawnRef.current = lineStats
    model.setIcons(TREE_ICONS)
  }, [model, lineStats])
}
