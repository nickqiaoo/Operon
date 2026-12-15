// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest"
import { useCoordinatorUiStore as store } from "./coordinator-ui-store"

describe("sidebar Bot pins", () => {
  beforeEach(() => store.setState({ pinnedBots: {} }))
  it("keeps a manual order per machine through retries, reloads and unpinning", async () => {
    const { setBotPinned, movePinnedBot } = store.getState()
    for (const id of [1, 2, 3, 1]) setBotPinned("home", id, true)
    setBotPinned("office", 1, true)
    movePinnedBot("home", 3, 1)
    movePinnedBot("home", 100, 2)
    expect(store.getState().pinnedBots).toEqual({ home: [3, 1, 2], office: [1] })
    movePinnedBot("home", 3, 2)
    setBotPinned("home", 1, false)
    setBotPinned("home", 1, false)
    await store.persist.rehydrate()
    expect(store.getState().pinnedBots).toEqual({ home: [2, 3], office: [1] })
    setBotPinned("office", 1, false)
    expect(store.getState().pinnedBots.office).toEqual([])
  })
})
