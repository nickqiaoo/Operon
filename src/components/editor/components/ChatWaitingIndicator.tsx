import { useEffect, useRef, useState } from 'react';
import { FormattedMessage } from 'react-intl';
import type { DisplayMessage } from './voice-messages';
import { cn } from '@/lib/utils';
import { ConversationItem } from '@/components/ai-elements/conversation';
import { Marker, MarkerContent, MarkerIcon } from '@/components/ui/marker';
import { Spinner } from '@/components/ui/spinner';
import { MessageCircleQuestionIcon } from 'lucide-react';
import { useChatPendingInputStore } from '@/stores/chat-pending-input-store';
import type { StreamMessageMetadata } from '@operon/agent-runtime';
import { formatElapsed } from './turn-duration';
import { useChatRef } from '@/lib/chat-api-context';
import { chatKey } from '@/lib/chat-ref';

// Use the visible transcript so internal tool calls don't interrupt the dots.
export function BotTypingIndicator({ active, lastMessage }: { active: boolean; lastMessage?: DisplayMessage }) {
  if (!active || !lastMessage || (lastMessage.role !== 'user' && !lastMessage.botProgress)) return null;
  return (
    <ConversationItem>
      <div role="status" className={cn(
        'flex w-fit items-center gap-1 rounded-xl px-3.5 py-3',
        lastMessage.botBubble === 'phone' ? 'bg-muted' : 'bg-muted/50 dark:bg-muted/40',
      )}>
        <span className="sr-only"><FormattedMessage id="editor.waiting.working" defaultMessage="Working" /></span>
        {[0, 150, 300].map(delay => (
          <span
            key={delay}
            className="size-1.5 rounded-full bg-muted-foreground/60 motion-safe:animate-bounce"
            style={{ animationDelay: `${delay}ms` }}
          />
        ))}
      </div>
    </ConversationItem>
  );
}

export function ChatWaitingIndicator({ active, chatId, retry, reviewing = false }: {
  active: boolean;
  chatId?: number;
  retry?: StreamMessageMetadata['retry'];
  /** The Auto-mode judge is deciding on a tool call. */
  reviewing?: boolean;
}) {
  const chat = useChatRef(chatId);
  const key = chat ? chatKey(chat) : undefined;
  const needsInput = useChatPendingInputStore((s) =>
    key != null && s.pendingByChat.get(key)?.some((request) => !request.origin) === true);
  const working = active && !needsInput;
  const startRef = useRef<number | null>(null);
  const [elapsedMs, setElapsedMs] = useState(0);

  useEffect(() => {
    if (working) {
      if (!startRef.current) {
        startRef.current = Date.now();
        setElapsedMs(0);
      }
      return;
    }
    startRef.current = null;
    setElapsedMs(0);
  }, [working]);

  useEffect(() => {
    if (!working || !startRef.current) return;
    const interval = window.setInterval(() => {
      if (!startRef.current) return;
      setElapsedMs(Date.now() - startRef.current);
    }, 1000);
    return () => window.clearInterval(interval);
  }, [working]);

  if (!active) return null;
  if (needsInput) {
    return (
      <Marker role="status" className="text-xs">
        <MarkerIcon><MessageCircleQuestionIcon /></MarkerIcon>
        <MarkerContent><FormattedMessage id="editor.tabs.needsInput" defaultMessage="Waiting for your input" /></MarkerContent>
      </Marker>
    );
  }
  const retrySeconds = retry ? Math.max(0, Math.ceil((retry.retryAt - Date.now()) / 1000)) : 0;

  // shadcn's live-status Marker: a spinner and shimmering text while the agent works.
  return (
    <Marker role="status" className="text-xs" title={retry?.reason}>
      <MarkerIcon className="size-3.5"><Spinner className="size-3.5" /></MarkerIcon>
      <MarkerContent className="shimmer">
        {retry
          ? `${retrySeconds > 0 ? `Retrying in ${retrySeconds}s` : 'Retrying'} (${retry.attempt}/${retry.maxAttempts})`
          : reviewing
            ? <FormattedMessage id="editor.waiting.reviewing" defaultMessage="Reviewing action" />
            : <FormattedMessage id="editor.waiting.working" defaultMessage="Working" />}
      </MarkerContent>
      <span className="tabular-nums text-muted-foreground/70">{formatElapsed(elapsedMs)}</span>
    </Marker>
  );
}
