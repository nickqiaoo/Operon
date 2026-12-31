/**
 * Memory types.
 *
 * Memory is a set of facts. A fact is one thing that is true now; when it changes,
 * what it said before becomes part of its past. Pages only group facts.
 */

/** The one page about the user themselves. Every other page is about something else. */
export const USER_SLUG = 'user'

/** How a fact says which conversation it came from. */
export function chatMemorySource(chatId: number): string {
  return `chat:${chatId}`
}

export interface MemoryPage {
  slug: string
  /** What the page is for, in one line. Empty when nobody said. */
  about: string
  updated_at: number
  /** The folder this page is in, or null. One level only. A page with pages in it is a folder and holds no facts. */
  parent: string | null
}

/** A page in a listing, with how many facts it holds. */
export interface MemoryPageSummary extends MemoryPage {
  facts: number
}

/** What a fact says, or said. */
interface FactStatement {
  text: string
  /** Why it is so, or why it changed to this: ideally the user's own words. */
  reason: string | null
  /** Where it was written from, e.g. "chat:123". */
  source: string | null
  /** The day it became true (epoch ms). NULL = unknown. */
  since: number | null
}

export interface MemoryFact extends FactStatement {
  id: number
  page: string
  created_at: number
  updated_at: number
}

/** What a fact said before it changed. */
export interface PastStatement extends FactStatement {
  id: number
  fact_id: number
  /** The day it stopped being true. NULL = unknown. */
  until: number | null
  /** Why it was replaced: the reason of what came after it. */
  replaced_because: string | null
}

/** A fact with everything it said before, oldest first. */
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
  reason?: string
  source?: string
  since?: number
}
