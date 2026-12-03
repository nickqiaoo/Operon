import { createContext, useContext } from 'react';

/**
 * Tool calls the running reply is waiting on that can go on in the background
 * instead (Operon's agent: a command that has run for a while, a sub-agent, a
 * Code Mode program). Being listed also means the call is still running, which
 * its state alone does not say once it has printed something.
 */
export const ToolDetachContext = createContext<ReadonlySet<string>>(new Set());

export function useToolDetachable(toolCallId: string | undefined): boolean {
  const detachable = useContext(ToolDetachContext);
  return toolCallId !== undefined && detachable.has(toolCallId);
}

/** What the engine answers a call with once it goes on in the background (Bash also by its timeout). */
const MOVED_TO_BACKGROUND = /^(?:Moved to|Command still running after [^;\n]+; moved to) background task \S+/;

export function movedToBackground(output: unknown): boolean {
  return typeof output === 'string' && MOVED_TO_BACKGROUND.test(output);
}
