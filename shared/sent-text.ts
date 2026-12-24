/**
 * A Bot decides itself what the user gets to read: the text it passes to
 * `send_to_user` is saved as an ordinary text part carrying this mark, and
 * whatever else it writes is saved as reasoning.
 */
export const SENT_TEXT_METADATA = { operon: { sent: true } }

/** The mark on a stream chunk or a saved part. Replies from before that tool have none. */
export function hasSentMark(part: { providerMetadata?: unknown }): boolean {
  const metadata = part.providerMetadata as { operon?: { sent?: unknown } } | undefined
  return metadata?.operon?.sent === true
}

/** True for a message a Bot sent with `send_to_user`. */
export const isSentText = (part: { type: string; providerMetadata?: unknown }): boolean =>
  part.type === 'text' && hasSentMark(part)
