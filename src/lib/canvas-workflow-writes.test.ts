import { describe, expect, it, vi } from "vitest"
import {
  deleteWorkflowDocument,
  loadWorkflowDocument,
  queueWorkflowWrite,
  saveWorkflowDocument,
} from "./canvas-workflow-queries"
import { api } from "./api"

vi.mock("./api", () => ({
  api: {
    canvasWorkflowUpdate: vi.fn(),
    canvasWorkflowDelete: vi.fn(),
    canvasWorkflowGet: vi.fn(),
  },
}))

describe("workflow document writes", () => {
  it("serializes snapshots and waits for both before reopening the same document", async () => {
    let release!: () => void
    const blocked = new Promise<void>((resolve) => {
      release = resolve
    })
    const sequence: number[] = []
    const first = queueWorkflowWrite(1, async () => {
      await blocked
      sequence.push(1)
    })
    const second = queueWorkflowWrite(1, async () => {
      sequence.push(2)
    })
    const reopened = loadWorkflowDocument(1)
    vi.mocked(api.canvasWorkflowGet).mockImplementation(async () => {
      sequence.push(3)
      return { workflow: { id: 1, name: "Edited", nodes: [], edges: [], createdAt: 0, updatedAt: 0 } }
    })
    await queueWorkflowWrite(2, async () => sequence.push(0))
    expect(sequence).toEqual([0])
    release()
    await Promise.all([first, second, reopened])
    expect(sequence).toEqual([0, 1, 2, 3])
  })
  it("propagates failures and allows the next snapshot to save", async () => {
    vi.mocked(api.canvasWorkflowUpdate).mockRejectedValueOnce(new Error("write failed"))
    await expect(saveWorkflowDocument(3, { name: "First" })).rejects.toThrow("write failed")
    await expect(queueWorkflowWrite(3, async () => "saved")).resolves.toBe("saved")
  })
  it("ignores an unmount flush queued after removal", async () => {
    const calls = vi.mocked(api.canvasWorkflowUpdate).mock.calls.length
    await Promise.all([deleteWorkflowDocument(4), saveWorkflowDocument(4, { name: "Deleted" })])
    expect(api.canvasWorkflowUpdate).toHaveBeenCalledTimes(calls)
  })
})
