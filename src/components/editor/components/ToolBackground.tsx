import { useEffect, useState } from 'react';
import { FormattedMessage, useIntl } from 'react-intl';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ArrowDownToLineIcon, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { TraceDescription, TraceLine } from '@/components/ui/trace';
import { agentSessionKeys, useOperonTask } from '@/lib/agent-session-queries';
import { useChatRef } from '@/lib/chat-api-context';
import type { ChatRef } from '@/lib/chat-ref';
import * as agent from '../agent/agentControl';
import { useChatDbId, useChatProviderId } from './chat-db-id-context';
import { useToolExecutionId } from './tool-detach-context';

/** A program or a sub-agent is offered from its first moment; one that ends at once should not flash a button. */
const SHOW_AFTER_MS = 1_500;

/** Beside the row of a running call that can go on in the background; nothing for any other. */
export function MoveToBackground({ toolCallId }: { toolCallId: string | undefined }) {
  const executionId = useToolExecutionId(toolCallId);
  const chat = useChatRef(useChatDbId());
  if (!executionId || !toolCallId || !chat) return null;
  return <MoveToBackgroundButton key={executionId} executionId={executionId} chat={chat} toolCallId={toolCallId} />;
}

function MoveToBackgroundButton({ chat, toolCallId, executionId }: { chat: ChatRef; toolCallId: string; executionId: string }) {
  const intl = useIntl();
  const providerId = useChatProviderId();
  const queryClient = useQueryClient();
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setShown(true), SHOW_AFTER_MS);
    return () => clearTimeout(timer);
  }, []);
  const move = useMutation({
    mutationFn: () => agent.tasksDetach(chat, toolCallId, executionId),
    onSuccess: (result) => {
      if (result.moved) return queryClient.invalidateQueries({ queryKey: agentSessionKeys.section(providerId, chat, 'tasks') });
      if (result.reason === 'capacity') {
        toast.info(intl.formatMessage({ id: 'editor.tool.backgroundFull', defaultMessage: 'All background slots are in use. This tool is still running here. Try again later.' }));
      } else if (result.reason === 'input') {
        toast.info(intl.formatMessage({ id: 'editor.tool.backgroundNeedsInput', defaultMessage: 'Answer the pending request before moving this tool to the background.' }));
      } else if (result.reason === 'output') {
        toast.error(intl.formatMessage({ id: 'editor.tool.backgroundOutputFailed', defaultMessage: 'Could not save the output. This tool is still running here.' }));
      } else if (result.reason === 'failed') {
        toast.error(intl.formatMessage({ id: 'editor.tool.moveToBackgroundFailed', defaultMessage: 'Could not move it to the background' }));
      }
    },
    onError: (error) => toast.error(
      intl.formatMessage({ id: 'editor.tool.moveToBackgroundFailed', defaultMessage: 'Could not move it to the background' }),
      { description: error.message },
    ),
  });
  if (!shown) return null;
  // The call's result, and with it the row's own mark, waits for the calls made alongside it.
  if (move.data?.moved) {
    return <TraceLine className="shrink-0"><BackgroundTail toolCallId={toolCallId} taskId={move.data.taskId} /></TraceLine>;
  }
  if (move.data?.reason === 'unavailable') return null;
  return (
    <Button
      type="button"
      size="xs"
      variant="ghost"
      className="text-muted-foreground"
      disabled={move.isPending}
      onClick={() => move.mutate()}
    >
      {move.isPending ? <Loader2 className="animate-spin" /> : <ArrowDownToLineIcon />}
      <FormattedMessage id="editor.tool.moveToBackground" defaultMessage="Move to background" />
    </Button>
  );
}

/** On the row of a call that went on in the background: whether what it started still runs. */
export function BackgroundTail({ toolCallId, taskId }: { toolCallId: string | undefined; taskId?: string }) {
  const task = useOperonTask(useChatProviderId(), useChatDbId(), toolCallId, taskId);
  return (
    <TraceDescription>
      {task?.status === 'running'
        ? <FormattedMessage id="editor.tool.runningInBackground" defaultMessage="Running in background" />
        : <FormattedMessage id="editor.subagent.background" defaultMessage="Background" />}
    </TraceDescription>
  );
}
