import { beforeEach, describe, expect, it, vi } from "vitest"

vi.stubGlobal("window", { localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} } })
const { pendingComments, useCodeReviewStore } = await import("./code-review-store")

const draft = (id: string, over: object = {}) => ({ id, head: "h", path: "a", line: 1, side: "RIGHT" as const, body: "text", ...over })
const store = () => useCodeReviewStore.getState()

describe("code review store", () => {
  beforeEach(() => useCodeReviewStore.setState({ pulls: {} }))

  it("sends saved comments only", () => {
    expect(pendingComments([draft("a"), draft("b", { editing: "text 2" }), draft("c", { body: "", editing: "new" })]).map((d) => d.id)).toEqual(["a"])
  })

  it("keeps drafts, viewed files and findings per pull request", () => {
    store().addDraft("u", draft("a"))
    store().addDraft("u", draft("b"))
    store().updateDraft("u", "a", { body: "changed" })
    store().removeDrafts("u", ["b"])
    store().setViewed("u", "x", "sha")
    store().setViewed("u", "y", "sha")
    store().setViewed("u", "x", null)
    store().dismiss("u", "f")
    expect(store().pulls.u).toMatchObject({ drafts: [{ id: "a", body: "changed" }], viewed: { y: "sha" }, dismissed: ["f"] })
    expect(store().pulls.other).toBeUndefined()
  })

  it("forgets old pull requests, but none with unsent comments", () => {
    vi.useFakeTimers()
    try {
      store().addDraft("first", draft("a"))
      for (let i = 0; i < 130; i++) {
        vi.advanceTimersByTime(1)
        store().setViewed(`u${i}`, "x", "sha")
      }
      const { pulls } = store()
      expect(pulls.first.drafts).toHaveLength(1)
      expect(pulls.u0).toBeUndefined()
      expect(pulls.u129).toBeDefined()
    } finally {
      vi.useRealTimers()
    }
  })
})
