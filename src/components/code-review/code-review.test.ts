import { describe, expect, it } from "vitest"
import type { UIMessage } from "ai"
import type { PullActivity, PullFile, PullThread, ReviewFinding } from "@shared/code-review"
import { createdPulls } from "@/lib/created-pulls"
import type { DraftComment } from "@/stores/code-review-store"
import { annotationsOf, findingComment, placeCards, questionAbout, quoteLines, rangesOf, toFileChange } from "./diff-model"
import { clockOf } from "./parts"
import { timelineOf } from "./timeline"

const patch = "diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1,3 +1,3 @@\n one\n-two\n+TWO\n three\n\\ No newline at end of file\n"
const file: PullFile = { path: "a.ts", status: "M", additions: 1, deletions: 1, patch, sha: "s" }
const finding: ReviewFinding = { id: "f", priority: 1, title: "Title", body: "Why", path: "a.ts", line: 2, side: "RIGHT" }
const draft: DraftComment = { id: "d", head: "h", path: "a.ts", line: 2, side: "RIGHT", body: "x" }
const thread = { id: "t", path: "a.ts", line: null, side: "RIGHT", comments: [] } as unknown as PullThread
const place = (over: Partial<Parameters<typeof placeCards>[0]> = {}) => placeCards({
  ranges: rangesOf([file]), threads: [thread], drafts: [draft], report: { head: "h", summary: "", findings: [finding, { ...finding, id: "far", line: 90 }] }, dismissed: [], head: "h", ...over,
})

describe("cards on the diff", () => {
  it("puts cards under their line and the rest aside", () => {
    const cards = place().get("a.ts")!
    expect([...cards.lines].map(([key, list]) => [key, list.map((c) => c.id)])).toEqual([["RIGHT:2", ["f", "d"]]])
    expect(cards.loose.map((c) => c.id)).toEqual(["t", "far"])
  })

  it("drops dismissed findings and marks those of an older commit", () => {
    const cards = place({ dismissed: ["far"], head: "new" }).get("a.ts")!
    expect(cards.loose.map((c) => c.id)).toEqual(["t"])
    expect(cards.lines.get("RIGHT:2")![0]).toMatchObject({ kind: "finding", outdated: true })
  })

  it("keeps a card of a file the diff no longer has", () => {
    expect(place({ drafts: [{ ...draft, path: "gone.ts" }] }).get("gone.ts")!.loose).toHaveLength(1)
  })

  it("reuses a file's annotations while its lines stay the same", () => {
    const first = annotationsOf(place(), new Map())
    expect(first.get("a.ts")).toMatchObject([{ side: "additions", lineNumber: 2 }])
    expect(annotationsOf(place({ drafts: [] }), first).get("a.ts")).toBe(first.get("a.ts"))
    expect(annotationsOf(place({ drafts: [{ ...draft, side: "LEFT" }] }), first).get("a.ts")).toHaveLength(2)
  })

  it("keeps GitHub's counts for a file without a diff", () => {
    expect(toFileChange({ ...file, patch: "", additions: 900, missing: "failed" })).toMatchObject({ path: "a.ts", additions: 900 })
  })
})

describe("asking about lines", () => {
  it("quotes the side that was selected", () => {
    expect(quoteLines(patch, "RIGHT", 2, 3)).toBe("TWO\nthree")
    expect(quoteLines(patch, "LEFT", 1, 2)).toBe("one\ntwo")
  })

  it("fences code that has fences in it", () => {
    const text = questionAbout({ path: "a.md", side: "RIGHT", line: 1 }, "@@ -0,0 +1 @@\n+```ts\n", "Why?")
    expect(text).toBe("`a.md` line 1\n\n````\n```ts\n````\n\nWhy?")
  })

  it("turns a finding into a comment", () => {
    expect(findingComment(finding)).toBe("**Title**\n\nWhy")
    expect(findingComment({ ...finding, body: "" })).toBe("Title")
  })
})

describe("timelineOf", () => {
  const author = { login: "me" }
  const commit = (id: string): PullActivity => ({ kind: "commit", id, author, at: "", sha: id, message: id, url: "" })
  const event = (id: string, name: "merged" | "closed" | "reopened"): PullActivity => ({ kind: "event", id, author, at: "", event: name })

  it("puts the newest first and joins commits in a row", () => {
    const comment: PullActivity = { kind: "comment", id: "c", author, at: "", body: "", url: "" }
    const list = timelineOf([commit("1"), commit("2"), comment, commit("3")])
    expect(list.map((e) => e.kind === "commits" ? e.commits.map((c) => c.sha) : e.id)).toEqual([["3"], "c", ["2", "1"]])
  })

  it("leaves out only the closing that a merge brings", () => {
    expect(timelineOf([event("a", "closed"), event("b", "reopened"), event("m", "merged"), event("z", "closed")]).map((e) => e.id)).toEqual(["z", "m", "b", "a"])
    expect(timelineOf([event("z", "closed"), event("m", "merged")]).map((e) => e.id)).toEqual(["m"])
  })
})

describe("createdPulls", () => {
  const message = (...parts: object[]) => ({ id: "m", role: "assistant", parts }) as unknown as UIMessage
  const bash = (command: string, output: unknown, state = "output-available") => ({ type: "tool-Bash", toolCallId: command, state, input: { command }, output })
  const link = (n: number) => `https://github.com/a/b/pull/${n}`

  it("finds the ones a tool opened, newest first, once each", () => {
    expect(createdPulls([
      message(bash("git push && gh pr create --fill", `remote: ok\n${link(1)}\n`)),
      message({ type: "dynamic-tool", toolName: "mcp__github__create_pull_request", toolCallId: "x", state: "output-available", input: {}, output: { content: [{ text: `{"url":"${link(2)}"}` }] } }, bash("gh pr create", link(1))),
    ])).toEqual([link(1), link(2)])
  })

  it("ignores links that are only read or mentioned", () => {
    expect(createdPulls([message({ type: "text", text: link(1) }, bash("gh pr view 1", link(1)), bash("gh pr create", undefined, "input-available"))])).toEqual([])
  })
})

it("counts like a stopwatch", () => {
  expect([-5_000, 127_900, 3_727_000].map(clockOf)).toEqual(["00:00", "02:07", "1:02:07"])
})
