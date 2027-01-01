import { lazy, memo, Suspense } from 'react'
import type { MarkdownMention } from '@/lib/markdown-mentions'
import type { MarkdownLineLocation } from '@/lib/markdown-line-target'
import type { UiProgram } from '@shared/ui-program'

export interface RichMarkdownProps {
  children: string
  className?: string
  mode?: 'static' | 'streaming'
  isAnimating?: boolean
  parseIncompleteMarkdown?: boolean
  uiBlocks?: boolean
  uiPrograms?: UiProgram[]
  citations?: boolean
  headingIds?: boolean
  onLocalLink?: (href: string) => boolean
  /** Runs once the document is on the page, to scroll to a heading id or a source line. */
  onContentReady?: (locateLine: (line: number) => MarkdownLineLocation | null) => void
  breaks?: boolean
  codeControls?: boolean
  /** Bare GitHub PR / issue URLs render as chips (see `GithubLinkChip`). */
  githubLinks?: boolean
  /** Decorate supported chat links and preserve authored link labels. */
  chatLinks?: boolean
  /** `@name` for these names renders highlighted (channel members). */
  mentions?: readonly MarkdownMention[]
}

// Words (WASM) is the only renderer; every supported runtime can load WASM.
const WordsMarkdown = lazy(() => import('./words-message-markdown'))

export const RichMarkdown = memo(function RichMarkdown(props: RichMarkdownProps) {
  return (
    // The marker tells a transcript row its height is not the real one yet (MessagesList).
    <Suspense fallback={<span hidden data-markdown-pending="" />}>
      <WordsMarkdown {...props} />
    </Suspense>
  )
})
