import { useState } from 'react'
import { FormattedMessage, useIntl } from 'react-intl'
import { RadarIcon, ShieldAlertIcon } from 'lucide-react'
import {
  Confirmation,
  ConfirmationAction,
  ConfirmationActions,
  ConfirmationTitle,
} from '@/components/ai-elements/confirmation'
import type { ConfirmationProps } from '@/components/ai-elements/confirmation'
import { Tool, ToolContent, ToolInput, ToolLine, ToolOutput, toolTraceStatus } from '@/components/ai-elements/tool'
import type { ToolPart } from '@/components/ai-elements/tool'
import { TraceCollapsibleTrigger, TraceDescription } from '@/components/ui/trace'
import { ToolIcon } from './ToolIcon'
import { builtinTool, describeBuiltinTool } from './builtinTools'
import { ScriptResult } from './ScriptResult'
import { OpenThreadButton, threadSendOf } from './ThreadSend'
import { SurfaceIcon, surfaceOfSubject } from './SurfaceIcon'
import { ApprovalSubjectTitle, siteName } from '../ApprovalSubjectTitle'
import { toolSurfaceOf } from '@shared/tool-rendering/toolSurface'
import { MonitorToolLine } from '../MonitorNotices'
import { isMonitorTool } from '../background-notice'
import { FileOpenProvider } from '@/lib/file-open-context'
import { toolEnvironment } from '../toolEnvironment'
import { ReadImageLarge, imageReadPathOf } from '../ReadImages'
import {
  displayToolName,
  getToolDisplayName,
  getToolDescription,
  formatToolDisplayName,
  readString,
  unwrapToolEnvelope,
  type ToolPartLike,
} from '../toolName'
import { normalizeToolState } from '../toolState'
import { useToolReviewing } from '../tool-review-context'
import { movedToBackground, useToolDetachable } from '../tool-detach-context'
import { BackgroundTail, MoveToBackground } from '../ToolBackground'
import { hasPatchChanges, ToolInputDiff, useToolInputDiffStats } from '../ToolInputDiff'
import type { PermissionDecide, PermissionOutcome } from '../permission-utils'
import { approvalButtons, partitionApprovalButtons, useApprovalOptions, useApprovalSubject } from '../approval-options'
import { ApprovalRulesHint } from '../ApprovalRulesHint'
import { getOptimisticPermissionOutcome, type OptimisticPermissionDecision } from '../optimisticPermission'

interface CompactToolCallProps {
  toolPart: ToolInvocationPart
  messageId: string
  partIndex: number
  onPermissionDecide: PermissionDecide
}

type ToolInvocationPart = ToolPartLike & {
  state?: string
  result?: ToolPart['output']
  output?: ToolPart['output']
  errorText?: string
  approval?: NonNullable<ConfirmationProps['approval']>
  toolCallId?: string
}

