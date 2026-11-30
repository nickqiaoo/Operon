// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { IntlProvider } from "react-intl"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { FileJson } from "lucide-react"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

const { fs } = vi.hoisted(() => ({
    fs: {
        files: new Map<string, string>(),
        writeFile: vi.fn<(path: string, content: string) => Promise<void>>(),
    },
}))

vi.mock("@/lib/api", () => ({
    api: {
        getHomePath: async () => "/home/me",
        exists: async (path: string) => fs.files.has(path),
        readFile: async (path: string) => fs.files.get(path) ?? "",
        writeFile: (path: string, content: string) => fs.writeFile(path, content),
    },
}))

const { ConfigEditor } = await import("./ConfigEditor")
const { settingsKeys } = await import("@/lib/settings-queries")
import type { ConfigFileDefinition } from "./useConfigEditor"

const FILES: ConfigFileDefinition<"settings" | "config">[] = [
    { id: "settings", label: "Settings", filename: "settings.json", icon: FileJson, validation: "json" },
    { id: "config", label: "Config", filename: "config.toml", icon: FileJson, validation: "toml" },
]
const SETTINGS = "/home/me/.agent/settings.json"
const CONFIG = "/home/me/.agent/config.toml"

beforeAll(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
})

let root: Root
let container: HTMLDivElement
let client: QueryClient
let onSaved: ReturnType<typeof vi.fn<(fileId: string) => void>>

beforeEach(() => {
    fs.files = new Map([[SETTINGS, '{ "a": 1 }']])
    fs.writeFile.mockReset()
    fs.writeFile.mockImplementation(async (path, content) => {
        fs.files.set(path, content)
    })
    onSaved = vi.fn()
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
})

afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
    client.clear()
})

/** Let queries resolve and React commit. */
async function settle() {
    for (let i = 0; i < 5; i += 1) await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
}

async function render() {
    await act(async () => {
        root.render(
            <QueryClientProvider client={client}>
                <IntlProvider locale="en">
                    <ConfigEditor configDir=".agent" files={FILES} onSaved={onSaved} />
                </IntlProvider>
            </QueryClientProvider>,
        )
    })
    await settle()
}

const textarea = () => container.querySelector("textarea")!
const saveButton = () => [...container.querySelectorAll("button")].find((b) => b.textContent?.includes("Save"))!
const tab = (label: string) => [...container.querySelectorAll("button")].find((b) => b.textContent === label)!

async function type(value: string) {
    await act(async () => {
        const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!
        setter.call(textarea(), value)
        textarea().dispatchEvent(new Event("input", { bubbles: true }))
    })
}

describe("ConfigEditor", () => {
    it("shows the file on disk, and an empty file for one not created yet", async () => {
        await render()
        expect(textarea().value).toBe('{ "a": 1 }')
        expect(saveButton().disabled).toBe(true)

        await act(async () => tab("Config").click())
        await settle()
        expect(textarea().value).toBe("")

        // Saving creates it, under the agent's config directory.
        await type('model = "x"\n')
        await act(async () => saveButton().click())
        await settle()
        expect(fs.writeFile).toHaveBeenCalledWith(CONFIG, 'model = "x"\n')
        expect(onSaved).toHaveBeenCalledWith("config")
    })

    it("saves the draft, then follows the file again", async () => {
        await render()
        await type('{ "a": 2 }')
        expect(saveButton().disabled).toBe(false)

        await act(async () => saveButton().click())
        await settle()

        expect(fs.writeFile).toHaveBeenCalledWith(SETTINGS, '{ "a": 2 }')
        expect(onSaved).toHaveBeenCalledWith("settings")
        expect(container.textContent).toContain("Saved")
        expect(saveButton().disabled).toBe(true)

        // No draft left: an edit made elsewhere shows up on the next read.
        fs.files.set(SETTINGS, '{ "a": 3 }')
        await act(async () => client.invalidateQueries({ queryKey: settingsKeys.agentConfigFile(SETTINGS) }))
        await settle()
        expect(textarea().value).toBe('{ "a": 3 }')
    })

    it("keeps an unsaved draft when the file is read again", async () => {
        await render()
        await type('{ "draft": true }')

        fs.files.set(SETTINGS, '{ "elsewhere": true }')
        await act(async () => client.invalidateQueries({ queryKey: settingsKeys.agentConfigFile(SETTINGS) }))
        await settle()

        expect(textarea().value).toBe('{ "draft": true }')
        expect(saveButton().disabled).toBe(false)
    })

    it("keeps the editor and the draft when a save fails", async () => {
        fs.writeFile.mockRejectedValue(new Error("disk full"))
        await render()
        await type('{ "a": 9 }')

        await act(async () => saveButton().click())
        await settle()

        expect(container.textContent).toContain("Failed to save: disk full")
        expect(textarea().value).toBe('{ "a": 9 }')
        expect(onSaved).not.toHaveBeenCalled()
    })

    it("refuses to save invalid JSON", async () => {
        await render()
        await type("{ nope")
        expect(container.textContent).toContain("Invalid JSON")
        expect(saveButton().disabled).toBe(true)
    })
})
