import type { UIMessage } from 'ai'
import { useContext, useState, type ReactNode } from 'react'
import { FormattedMessage } from 'react-intl'
import { ListTreeIcon } from 'lucide-react'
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
import { Reasoning, ReasoningContent, ReasoningTrigger } from '@/components/ai-elements/reasoning'
import type { ConfirmationProps } from '@/components/ai-elements/confirmation'
import type { ToolPart } from '@/components/ai-elements/tool'
import { isToolPart } from '../toolParentUtils'
import type { ToolPartLike } from '../toolName'
import { normalizeToolState } from '../toolState'
import { ToolReviewContext } from '../tool-review-context'
import { buildToolGroupSummary } from './buildToolGroupSummary'
import { CompactToolCall } from './CompactToolCall'
import type { PermissionDecide } from '../permission-utils'
import { isCodeProgramTool } from '../codeProgram'
import { TodoWriteRenderer, isTodoWriteTool } from '../TodoWriteRenderer'
import { ImageReadRenderer } from '../ImageReadRenderer'
import { ReadImagesRow, toolImagesOf, uniqueToolImages } from '../ReadImages'
import { useResettableState } from '@/hooks/useResettableState'

type MessagePart = UIMessage['parts'][number]

type ToolInvocationPart = ToolPartLike & {
  state?: string
  result?: ToolPart['output']
  output?: ToolPart['output']
  errorText?: string
  approval?: NonNullable<ConfirmationProps['approval']>
  toolCallId?: string
}

interface ToolCallGroupProps {
  parts: MessagePart[]
  partIndices: number[]
  messageId: string
  renderProgram: (partIndex: number) => ReactNode
  hasPendingApproval?: boolean
  onPermissionDecide: PermissionDecide
}

const isReasoningPart = (part: MessagePart): part is MessagePart & { type: 'reasoning'; text: string } =>
  part.type === 'reasoning'

/** Build the collapsed one-line summary, e.g. "Thought · Read 2 files, ran 1 command". */
function buildGroupSummary(toolParts: ToolInvocationPart[], reasoningCount: number): string {
  const chunks: string[] = []
  if (reasoningCount > 0) chunks.push('Thought')
  if (toolParts.length > 0) chunks.push(buildToolGroupSummary(toolParts))
  return chunks.join(' · ') || 'Worked'
}

/** Renders one part inside a work group: a compact tool row, or a foldable thought. */
function GroupItem({
  part,
  partIndex,
  messageId,
  onPermissionDecide,
  renderProgram,
  standalone = false,
}: {
  part: MessagePart
  partIndex: number
  messageId: string
  onPermissionDecide: ToolCallGroupProps['onPermissionDecide']
  renderProgram: ToolCallGroupProps['renderProgram']
  /** Drawn in place of a group of one, so no summary row carries its images. */
  standalone?: boolean
}) {
  if (isToolPart(part) && isCodeProgramTool(part as ToolPartLike)) {
    return renderProgram(partIndex)
  }
  // A todo update reads as the list it set, here as when it stands alone.
  if (isToolPart(part) && isTodoWriteTool(part as ToolPartLike)) {
    return <TodoWriteRenderer toolPart={part as ToolInvocationPart} messageId={messageId} partIndex={partIndex} />
  }
  // A call with pictures (a Read of an image, a screenshot) standing alone (a
  // group of one) keeps them in view, as a folded group would. Inside an opened
  // group it is a plain row; opening the row shows them.
  const images = standalone && isToolPart(part) ? toolImagesOf(part as ToolInvocationPart) : []
  if (images.length > 0) {
    return (
      <ImageReadRenderer
        toolPart={part as ToolInvocationPart}
        images={images}
        messageId={messageId}
        partIndex={partIndex}
        onPermissionDecide={onPermissionDecide}
      />
    )
  }
  if (isReasoningPart(part)) {
    return (
      <Reasoning empty={!part.text.trim()}>
        <ReasoningTrigger />
        <ReasoningContent>{part.text}</ReasoningContent>
      </Reasoning>
    )
  }
  return (
    <CompactToolCall
      toolPart={part as ToolInvocationPart}
      messageId={messageId}
      partIndex={partIndex}
      onPermissionDecide={onPermissionDecide}
    />
  )
}

