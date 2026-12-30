import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import type { DraftReviewComment, PullListItem } from '@shared/code-review'
import type { NodeKey } from '@/lib/chat-ref'

/** A comment on lines of the diff, kept on this device until the review is submitted. */
export interface DraftComment extends DraftReviewComment {
  id: string
  /** The commit it was written on. */
  head: string
  /** The text being typed. Absent once it is part of the review. */
  editing?: string
}

/** What the user did on one pull request that GitHub does not know about. */
interface PullState {
  drafts: DraftComment[]
  /** Path → the version of the file that was looked at. */
  viewed: Record<string, string>
  /** AI findings put aside. */
  dismissed: string[]
  /** The summary typed in the Submit review dialog. */
  summary: string
  touchedAt: number
}

const EMPTY: PullState = { drafts: [], viewed: {}, dismissed: [], summary: '', touchedAt: 0 }
/** Old pull requests fall off; one with unsent text never does. */
const KEPT = 100
/** How many recently viewed pull requests stay in the Recent section. */
const RECENT_LIMIT = 20

export type AssistantState = 'closed' | 'floating' | 'docked'
export type PullListView = 'compact' | 'detailed'
export const PULL_SECTIONS = ['recent', 'authored', 'review', 'team', 'merged'] as const
export type PullSection = (typeof PULL_SECTIONS)[number]

function toSummary(item: PullListItem): PullListItem {
  return {
    url: item.url,
    repo: item.repo,
    number: item.number,
    title: item.title,
    state: item.state,
    isDraft: item.isDraft,
    author: item.author,
    updatedAt: item.updatedAt,
    additions: item.additions,
    deletions: item.deletions,
    reviewDecision: item.reviewDecision,
    ...(item.checks && { checks: item.checks }),
  }
}

function sameSummary(a: PullListItem, b: PullListItem): boolean {
  return (
    a.url === b.url &&
    a.title === b.title &&
    a.state === b.state &&
    a.isDraft === b.isDraft &&
    a.updatedAt === b.updatedAt &&
    a.author.login === b.author.login &&
    a.author.avatarUrl === b.author.avatarUrl
  )
}

interface CodeReviewStore {
  pulls: Record<string, PullState>
  assistant: AssistantState
  setAssistant: (state: AssistantState) => void
  /** The phone: the machine picked to ask GitHub through. Unset, any that is signed in. */
  machine?: NodeKey
  setMachine: (machine: NodeKey) => void
  listView: PullListView
  setListView: (view: PullListView) => void
  hiddenSections: PullSection[]
  toggleSection: (section: PullSection) => void
  recent: PullListItem[]
  rememberPull: (item: PullListItem, updateOnly?: boolean) => void
  syncRecent: (items: readonly PullListItem[]) => void
  addDraft: (url: string, draft: DraftComment) => void
  updateDraft: (url: string, id: string, patch: Partial<Pick<DraftComment, 'body' | 'editing'>>) => void
  removeDrafts: (url: string, ids: readonly string[]) => void
  setViewed: (url: string, path: string, sha: string | null) => void
  dismiss: (url: string, findingId: string) => void
  setSummary: (url: string, summary: string) => void
}

export const useCodeReviewStore = create<CodeReviewStore>()(
  persist(
    (set) => {
      const change = (url: string, next: (pull: PullState) => Partial<PullState>) =>
        set((state) => {
          const pull = state.pulls[url] ?? EMPTY
          const pulls = { ...state.pulls, [url]: { ...pull, ...next(pull), touchedAt: Date.now() } }
          const old = Object.entries(pulls)
            .filter(([, p]) => !p.drafts.length && !p.summary)
            .sort(([, a], [, b]) => b.touchedAt - a.touchedAt)
            .slice(KEPT)
          for (const [key] of old) delete pulls[key]
          return { pulls }
        })
      return {
        pulls: {},
        assistant: 'closed',
        setAssistant: (assistant) => set({ assistant }),
        setMachine: (machine) => set({ machine }),
        listView: 'detailed',
        setListView: (listView) => set({ listView }),
        hiddenSections: [],
        toggleSection: (section) =>
          set((state) => ({
            hiddenSections: state.hiddenSections.includes(section)
              ? state.hiddenSections.filter((s) => s !== section)
              : [...state.hiddenSections, section],
          })),
        recent: [],
        rememberPull: (raw, updateOnly = false) =>
          set((state) => {
            const item = toSummary(raw)
            if (updateOnly) {
              const index = state.recent.findIndex((entry) => entry.url === item.url)
              if (index < 0 || sameSummary(state.recent[index], item)) return state
              const next = [...state.recent]
              next[index] = item
              return { recent: next }
            }
            if (state.recent[0] && sameSummary(state.recent[0], item)) return state
            return { recent: [item, ...state.recent.filter((entry) => entry.url !== item.url)].slice(0, RECENT_LIMIT) }
          }),
        syncRecent: (items) =>
          set((state) => {
            if (!state.recent.length || !items.length) return state
            const byUrl = new Map(items.map((item) => [item.url, item]))
            let changed = false
            const next = state.recent.map((entry) => {
              const fresh = byUrl.get(entry.url)
              if (!fresh || sameSummary(entry, fresh)) return entry
              changed = true
              return toSummary(fresh)
            })
            return changed ? { recent: next } : state
          }),
        addDraft: (url, draft) => change(url, (pull) => ({ drafts: [...pull.drafts, draft] })),
        updateDraft: (url, id, patch) =>
          change(url, (pull) => ({ drafts: pull.drafts.map((d) => (d.id === id ? { ...d, ...patch } : d)) })),
        removeDrafts: (url, ids) => change(url, (pull) => ({ drafts: pull.drafts.filter((d) => !ids.includes(d.id)) })),
        setViewed: (url, path, sha) =>
          change(url, (pull) => {
            const { [path]: _was, ...viewed } = pull.viewed
            return { viewed: sha === null ? viewed : { ...viewed, [path]: sha } }
          }),
        dismiss: (url, id) => change(url, (pull) => ({ dismissed: [...pull.dismissed, id] })),
        setSummary: (url, summary) => change(url, () => ({ summary })),
      }
    },
    { name: 'operon-code-review', version: 1 },
  ),
)

export const usePullState = (url: string): PullState => useCodeReviewStore((state) => state.pulls[url] ?? EMPTY)

/** The comments the next submitted review carries: those saved, not those still being typed. */
export const pendingComments = (drafts: readonly DraftComment[]): DraftComment[] =>
  drafts.filter((d) => d.body !== '' && d.editing === undefined)
