import { createContext, useContext } from 'react';

/**
 * Tool calls the Auto-mode judge is deciding on right now. They have not started:
 * without this, a slow judge reads as a slow command.
 */
export const ToolReviewContext = createContext<ReadonlySet<string>>(new Set());

export function useToolReviewing(toolCallId: string | undefined): boolean {
  const reviewing = useContext(ToolReviewContext);
  return toolCallId !== undefined && reviewing.has(toolCallId);
}
