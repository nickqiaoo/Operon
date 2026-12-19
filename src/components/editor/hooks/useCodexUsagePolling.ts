import { useEffect, useRef } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useChatNodeId } from '@/lib/chat-api-context';
import { usageQueries } from '@/lib/chat-queries';

/** Account-scoped quota, shared by the top bar and empty or existing chats. */
export function useCodexUsagePolling(enabled = true, isGenerating = false) {
  const query = useQuery({ ...usageQueries.codex(useChatNodeId()), enabled });

  const { refetch } = query;
  const wasGenerating = useRef(isGenerating);
  useEffect(() => {
    const turnJustFinished = wasGenerating.current && !isGenerating;
    wasGenerating.current = isGenerating;
    if (enabled && turnJustFinished) void refetch();
  }, [enabled, isGenerating, refetch]);

  return query;
}
