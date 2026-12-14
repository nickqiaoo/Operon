/**
 * Helpers for parts marked superseded by the runtime when a provider retries a
 * dropped streaming response mid-turn (`providerMetadata.runtime.superseded`).
 */

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

/** True when a stream chunk or assembled UI part was replaced by a retry. */
export function isSupersededPart(part: unknown): boolean {
  if (!isRecord(part)) return false
  const providerMetadata = part.providerMetadata
  if (!isRecord(providerMetadata)) return false
  const runtime = providerMetadata.runtime
  return isRecord(runtime) && runtime.superseded === true
}

/** Return `message` without any superseded parts; returns the original reference when clean. */
export function stripSupersededParts<T extends { parts?: ReadonlyArray<unknown> }>(message: T): T {
  const parts = message.parts
  if (!parts || !parts.some(isSupersededPart)) return message
  return {
    ...message,
    parts: parts.filter((part) => !isSupersededPart(part)),
  }
}
