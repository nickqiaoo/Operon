import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act } from "react"
import { createRoot } from "react-dom/client"
import { IntlProvider } from "react-intl"
import { expect, test, vi } from "vitest"
import { api } from "@/lib/api"
import { FilePreviewPane } from "./FilePreviewPane"

test("opens a deep citation and finds offscreen matches in a virtualized source file", async () => {
  const source = Array.from({ length: 75098 }, (_, i) =>
    i === 20 || i === 74000 ? "// unique_search_marker" : "export const value" + i + " = " + i,
  ).join("\n")
  const read = vi.spyOn(api, "readFile").mockResolvedValue(source)
  const container = document.body.appendChild(document.createElement("div"))
  const toolbar = container.appendChild(document.createElement("div"))
  const mount = container.appendChild(document.createElement("div"))
  const style = container.appendChild(document.createElement("style"))
  style.textContent = ".test-preview .code-scrollbar { height: 400px; overflow: auto; --diffs-line-height: 17px; }"
  const root = createRoot(mount)
  try {
    await act(async () => root.render(
      <IntlProvider locale="en"><QueryClientProvider client={new QueryClient()}>
        <FilePreviewPane selectedPath="/large.mjs" gotoLine={67719} toolbarEndSlot={toolbar} className="test-preview" />
      </QueryClientProvider></IntlProvider>,
    ))
    const rows = () => container.querySelector("diffs-container")?.shadowRoot
    const row = (line: number) => rows()?.querySelector('[data-content] [data-line="' + line + '"]')
    await expect.poll(() => row(67719)?.textContent).toContain("value67718")
    const viewport = container.querySelector(".code-scrollbar")!.getBoundingClientRect()
    await expect.poll(() => {
      const rect = row(67719)?.getBoundingClientRect()
      return rect != null && rect.top >= viewport.top && rect.bottom <= viewport.bottom
    }).toBe(true)
    expect(rows()!.querySelectorAll("[data-line]").length).toBeLessThan(1000)
    await act(async () => toolbar.querySelector("button")!.click())
    const input = container.querySelector("input")!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "unique_search_marker")
      input.dispatchEvent(new Event("input", { bubbles: true }))
    })
    await expect.poll(() => container.querySelector('[role="search"]')?.textContent).toContain("1 of 2")
    await expect.poll(() => row(21)?.textContent).toContain("unique_search_marker")
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Next match"]')!.click())
    await expect.poll(() => row(74001)?.textContent).toContain("unique_search_marker")
    await expect.poll(() => CSS.highlights.get("file-find-current")?.values().next().value?.toString()).toBe("unique_search_marker")
  } finally {
    await act(async () => root.unmount())
    container.remove()
    read.mockRestore()
  }
})

test("virtualizes an ordinary source file: deep jumps and offscreen find still work", async () => {
  const source = Array.from({ length: 2000 }, (_, i) =>
    i === 10 || i === 1800 ? "// medium_search_marker" : "export const value" + i + " = " + i,
  ).join("\n")
  const read = vi.spyOn(api, "readFile").mockResolvedValue(source)
  const container = document.body.appendChild(document.createElement("div"))
  const toolbar = container.appendChild(document.createElement("div"))
  const mount = container.appendChild(document.createElement("div"))
  const style = container.appendChild(document.createElement("style"))
  style.textContent = ".test-preview .code-scrollbar { height: 400px; overflow: auto; --diffs-line-height: 17px; }"
  const root = createRoot(mount)
  try {
    await act(async () => root.render(
      <IntlProvider locale="en"><QueryClientProvider client={new QueryClient()}>
        <FilePreviewPane selectedPath="/medium.ts" gotoLine={1500} toolbarEndSlot={toolbar} className="test-preview" />
      </QueryClientProvider></IntlProvider>,
    ))
    const rows = () => container.querySelector("diffs-container")?.shadowRoot
    const row = (line: number) => rows()?.querySelector('[data-content] [data-line="' + line + '"]')
    await expect.poll(() => row(1500)?.textContent).toContain("value1499")
    // Only the rows around the viewport are in the DOM, not all 2,000.
    expect(rows()!.querySelectorAll("[data-content] [data-line]").length).toBeLessThan(1000)
    await act(async () => toolbar.querySelector("button")!.click())
    const input = container.querySelector("input")!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "medium_search_marker")
      input.dispatchEvent(new Event("input", { bubbles: true }))
    })
    await expect.poll(() => container.querySelector('[role="search"]')?.textContent).toContain("1 of 2")
    await expect.poll(() => row(11)?.textContent).toContain("medium_search_marker")
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Next match"]')!.click())
    await expect.poll(() => row(1801)?.textContent).toContain("medium_search_marker")
    await expect.poll(() => CSS.highlights.get("file-find-current")?.values().next().value?.toString()).toBe("medium_search_marker")
  } finally {
    await act(async () => root.unmount())
    container.remove()
    read.mockRestore()
  }
})
