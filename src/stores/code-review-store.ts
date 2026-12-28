import { create } from "zustand"
import { persist } from "zustand/middleware"
import type { DraftReviewComment } from "@shared/code-review"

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

const EMPTY: PullState = { drafts: [], viewed: {}, dismissed: [], summary: "", touchedAt: 0 }
/** Old pull requests fall off; one with unsent text never does. */
const KEPT = 100

export type AssistantState = "closed" | "floating" | "docked"

interface CodeReviewStore {
  pulls: Record<string, PullState>
  assistant: AssistantState
  setAssistant: (state: AssistantState) => void
  addDraft: (url: string, draft: DraftComment) => void
  updateDraft: (url: string, id: string, patch: Partial<Pick<DraftComment, "body" | "editing">>) => void
  removeDrafts: (url: string, ids: readonly string[]) => void
  setViewed: (url: string, path: string, sha: string | null) => void
  dismiss: (url: string, findingId: string) => void
  setSummary: (url: string, summary: string) => void
}

export const useCodeReviewStore = create<CodeReviewStore>()(persist((set) => {
  const change = (url: string, next: (pull: PullState) => Partial<PullState>) => set((state) => {
    const pull = state.pulls[url] ?? EMPTY
    const pulls = { ...state.pulls, [url]: { ...pull, ...next(pull), touchedAt: Date.now() } }
    const old = Object.entries(pulls).filter(([, p]) => !p.drafts.length && !p.summary).sort(([, a], [, b]) => b.touchedAt - a.touchedAt).slice(KEPT)
    for (const [key] of old) delete pulls[key]
    return { pulls }
  })
  return {
    pulls: {},
    assistant: "closed",
    setAssistant: (assistant) => set({ assistant }),
    addDraft: (url, draft) => change(url, (pull) => ({ drafts: [...pull.drafts, draft] })),
    updateDraft: (url, id, patch) => change(url, (pull) => ({ drafts: pull.drafts.map((d) => d.id === id ? { ...d, ...patch } : d) })),
    removeDrafts: (url, ids) => change(url, (pull) => ({ drafts: pull.drafts.filter((d) => !ids.includes(d.id)) })),
    setViewed: (url, path, sha) => change(url, (pull) => {
      const { [path]: _was, ...viewed } = pull.viewed
      return { viewed: sha === null ? viewed : { ...viewed, [path]: sha } }
    }),
    dismiss: (url, id) => change(url, (pull) => ({ dismissed: [...pull.dismissed, id] })),
    setSummary: (url, summary) => change(url, () => ({ summary })),
  }
}, { name: "operon-code-review", version: 1 }))

export const usePullState = (url: string): PullState => useCodeReviewStore((state) => state.pulls[url] ?? EMPTY)

/** The comments the next submitted review carries: those saved, not those still being typed. */
export const pendingComments = (drafts: readonly DraftComment[]): DraftComment[] => drafts.filter((d) => d.body !== "" && d.editing === undefined)
