// @vitest-environment jsdom
import { act } from "react"
import { createRoot } from "react-dom/client"
import { IntlProvider } from "react-intl"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { toast } from "sonner"
import { api } from "@/lib/api"
import { useCanvasExecution } from "./useCanvasExecution"

let failedRunId: number | null = null
vi.mock("@/lib/api", () => ({ api: { canvasWorkflowExecute: vi.fn() } }))
vi.mock("@/lib/canvas-workflow-queries", () => ({
  invalidateCanvasWorkflowList: vi.fn(),
  invalidateCanvasWorkflowRuns: vi.fn(),
  useCanvasWorkflowRuns: () => ({ data: [] }),
  useCanvasWorkflowRun: (id: number | null) => ({ isError: id !== null && id === failedRunId }),
  isTerminalRun: () => false,
}))
vi.mock("sonner", () => ({ toast: { error: vi.fn() } }))

let root: ReturnType<typeof createRoot>
let execution: ReturnType<typeof useCanvasExecution>
function Editor({ id }: { id: number }) {
  execution = useCanvasExecution(id)
  return null
}
function render(id: number) {
  return act(async () =>
    root.render(
      <IntlProvider locale="en">
        <Editor id={id} />
      </IntlProvider>,
    ),
  )
}
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
  vi.clearAllMocks()
  failedRunId = null
  root = createRoot(document.createElement("div"))
})
afterEach(async () => {
  await act(async () => root.unmount())
  vi.unstubAllGlobals()
})

it("can execute again after polling the live run fails", async () => {
  vi.mocked(api.canvasWorkflowExecute).mockResolvedValueOnce({ runId: 101 }).mockResolvedValueOnce({ runId: 102 })
  await render(1)
  await act(async () => {
    expect(await execution.execute()).toBe(true)
  })
  expect(execution.executing).toBe(true)
  failedRunId = 101
  await render(1)
  expect(execution.executing).toBe(false)
  await act(async () => {
    expect(await execution.execute()).toBe(true)
  })
  expect(api.canvasWorkflowExecute).toHaveBeenCalledTimes(2)
  expect(execution.selectedRunId).toBe(102)
})

it("reports a failed start and does not request the results panel", async () => {
  vi.mocked(api.canvasWorkflowExecute).mockRejectedValueOnce(new Error("offline"))
  await render(2)
  await act(async () => {
    expect(await execution.execute()).toBe(false)
  })
  expect(toast.error).toHaveBeenCalledWith("Could not start workflow", { description: "offline" })
  expect(execution.executing).toBe(false)
})
