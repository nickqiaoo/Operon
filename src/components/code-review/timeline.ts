import type { PullActivity } from '@shared/code-review'

export type Commit = Extract<PullActivity, { kind: 'commit' }>
export type TimelineEntry = Exclude<PullActivity, Commit> | { kind: 'commits'; id: string; commits: Commit[] }

/** Newest first, commits pushed one after another as one entry. */
export function timelineOf(activity: readonly PullActivity[]): TimelineEntry[] {
  const entries: TimelineEntry[] = []
  for (const item of [...activity].reverse()) {
    const last = entries.at(-1)
    if (item.kind !== 'commit') {
      // GitHub also closes what it merges.
      if (!(item.kind === 'event' && item.event === 'closed' && last?.kind === 'event' && last.event === 'merged'))
        entries.push(item)
    } else if (last?.kind === 'commits') last.commits.push(item)
    else entries.push({ kind: 'commits', id: item.id, commits: [item] })
  }
  return entries
}
