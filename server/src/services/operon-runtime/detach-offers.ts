import type { HarnessSession } from 'operon-agents'

/**
 * Which run of a tool call can be moved to the background right now.
 *
 * The framework asks for the execution id next to the tool call id, so a late click cannot move a
 * later call that reuses the id. The UI only knows tool call ids, so the server keeps the pairing
 * for the moves it offered (`tool.detachable`).
 */
const offers = new WeakMap<HarnessSession, Map<string, string>>()

export function offerDetach(session: HarnessSession, toolCallId: string, executionId: string): void {
  const calls = offers.get(session) ?? new Map<string, string>()
  calls.set(toolCallId, executionId)
  offers.set(session, calls)
}

export function withdrawDetachOffer(session: HarnessSession, toolCallId: string): void {
  offers.get(session)?.delete(toolCallId)
}

export async function moveToBackground(session: HarnessSession, toolCallId: string): Promise<boolean> {
  const executionId = offers.get(session)?.get(toolCallId)
  if (!executionId || !session.background) return false
  return (await session.background.requestDetach(toolCallId, executionId)).moved
}
