// @vitest-environment jsdom
import { act } from "react"
import { createRoot } from "react-dom/client"
import { beforeEach, afterEach, it, vi, expect } from "vitest"
import { toast } from "sonner"
import { useCanvasWorkflow } from "./useCanvasWorkflow"
import { loadWorkflowDocument, saveWorkflowDocument } from "@/lib/canvas-workflow-queries"

vi.mock("react-intl", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-intl")>()),
  useIntl: () => ({ formatMessage: (message: { defaultMessage: string }) => message.defaultMessage }),
}))
vi.mock("@/lib/canvas-workflow-queries", () => ({
  isWorkflowDeleted: () => false,
  loadWorkflowDocument: vi.fn(),
  saveWorkflowDocument: vi.fn(),
  invalidateCanvasWorkflowList: vi.fn(),
}))
vi.mock("sonner", () => ({ toast: { error: vi.fn() } }))

let root: ReturnType<typeof createRoot>
let editor: ReturnType<typeof useCanvasWorkflow>
function Editor({ id }: { id: number }) {
  editor = useCanvasWorkflow(id)
  return null
}
const open = (id: number) => act(async () => root.render(<Editor key={id} id={id} />))

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
  vi.clearAllMocks()
  root = createRoot(document.createElement("div"))
  vi.mocked(loadWorkflowDocument).mockImplementation(async (id) => ({
    id,
    name: "Example",
    nodes: [],
    edges: [],
    createdAt: 0,
    updatedAt: 0,
  }))
  vi.mocked(saveWorkflowDocument).mockResolvedValue(undefined)
})
afterEach(async () => {
  await act(async () => root.unmount())
  vi.unstubAllGlobals()
})

it("flushes the latest graph on switch and leaves the new editor untouched by the reply", async () => {
  let finish!: () => void
  vi.mocked(saveWorkflowDocument).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve
      }),
  )
  await open(1)
  await act(async () => editor.addNode("template"))
  await open(2)
  expect(saveWorkflowDocument).toHaveBeenCalledWith(
    1,
    expect.objectContaining({ name: "Example", nodes: [expect.objectContaining({ type: "template" })] }),
  )
  await act(async () => {
    editor.addNode("end")
    finish()
  })
  expect(editor.workflow?.id).toBe(2)
  expect(editor.dirty).toBe(true)
})

it("keeps edits made during an in-flight save dirty", async () => {
  await open(1)
  await act(async () => editor.addNode("template"))
  let finish!: () => void
  vi.mocked(saveWorkflowDocument).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve
      }),
  )
  let write!: Promise<void>
  await act(async () => {
    write = editor.save()
  })
  await act(async () => editor.addNode("end"))
  await act(async () => {
    finish()
    await write
  })
  expect(editor.dirty).toBe(true)
  await open(2)
  expect(vi.mocked(saveWorkflowDocument).mock.lastCall?.[1].nodes).toHaveLength(2)
})

it("cannot write an unloaded or failed document", async () => {
  let reject!: (reason: Error) => void
  vi.mocked(loadWorkflowDocument).mockImplementationOnce(
    () =>
      new Promise((_, fail) => {
        reject = fail
      }),
  )
  await open(1)
  await expect(editor.save()).rejects.toThrow()
  await act(async () => reject(new Error("unavailable")))
  await act(async () => editor.addNode("end"))
  await open(2)
  expect(saveWorkflowDocument).not.toHaveBeenCalled()
})

it("reports a failed unmount flush", async () => {
  await open(1)
  await act(async () => editor.addNode("template"))
  vi.mocked(saveWorkflowDocument).mockRejectedValueOnce(new Error("disk full"))
  await open(2)
  expect(toast.error).toHaveBeenCalledWith("Failed to save workflow", { description: "disk full" })
})
