/**
 * Memory types.
 *
 * Memory is a flat list of facts. A fact is one thing that is true now. When it changes,
 * the new statement is a fact of its own, and the old one names it as what took its place:
 * the two are linked, nothing is worked out from dates. Tags are for looking through memory
 * by topic: a fact may have several, or none, and a search does not go by them.
 */

/** The tag for the person themselves. What has it is told to every conversation. */
export const USER_TAG = 'user'

/** How a fact says which conversation it came from. */
export function chatMemorySource(chatId: number): string {
  return `chat:${chatId}`
}

export function chatOfMemorySource(source: string): number | null {
  const id = /^chat:(\d+)$/.exec(source)?.[1]
  return id ? Number(id) : null
}

/**
 * 'preference': how the user wants things done. Told to every conversation it applies to,
 * which goes by it. 'fact': anything else, found by searching.
 */
export type MemoryKind = 'preference' | 'fact'

/** A project a preference may be for. */
export interface MemoryProject {
  /** Its root folder. Outlives the entry in the project list, which may be removed and added again. */
  path: string
  name: string
}

export interface MemoryTag {
  id: number
  name: string
  /** How many facts have it. */
  facts: number
}

/** What a fact says, or said. */
interface FactStatement {
  id: number
  text: string
  /** Why it is so, or why it changed to this: ideally the user's own words. */
  reason: string | null
  /** Where it was written from, e.g. "chat:123". */
  source: string | null
  /**
   * When the conversation said it (epoch ms), which may be long before it was written down.
   * A day the fact itself is about is in its text.
   */
  learned_at: number
}

/** A fact that holds now. */
export interface MemoryFact extends FactStatement {
  kind: MemoryKind
  /** For a preference: the one project it is for. NULL = everywhere. */
  project: MemoryProject | null
  tags: string[]
}

/** A fact that no longer holds. */
export interface PastStatement extends FactStatement {
  /** What took its place: a fact that holds now, or one that had its own turn in between. */
  replaced_by: number
  /** When that was learned, and why it is so. */
  replaced_at: number
  replaced_because: string | null
}

/** A fact with everything that led to it, the earliest first. */
export interface MemoryFactHistory extends MemoryFact {
  past: PastStatement[]
}

/** One search result. */
export interface MemoryFactHit {
  fact: MemoryFact
  /** How many times the fact has changed. */
  changes: number
  /** Set when an earlier statement is what matched. */
  matched_past?: PastStatement
  /** Relevance, 0 to 1. Unset when results were listed rather than ranked. */
  score?: number
  /** Set when nothing answers the query and this is only about the same thing. All hits of a search have it, or none. */
  only_related?: true
}

/** What a write says. */
export interface FactInput {
  text: string
  kind?: MemoryKind
  /** Root path of the one project a preference is for. */
  project?: string | null
  tags?: string[]
  reason?: string
  source?: string
  /** When the conversation said it. Now, when left out. */
  learned_at?: number
}
