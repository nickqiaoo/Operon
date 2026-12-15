/** Sessions turn over at the first event after this local hour. */
export const ROTATION_HOUR = 4
/** The latest rotation moment at or before `now`: today's 04:00, or yesterday's before that. */
export function lastBoundary(now: number, hour = ROTATION_HOUR): number {
  const d = new Date(now)
  d.setHours(hour, 0, 0, 0)
  if (d.getTime() > now) d.setDate(d.getDate() - 1)
  return d.getTime()
}

/** A session started before the latest boundary has had its day. */
export function rotationDue(startedAt: number | undefined, now: number): boolean {
  return startedAt !== undefined && startedAt < lastBoundary(now)
}
