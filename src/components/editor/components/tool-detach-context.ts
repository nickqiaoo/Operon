import { createContext, useContext } from 'react';

/**
 * Tool calls the running reply is waiting on that can go on in the background
 * instead (Operon's agent: a command that has run for a while, a sub-agent, a
 * Code Mode program). Being listed also means the call is still running, which
 * its state alone does not say once it has printed something.
 */
export const ToolDetachContext = createContext<ReadonlyMap<string, string>>(new Map());

export function useToolExecutionId(toolCallId: string | undefined): string | undefined {
  const offers = useContext(ToolDetachContext);
  return toolCallId ? offers.get(toolCallId) : undefined;
}

export function useToolDetachable(toolCallId: string | undefined): boolean {
  const detachable = useContext(ToolDetachContext);
  return toolCallId !== undefined && detachable.has(toolCallId);
}

/** What the engine answers a call with once it goes on in the background (Bash also by its timeout). */
const MOVED_TO_BACKGROUND = /^(?:(?:Moved to|Command still running after [^;\n]+; moved to) background task |MCP task running in background\. task_id: )([\w-]+)(?=[.\s]|$)/;

export function movedTaskId(output: unknown): string | undefined {
  return typeof output === 'string' ? MOVED_TO_BACKGROUND.exec(output)?.[1] : undefined;
}

export function movedToBackground(output: unknown): boolean {
  return movedTaskId(output) !== undefined;
}
