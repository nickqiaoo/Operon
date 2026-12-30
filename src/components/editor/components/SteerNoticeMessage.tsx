import { FormattedMessage } from 'react-intl'
import { TerminalIcon, PuzzleIcon, InboxIcon } from 'lucide-react'
import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceDescription,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from '@/components/ui/trace'
import { CodeBlock, CodeBlockContent } from '@/components/ui/code-block'

/**
 * Events the agent runtime steers into the conversation on its own.
 *
 * The framework delivers them as user-role messages because that is the only way text
 * reaches the model mid-turn — but nobody typed them, and it says so itself: every one
 * carries a `[system: automated event, NOT a message from the user...]` stamp aimed at
 * stopping the model from reading them as approval. Painting them as user bubbles
 * contradicts that stamp on screen: the user sees messages they never sent, which is
 * exactly the confusion the stamp exists to prevent.
 *
 * So they get a quiet system notice instead. Three tags come through this path (see
 * `renderSteerText` in agents-core/src/loop/steer.ts):
 *
 *   <background-task-done taskId=… toolCallId=…>   a background task settled
 *   <extension-message from=… …>                   an extension spoke
 *   <external-message source=… id=… …>     another party's text, verbatim
 *
 * `user` / `user_follow_up` origins render as bare text and never reach here — those
 * really are the user talking.
 */

type SteerKind = 'background' | 'extension' | 'external'

interface SteerNotice {
  readonly kind: SteerKind
  /** Task id / extension id / source — whatever names the origin. */
  readonly origin: string
  /** First line of the body: the human-readable outcome. */
  readonly headline: string
  /** Everything after the headline, minus instructions written for the model. */
  readonly detail: string
  readonly failed: boolean
}

const TAGS: Record<SteerKind, string> = {
  background: 'background-task-done',
  extension: 'extension-message',
  external: 'external-message',
}

/** The stamp `renderSteerText` prepends. It is guidance for the model, noise for a reader. */
const SYSTEM_STAMP = /^\[system:[\s\S]*?\]\s*/

/**
 * Lines addressed to the model, not to the user: they name the tool call that would fetch
 * the rest. The user has the log path right above and a UI to click, so they are dropped.
 */
const MODEL_INSTRUCTION = /^(Read (its output|the full answer) with BackgroundOutput\()/

/**
 * A task that ended badly. `completed` is the only clean terminal status; the rest
 * (`failed`, `timed_out`, `killed`, `lost`, `paused`) all mean it did not finish its job.
 * Matched on the headline that `buildTerminalSummary` writes — `"<description> <status>
 * (exit code N)."` — rather than on a status field, because the tag carries prose only.
 */
const FAILURE = /\b(failed|timed out|was killed|lost|paused)\b/i

function attr(tag: string, name: string, text: string): string | undefined {
  return new RegExp(`<${tag}[^>]*\\b${name}="([^"]*)"`).exec(text)?.[1]
}

/**
 * `renderSteerText` puts the tag first and always closes it. Matching the tag name
 * anywhere instead hijacks ordinary prompts that merely mention it (a task brief
 * saying "strip the `<background-task-done` markers"): the whole prompt became a
 * blank "Done" line and the text the user sent disappeared.
 */
const steerBlock = (tag: string) => new RegExp(`^\\s*<${tag}\\b[^>]*>\\s*([\\s\\S]*?)\\s*</${tag}>`)

function steerKindOf(text: string): { kind: SteerKind; inner: string } | undefined {
  for (const kind of Object.keys(TAGS) as SteerKind[]) {
    const inner = steerBlock(TAGS[kind]).exec(text)?.[1]
    if (inner !== undefined) return { kind, inner }
  }
  return undefined
}

export function parseSteerNotice(text: string): SteerNotice | undefined {
  const match = steerKindOf(text)
  if (!match) return undefined
  const { kind, inner } = match
  const tag = TAGS[kind]

  const body = inner.replace(SYSTEM_STAMP, '').trim()
  const lines = body.split('\n')
  const headline = lines[0]?.trim() ?? ''
  const detail = lines
    .slice(1)
    .filter((line) => !MODEL_INSTRUCTION.test(line.trim()))
    .join('\n')
    .trim()

  const origin =
    (kind === 'background'
      ? attr(tag, 'taskId', text)
      : kind === 'extension'
        ? attr(tag, 'from', text)
        : (attr(tag, 'actor', text) ?? attr(tag, 'source', text))) ?? ''

  return { kind, origin, headline, detail, failed: kind === 'background' && FAILURE.test(headline) }
}

export function isSteerNoticeMessage(text: string): boolean {
  return steerKindOf(text) !== undefined
}

const ICONS: Record<SteerKind, typeof TerminalIcon> = {
  background: TerminalIcon,
  extension: PuzzleIcon,
  external: InboxIcon,
}

export function SteerNoticeMessage({ notice }: { notice: SteerNotice }) {
  const Icon = ICONS[notice.kind]
  const expandable = notice.detail.length > 0
  const failed = notice.kind === 'background' && notice.failed

  // One more step line in the turn (Trace), not a card: the event happened, the
  // agent reacts to it next. A background command reports done or failed.
  const line = (
    <TraceLine status={failed ? 'error' : undefined}>
      <TraceIcon>
        <Icon />
      </TraceIcon>
      <TraceTitle>{notice.headline || notice.origin}</TraceTitle>
      {notice.kind === 'background' && (
        <TraceDescription className={failed ? 'text-status-error' : 'text-status-ok'}>
          {failed ? (
            <FormattedMessage id="editor.steerNotice.failed" defaultMessage="Failed" />
          ) : (
            <FormattedMessage id="editor.steerNotice.done" defaultMessage="Done" />
          )}
        </TraceDescription>
      )}
    </TraceLine>
  )

  if (!expandable) {
    return <Trace className="mt-1">{line}</Trace>
  }

  return (
    <Trace className="mt-1">
      <TraceCollapsible>
        <TraceCollapsibleTrigger>{line}</TraceCollapsibleTrigger>
        <TraceCollapsibleContent className="space-y-2">
          <CodeBlock size="sm">
            <CodeBlockContent wrap className="max-h-64">
              {notice.detail}
            </CodeBlockContent>
          </CodeBlock>
          <p className="text-xs text-muted-foreground">
            <FormattedMessage
              id="editor.steerNotice.automated"
              defaultMessage="Automated event — not a message you sent."
            />
          </p>
        </TraceCollapsibleContent>
      </TraceCollapsible>
    </Trace>
  )
}
