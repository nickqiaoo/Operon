/**
 * What a surface needs to join a running reply's stream to the steps it reads
 * from history. A stream opened with `?unsaved=1` starts with this chunk, then
 * carries only the steps history does not hold in their final form, each of
 * them whole, and everything that follows.
 *
 * A step is a part of the reply's message, named by its position in `parts`:
 * parts are only ever added at the end or updated in place.
 */
export const REPLY_PARTS_CHUNK = 'data-reply-parts'

export interface ReplyParts {
  /** The reply. Absent while the turn is still being set up; it has no steps then. */
  messageId?: string
  /** How many steps the reply has so far. */
  count: number
  /** The positions the stream carries, in the order it carries them. History has the others. */
  sent: number[]
}