export function CompactToolCall({ toolPart, onPermissionDecide }: CompactToolCallProps) {
  const intl = useIntl()
  const environment = toolEnvironment(toolPart)
  const serverState = normalizeToolState(toolPart.state)
  const rawInput = (toolPart.args || toolPart.input || {}) as Record<string, unknown>
  const output = toolPart.result ?? toolPart.output
  const hasOutput = output !== undefined && output !== null
  const imagePath = imageReadPathOf(toolPart)
  const { toolName, input: displayInput } = unwrapToolEnvelope(getToolDisplayName(toolPart), rawInput)

  const approvalId = toolPart.approval?.id ?? toolPart.toolCallId
  const agentOptions = useApprovalOptions(approvalId)
  const subject = useApprovalSubject(approvalId)
  const { rejects, allows } = partitionApprovalButtons(approvalButtons(agentOptions, intl))
  const [optimisticDecision, setOptimisticDecision] = useState<OptimisticPermissionDecision | null>(null)
  const optimisticOutcome = getOptimisticPermissionOutcome(approvalId, optimisticDecision)
  const state = optimisticOutcome && serverState === 'approval-requested' ? 'approval-responded' : serverState

  const needsApproval = state === 'approval-requested'
  const reviewing = useToolReviewing(toolPart.toolCallId) && toolTraceStatus(state) === 'running'

  // A call that can still be moved is running, whatever the output it has streamed makes its state say.
  const detachable = useToolDetachable(toolPart.toolCallId)

  const baseApproval: ConfirmationProps['approval'] = toolPart.approval ?? (approvalId ? { id: approvalId } : undefined)
  const approval =
    optimisticOutcome && baseApproval ? { ...baseApproval, approved: optimisticOutcome !== 'deny' } : baseApproval

  const handlePermissionDecide = (
    outcome: PermissionOutcome,
    updatedInput?: Record<string, unknown>,
    optionId?: string,
  ) => {
    if (!approvalId) return
    const decision: OptimisticPermissionDecision = {
      approvalId,
      outcome: outcome === 'deny' ? 'deny' : 'allow',
    }
    setOptimisticDecision(decision)
    void onPermissionDecide(approvalId, outcome, updatedInput, optionId).then((accepted) => {
      if (accepted) return
      setOptimisticDecision((current) => (current === decision ? null : current))
    })
  }

  const lowerToolName = toolName.toLowerCase()
  const shouldUseDiffView =
    lowerToolName === 'edit' ||
    lowerToolName === 'write' ||
    lowerToolName === 'tool-edit' ||
    lowerToolName === 'tool-write' ||
    lowerToolName === 'replace' ||
    lowerToolName === 'write_file' ||
    lowerToolName === 'patch'

  const isMonitor = isMonitorTool(toolName)
  // A Monitor's row names the watch (what the model said it is for) rather than the command.
  const monitorDescription =
    isMonitor && typeof displayInput.description === 'string' && displayInput.description.trim()
      ? displayInput.description.trim()
      : undefined

  // Codex can finish with different changes from the initial in-progress input.
  const completedPatch =
    lowerToolName === 'patch' && hasPatchChanges(output) && output.status === 'completed' ? output : undefined
  const previewInput = completedPatch ?? displayInput
  const patchOutputShown =
    completedPatch && Object.keys(completedPatch).every((key) => key === 'status' || key === 'changes')
  const builtin = builtinTool(toolName)
  const commandDescription =
    monitorDescription ??
    (builtin?.fields ? describeBuiltinTool(builtin, previewInput) : getToolDescription(lowerToolName, previewInput))
  // Operon's own tools read as an action ("List threads"), not `external_agent · list`.
  const toolLabel = builtin?.label ? intl.formatMessage(builtin.label) : formatToolDisplayName(toolName)
  // A script is a step of what the model said it does, on the app or site it did it to.
  const isScript = builtin?.script === true
  const scriptTitle = isScript ? commandDescription : undefined
  const scriptCode = isScript ? readString(displayInput, ['code', 'source']) : undefined
  // A card the host raised on its own has no tool behind it: the row is what it asked about.
  const hostCardName =
    subject && toolPart.toolCallId === approvalId
      ? (subject.app?.name ?? (subject.origin ? siteName(subject.origin) : undefined))
      : undefined
  const surface = (isScript ? toolSurfaceOf(output) : undefined) ?? surfaceOfSubject(subject)
  // Asked about the script itself, the script is the thing to read before answering.
  const approvalDetail = subject ? subject.detail : (scriptCode ?? commandDescription)
  const diffStats = useToolInputDiffStats(toolName, displayInput, state !== 'input-streaming')

  const threadSend = threadSendOf(toolName, displayInput, {
    output,
    errorText: toolPart.errorText,
    finished: toolTraceStatus(state) !== 'running' && !needsApproval,
  })
  const sentTo =
    threadSend?.to &&
    intl.formatMessage({ id: 'editor.tool.threadSent', defaultMessage: 'Messaged "{title}"' }, { title: threadSend.to })

  const lineProps = {
    icon: isMonitor ? (
      <RadarIcon className="shrink-0" />
    ) : surface ? (
      <SurfaceIcon surface={surface} />
    ) : (
      <ToolIcon toolName={toolName} />
    ),
    name:
      hostCardName ?? scriptTitle ?? sentTo ?? (environment ? toolLabel + ' · ' + environment.environment : toolLabel),
    description: hostCardName || scriptTitle ? undefined : (threadSend?.refused ?? commandDescription),
    status: detachable ? ('running' as const) : toolTraceStatus(state),
    trailing: reviewing ? (
      <TraceDescription className="shrink-0">
        <FormattedMessage id="editor.tool.reviewing" defaultMessage="Reviewing" />
      </TraceDescription>
    ) : state === 'output-denied' ? (
      <TraceDescription>
        <FormattedMessage id="editor.confirm.denied" defaultMessage="Denied" />
      </TraceDescription>
    ) : movedToBackground(output) ? (
      <BackgroundTail toolCallId={toolPart.toolCallId} />
    ) : diffStats && (diffStats.additions > 0 || diffStats.deletions > 0) ? (
      <span className="inline-flex shrink-0 items-center gap-1 font-mono text-xs tabular-nums">
        {diffStats.additions > 0 && <span className="text-diff-add">+{diffStats.additions}</span>}
        {diffStats.deletions > 0 && <span className="text-diff-remove">-{diffStats.deletions}</span>}
      </span>
    ) : undefined,
  }

  // Once armed, a watch outlives its call: that row reads the watch's live state.
  const line =
    isMonitor && state === 'output-available' ? (
      <MonitorToolLine toolCallId={toolPart.toolCallId} {...lineProps} />
    ) : (
      <ToolLine {...lineProps} />
    )

  const card = (
    <div className="flex min-w-0 flex-col gap-2">
      <Tool data-tool-state={state}>
        <div className="flex min-w-0 items-center gap-1">
          <TraceCollapsibleTrigger>{line}</TraceCollapsibleTrigger>
          <MoveToBackground toolCallId={toolPart.toolCallId} />
          {threadSend?.to && threadSend.threadId && <OpenThreadButton threadId={threadSend.threadId} />}
        </div>
        <ToolContent>
          {isScript ? (
            <ScriptResult
              toolName={toolName}
              code={scriptCode}
              output={output}
              errorText={toolPart.errorText}
              finished={toolTraceStatus(state) !== 'running' && !needsApproval}
            />
          ) : (
            <>
              {/* The row names the tool for people; the exact id stays here for debugging. */}
              {toolLabel !== displayToolName(toolName) && (
                <p className="break-all font-mono text-[11px] text-muted-foreground" data-testid="tool-raw-name">
                  {toolName}
                </p>
              )}
              {shouldUseDiffView ? (
                <ToolInputDiff toolName={toolName} input={previewInput} />
              ) : (
                <ToolInput input={displayInput} />
              )}
              {/* A Read of an image: the picture, read again from disk, in place of its "[image]" result. */}
              {imagePath !== null ? (
                <ReadImageLarge path={imagePath} />
              ) : (
                ((hasOutput && !patchOutputShown) || toolPart.errorText) && (
                  <ToolOutput output={output} errorText={toolPart.errorText} />
                )
              )}
            </>
          )}
        </ToolContent>
      </Tool>

      {/* A pending approval is a question for the person, not a step, so it sits
          under the line as an Item rather than inside the collapsible. */}
      {needsApproval && (
        <Confirmation
          approval={approval}
          state={state}
          size="sm"
          className="flex-col flex-nowrap items-stretch gap-2.5 px-3 py-2.5"
        >
          <ConfirmationTitle className="flex w-full min-w-0 flex-nowrap items-center gap-2 text-sm font-medium">
            {subject && surface ? (
              <SurfaceIcon surface={surface} className="size-5" />
            ) : (
              <ShieldAlertIcon className="size-4 shrink-0 text-status-warn" />
            )}
            <span className="truncate">
              {subject ? (
                <ApprovalSubjectTitle subject={subject} />
              ) : (
                <FormattedMessage
                  id="editor.confirm.allowTool"
                  defaultMessage="Allow {tool}?"
                  values={{ tool: scriptTitle ? toolLabel : lineProps.name }}
                />
              )}
            </span>
          </ConfirmationTitle>
          {/* The thing being decided on, in full: the line above truncates it. */}
          {subject && approvalDetail ? (
            <p className="text-xs text-muted-foreground">{approvalDetail}</p>
          ) : (
            approvalDetail && (
              <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-all rounded-lg border border-border/50 bg-background px-2.5 py-2 font-mono text-xs text-foreground/85 dark:border-border/35">
                {approvalDetail}
              </pre>
            )
          )}
          <div className="flex flex-col gap-1.5">
            <ConfirmationActions className="ml-0 flex-wrap justify-end gap-1.5" data-testid="permission-dialog">
              {rejects.map((opt, i) => (
                <ConfirmationAction
                  key={opt.optionId ?? `reject-${i}`}
                  data-testid={i === 0 ? 'permission-reject-deny' : `permission-reject-${opt.optionId ?? i}`}
                  tone="reject"
                  variant="ghost"
                  className="h-8 px-3 text-xs"
                  onClick={() => handlePermissionDecide(opt.outcome, opt.updatedInput, opt.optionId)}
                >
                  {opt.label}
                </ConfirmationAction>
              ))}
              {/* Primary last, at the right edge where the eye lands: lasting allows
                  sit before it as secondary. */}
              {allows.map((opt, i, arr) => (
                <ConfirmationAction
                  key={opt.optionId ?? `allow-${i}`}
                  data-testid={
                    i === arr.length - 1 ? 'permission-allow-allow' : `permission-allow-${opt.optionId ?? i}`
                  }
                  tone="allow"
                  variant={i === arr.length - 1 ? 'default' : 'secondary'}
                  className="h-8 px-3 text-xs"
                  onClick={() => handlePermissionDecide(opt.outcome, opt.updatedInput, opt.optionId)}
                >
                  {opt.label}
                </ConfirmationAction>
              ))}
            </ConfirmationActions>
            <ApprovalRulesHint options={agentOptions} className="text-right" />
          </div>
        </Confirmation>
      )}
    </div>
  )
  return environment?.remote ? <FileOpenProvider value={null}>{card}</FileOpenProvider> : card
}
