import { useCallback, type RefObject } from 'react';
import { useChatApi } from '@/lib/chat-api-context';
import { useChatSessionStore } from './session-store';
import type { ChatIdentity } from './useChatIdentity';
import type { TurnSettings } from './useTurnSettings';

/** `/compact` for the Operon agent; the others handle the command in their own stream. */
export function useCompact(
  { tab, workspaceId }: ChatIdentity,
  { model, activeProviderId }: TurnSettings,
  dbChatIdRef: RefObject<number | undefined>,
) {
  const api = useChatApi();
  const session = useChatSessionStore();
  const savedId = tab?.chatId;
  return useCallback(async () => {
    const chatId = savedId ?? dbChatIdRef.current;
    if (!chatId || !model) return;
    session.setState({ compacting: true, compactResult: null });
    try {
      const result = await api.aiCompact({
        chatId,
        modelId: model,
        providerId: activeProviderId,
        workspaceId: workspaceId ?? undefined,
      });
      if (result.success) {
        session.setState({
          compactResult: {
            originalMessageCount: result.originalMessageCount,
            newMessageCount: result.newMessageCount,
          },
        });
      } else {
        console.error('[Compact] Failed:', result.error);
      }
    } catch (err) {
      console.error('[Compact] Error:', err);
    } finally {
      session.setState({ compacting: false });
    }
  }, [api, savedId, dbChatIdRef, model, activeProviderId, workspaceId, session]);
}
