import { useState } from 'react';
import { FormattedMessage } from 'react-intl';
import { CheckIcon, RadarIcon, XIcon } from 'lucide-react';
import {
  Confirmation,
  ConfirmationAccepted,
  ConfirmationAction,
  ConfirmationActions,
  ConfirmationRejected,
  ConfirmationRequest,
  ConfirmationTitle,
} from '@/components/ai-elements/confirmation';
import type { ConfirmationProps } from '@/components/ai-elements/confirmation';
import { Tool, ToolContent, ToolInput, ToolLine, ToolOutput, toolTraceStatus } from '@/components/ai-elements/tool';
import type { ToolPart } from '@/components/ai-elements/tool';
import { TraceCollapsibleTrigger, TraceDescription } from '@/components/ui/trace';
import { ToolIcon } from './ToolIcon';
import { MonitorToolLine } from '../MonitorNotices';
import { isMonitorTool } from '../background-notice';
import { FileOpenProvider } from '@/lib/file-open-context';
import { toolEnvironment } from '../toolEnvironment';
import { ReadImageLarge, imageReadPathOf } from '../ReadImages';
import { getToolDisplayName, getToolDescription, formatToolDisplayName, unwrapToolEnvelope, type ToolPartLike } from '../toolName';
import { normalizeToolState } from '../toolState';
import { useToolReviewing } from '../tool-review-context';
import { movedToBackground, useToolDetachable } from '../tool-detach-context';
import { BackgroundTail, MoveToBackground } from '../ToolBackground';
import { hasPatchChanges, ToolInputDiff, useToolInputDiffStats } from '../ToolInputDiff';
import { extractPermissionOptions, type PermissionOutcome } from '../permission-utils';
import { getOptimisticPermissionOutcome, type OptimisticPermissionDecision } from '../optimisticPermission';

interface CompactToolCallProps {
  toolPart: ToolInvocationPart;
  messageId: string;
  partIndex: number;
  onPermissionDecide: (id: string, outcome: PermissionOutcome, updatedInput?: Record<string, unknown>) => Promise<boolean>;
}

type ToolInvocationPart = ToolPartLike & {
  state?: string;
  result?: ToolPart['output'];
  output?: ToolPart['output'];
  errorText?: string;
  approval?: NonNullable<ConfirmationProps['approval']>;
  toolCallId?: string;
};