export function ToolCallGroup({
  parts,
  partIndices,
  messageId,
  onPermissionDecide,
  renderProgram,
  hasPendingApproval = false,
}: ToolCallGroupProps) {
  const toolParts = parts.filter(isToolPart) as ToolInvocationPart[]
  const states = toolParts.map((p) => normalizeToolState(p.state))
  const reviewingIds = useContext(ToolReviewContext)
  // Which approvals are waiting right now. A new one opens the group; it does
  // not hold the group open, see the note on ToolGroupCollapsible.
  const approvalKey = [
    ...(hasPendingApproval ? ['nested'] : []),
    ...toolParts
      .filter((_, i) => states[i] === 'approval-requested')
      .map((p, i) => p.approval?.id ?? p.toolCallId ?? `part-${i}`),
  ].join('|')
  const hasApproval = approvalKey !== ''
  const [open, setOpen, resetOpen] = useResettableState(hasApproval)
  // True while the group is open only because an approval opened it, so it can
  // fold itself again once that approval is settled.
  const [openedForApproval, setOpenedForApproval, resetOpenedForApproval] = useResettableState(hasApproval)
  const [seenApprovalKey, setSeenApprovalKey] = useState(approvalKey)
  if (approvalKey !== seenApprovalKey) {
    setSeenApprovalKey(approvalKey)
    if (hasApproval && !open) {
      resetOpen(true)
      resetOpenedForApproval(true)
    } else if (!hasApproval && openedForApproval) {
      resetOpen(false)
      resetOpenedForApproval(false)
    }
  }
  const handleOpenChange = (next: boolean) => {
    setOpen(next)
    setOpenedForApproval(false)
  }
  // Single item: render directly without the group wrapper.
  if (parts.length === 1 && !isCodeProgramTool(parts[0] as ToolPartLike)) {
    return (
      <GroupItem
        standalone
        part={parts[0]}
        partIndex={partIndices[0]}
        messageId={messageId}
        onPermissionDecide={onPermissionDecide}
        renderProgram={renderProgram}
      />
    )
  }

  const reasoningCount = parts.filter(isReasoningPart).length
  const isRunning = (s: (typeof states)[number]) => s === 'input-streaming' || s === 'input-available'
  const running = states.some(isRunning)
  const reviewing = toolParts.some(
    (p, i) => isRunning(states[i]) && p.toolCallId !== undefined && reviewingIds.has(p.toolCallId),
  )
  const failed = states.filter((s) => s === 'output-error').length
  const summary = buildGroupSummary(toolParts, reasoningCount)
  // Images the group read or produced stay in view while it is folded: small
  // beside the summary on desktop, a gallery under it on a phone. Opened, they
  // go: each row shows its images when that row is opened.
  const images = open ? [] : uniqueToolImages(toolParts)

  return (
    <ToolGroupCollapsible open={open} onOpenChange={handleOpenChange}>
      <ReadImagesRow images={images}>
        <TraceCollapsibleTrigger>
          <TraceLine status={running ? 'running' : undefined}>
            <TraceIcon>
              <ListTreeIcon />
            </TraceIcon>
            <TraceTitle>{summary}</TraceTitle>
            {reviewing && (
              <TraceDescription>
                <FormattedMessage id="editor.tool.reviewing" defaultMessage="Reviewing" />
              </TraceDescription>
            )}
            {failed > 0 && !running && (
              <TraceDescription className="text-status-error">
                <FormattedMessage
                  id="editor.tool.failedCount"
                  defaultMessage="{count} failed"
                  values={{ count: failed }}
                />
              </TraceDescription>
            )}
          </TraceLine>
        </TraceCollapsibleTrigger>
      </ReadImagesRow>
      <TraceCollapsibleContent>
        <Trace>
          {parts.map((part, i) => (
            <GroupItem
              key={`${messageId}-${partIndices[i]}`}
              part={part}
              partIndex={partIndices[i]}
              messageId={messageId}
              onPermissionDecide={onPermissionDecide}
              renderProgram={renderProgram}
            />
          ))}
        </Trace>
      </TraceCollapsibleContent>
    </ToolGroupCollapsible>
  )
}

/**
 * The group's open state (held by ToolCallGroup, whose folded summary depends on
 * it): closed unless the person opens it, or a step in it starts waiting on an
 * approval (so the question is in view). An approval opens the group once and
 * folds it again when it is settled, provided the person hasn't touched it.
 *
 * It must not pin the group open. After a click on Allow the row shows the answer
 * at once (optimistically), but the server keeps the part at `approval-requested`
 * until the tool actually runs, sometimes for good — pinning on that state left
 * a group the person could not fold.
 *
 * It does not open while a step runs. The step streaming right now always sits
 * outside the group (segmentMessageParts keeps the active tail as its own
 * segment), so a running step in here is an older parallel call that hasn't
 * returned yet — opening for it popped an already-folded group open mid-turn.
 * The header's shimmer says the group is still working.
 */
function ToolGroupCollapsible({
  open,
  onOpenChange,
  children,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  children: ReactNode
}) {
  return (
    <Trace>
      <TraceCollapsible open={open} onOpenChange={onOpenChange}>
        {children}
      </TraceCollapsible>
    </Trace>
  )
}
