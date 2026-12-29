import { beforeEach, describe, expect, it, vi } from "vitest"

const external = vi.hoisted(() => vi.fn())
vi.mock("./open-external", () => ({ openExternalUrl: external }))

import { useNavigationStore } from "@/stores/navigation-store"
import { onPhoneOpenPull, openPull } from "./open-pull"

const url = "https://github.com/a/b/pull/7"

beforeEach(() => {
  external.mockClear()
  useNavigationStore.getState().showWorkbench()
})

describe("openPull", () => {
  it("opens the page on the desktop", () => {
    openPull(`${url}/files`)
    expect(useNavigationStore.getState().main).toMatchObject({ kind: "code-review", url })
    expect(external).not.toHaveBeenCalled()
  })

  it("hands it to the phone shell while that is up, and leaves the page beneath alone", () => {
    const open = vi.fn()
    const stop = onPhoneOpenPull(open)
    openPull(`${url}/files`)
    expect(open.mock.calls).toEqual([[url]])
    expect(useNavigationStore.getState().main.kind).toBe("workbench")
    stop()
    openPull(url)
    expect(open).toHaveBeenCalledOnce()
    expect(useNavigationStore.getState().main.kind).toBe("code-review")
  })

  it("leaves a single comment, and what is no pull request, to the browser", () => {
    const stop = onPhoneOpenPull(vi.fn())
    for (const other of [`${url}#issuecomment-1`, "https://github.com/a/b/issues/7"]) {
      openPull(other)
      expect(external).toHaveBeenLastCalledWith(other)
    }
    stop()
  })
})