export function CompactToolCall({
  toolPart,
  onPermissionDecide,
}: CompactToolCallProps) {
  const environment = toolEnvironment(toolPart);
  const serverState = normalizeToolState(toolPart.state);
  const rawInput = (toolPart.args || toolPart.input || {}) as Record<string, unknown>;
  const output = toolPart.result ?? toolPart.output;
  const hasOutput = output !== undefined && output !== null;
  const imagePath = imageReadPathOf(toolPart);
  // Permission options live on the outer envelope, so they are extracted before
  // unwrapping; only the displayed name/args are unwrapped.
  const { options, displayInput: envelopeInput } = extractPermissionOptions(rawInput);
  const { toolName, input: displayInput } = unwrapToolEnvelope(
    getToolDisplayName(toolPart),
    envelopeInput,
  );

  const approvalId = toolPart.approval?.id ?? toolPart.toolCallId;
  const [optimisticDecision, setOptimisticDecision] = useState<OptimisticPermissionDecision | null>(null);
  const optimisticOutcome = getOptimisticPermissionOutcome(approvalId, optimisticDecision);
  const state = optimisticOutcome && serverState === 'approval-requested'
    ? 'approval-responded'
    : serverState;

  const needsApproval = state === 'approval-requested';
  const reviewing = useToolReviewing(toolPart.toolCallId) && toolTraceStatus(state) === 'running';

  // A call that can still be moved is running, whatever the output it has streamed makes its state say.
  const detachable = useToolDetachable(toolPart.toolCallId);

  const baseApproval: ConfirmationProps['approval'] =
    toolPart.approval ?? (approvalId ? { id: approvalId } : undefined);
  const approval = optimisticOutcome && baseApproval
    ? { ...baseApproval, approved: optimisticOutcome !== 'deny' }
    : baseApproval;

  const handlePermissionDecide = (outcome: PermissionOutcome, updatedInput?: Record<string, unknown>) => {
    if (!approvalId) return;
    const decision: OptimisticPermissionDecision = {
      approvalId,
      outcome: outcome === 'deny' ? 'deny' : 'allow',
    };
    setOptimisticDecision(decision);
    void onPermissionDecide(approvalId, outcome, updatedInput).then((accepted) => {
      if (accepted) return;
      setOptimisticDecision((current) => current === decision ? null : current);
    });
  };

  const lowerToolName = toolName.toLowerCase();
  const shouldUseDiffView = lowerToolName === 'edit' || lowerToolName === 'write' ||
    lowerToolName === 'tool-edit' || lowerToolName === 'tool-write' ||
    lowerToolName === 'replace' || lowerToolName === 'write_file' ||
    lowerToolName === 'patch';

  const isMonitor = isMonitorTool(toolName);
  // A Monitor's row names the watch (what the model said it is for) rather than the command.
  const monitorDescription = isMonitor && typeof displayInput.description === 'string' && displayInput.description.trim()
    ? displayInput.description.trim()
    : undefined;

  // Codex can finish with different changes from the initial in-progress input.
  const completedPatch = lowerToolName === 'patch' && hasPatchChanges(output) && output.status === 'completed'
    ? output : undefined;
  const previewInput = completedPatch ?? displayInput;
  const patchOutputShown = completedPatch && Object.keys(completedPatch).every(key => key === 'status' || key === 'changes');
  const commandDescription = monitorDescription ?? getToolDescription(lowerToolName, previewInput);
  const diffStats = useToolInputDiffStats(toolName, displayInput, state !== 'input-streaming');

  const lineProps = {
    icon: isMonitor ? <RadarIcon className="shrink-0" /> : <ToolIcon toolName={toolName} />,
    name: environment ? formatToolDisplayName(toolName) + ' · ' + environment.environment : formatToolDisplayName(toolName),
    description: commandDescription,
    status: detachable ? 'running' as const : toolTraceStatus(state),
    trailing: reviewing ? (
      <TraceDescription className="shrink-0"><FormattedMessage id="editor.tool.reviewing" defaultMessage="Reviewing" /></TraceDescription>
    ) : state === 'output-denied' ? (
      <TraceDescription><FormattedMessage id="editor.confirm.denied" defaultMessage="Denied" /></TraceDescription>
    ) : movedToBackground(output) ? (
      <BackgroundTail toolCallId={toolPart.toolCallId} />
    ) : diffStats && (diffStats.additions > 0 || diffStats.deletions > 0) ? (
      <span className="inline-flex shrink-0 items-center gap-1 font-mono text-xs tabular-nums">
        {diffStats.additions > 0 && <span className="text-diff-add">+{diffStats.additions}</span>}
        {diffStats.deletions > 0 && <span className="text-diff-remove">-{diffStats.deletions}</span>}
      </span>
    ) : undefined,
  };

  // Once armed, a watch outlives its call: that row reads the watch's live state.
  const line = isMonitor && state === 'output-available'
    ? <MonitorToolLine toolCallId={toolPart.toolCallId} {...lineProps} />
    : <ToolLine {...lineProps} />;

  const card = (
    <div className="flex min-w-0 flex-col gap-2">
      <Tool data-tool-state={state}>
        <div className="flex min-w-0 items-center gap-1">
          <TraceCollapsibleTrigger>{line}</TraceCollapsibleTrigger>
          <MoveToBackground toolCallId={toolPart.toolCallId} />
        </div>
        <ToolContent>
          {shouldUseDiffView ? (
            <ToolInputDiff toolName={toolName} input={previewInput} />
          ) : (
            <ToolInput input={displayInput} />
          )}
          {/* A Read of an image: the picture, read again from disk, in place of its "[image]" result. */}
          {imagePath !== null ? (
            <ReadImageLarge path={imagePath} />
          ) : ((hasOutput && !patchOutputShown) || toolPart.errorText) && (
            <ToolOutput output={output} errorText={toolPart.errorText} />
          )}
        </ToolContent>
      </Tool>

      {/* A pending approval is a question for the person, not a step, so it sits
          under the line as an Item rather than inside the collapsible. */}
      {needsApproval && (
        <Confirmation
          approval={approval}
          state={state}
          icon={<ToolIcon toolName={toolName} className="size-4 text-muted-foreground" />}
          size="xs"
          className="@container flex-nowrap gap-1.5 px-2 py-1"
        >
          <ConfirmationTitle className="block w-full truncate text-xs @max-[18rem]:sr-only" title="Permission required">
            <ConfirmationRequest>
              {environment ? 'Approval · ' + environment.environment : 'Approval'}
            </ConfirmationRequest>
            <ConfirmationAccepted>
              <CheckIcon className="size-4 text-status-ok" />
              <span><FormattedMessage id="editor.confirm.accepted" defaultMessage="Accepted" /></span>
            </ConfirmationAccepted>
            <ConfirmationRejected>
              <XIcon className="size-4 text-status-error" />
              <span><FormattedMessage id="editor.confirm.rejected" defaultMessage="Rejected" /></span>
            </ConfirmationRejected>
          </ConfirmationTitle>
          <ConfirmationActions
            className="min-w-0 flex-nowrap justify-start gap-1 overflow-x-auto p-1"
            data-testid="permission-dialog"
          >
            {options.filter(o => o.tone === 'reject').map((opt, i) => (
              <ConfirmationAction
                key={`reject-${i}`}
                data-testid={`permission-reject-${opt.outcome}`}
                tone="reject"
                variant="outline"
                className="h-9 px-2 text-xs"
                onClick={() => handlePermissionDecide(opt.outcome, opt.updatedInput)}
              >
                {opt.label}
              </ConfirmationAction>
            ))}
            {options.filter(o => o.tone === 'allow').map((opt, i) => (
              <ConfirmationAction
                key={`allow-${i}`}
                data-testid={`permission-allow-${opt.outcome}`}
                tone="allow"
                // One solid button: the plain allow. "Allow always" and the like
                // sit beside it as secondary so the default choice reads first.
                variant={i === 0 ? 'default' : 'secondary'}
                className="h-9 px-2 text-xs"
                onClick={() => handlePermissionDecide(opt.outcome, opt.updatedInput)}
              >
                {opt.label}
              </ConfirmationAction>
            ))}
          </ConfirmationActions>
        </Confirmation>
      )}
    </div>
  );
  return environment?.remote ? <FileOpenProvider value={null}>{card}</FileOpenProvider> : card;
}
