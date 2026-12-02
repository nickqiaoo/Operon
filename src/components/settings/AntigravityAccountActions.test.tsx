// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { IntlProvider } from "react-intl"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { api } from "@/lib/api"
import { AntigravityAccountActions } from "./AntigravityAccountActions"

vi.mock("@/lib/api", () => ({ api: { antigravityAuthStatus: vi.fn(), antigravityAuthAction: vi.fn() } }))
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

const SIGNED_OUT = { signedIn: false, authType: null }
const SIGNED_IN = { signedIn: true, authType: "oauth-personal" }

let container: HTMLDivElement
let root: Root
let client: QueryClient
let status: { signedIn: boolean; authType: string | null }

const settle = () => new Promise((resolve) => setTimeout(resolve, 20))
const buttons = () => [...container.querySelectorAll("button")].map((b) => b.textContent)

async function render() {
    await act(async () => {
        root.render(<QueryClientProvider client={client}><IntlProvider locale="en"><AntigravityAccountActions /></IntlProvider></QueryClientProvider>)
    })
    await act(settle)
}

async function click(name: string) {
    const button = [...container.querySelectorAll("button")].find((b) => b.textContent === name)
    await act(async () => { button!.click(); await settle() })
    await act(settle)
}

beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    vi.resetAllMocks()
    vi.mocked(api.antigravityAuthStatus).mockImplementation(async () => status)
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    container = document.createElement("div")
    root = createRoot(container)
})

afterEach(async () => {
    await act(async () => root.unmount())
    client.clear()
})

it.each([
    ["nothing configured", SIGNED_OUT, ["Sign in with Google"]],
    ["Google without a token", { signedIn: false, authType: "oauth-personal" }, ["Sign in with Google"]],
    ["Google signed in", SIGNED_IN, ["Switch account", "Sign out"]],
    ["another method", { signedIn: false, authType: "gemini-api-key" }, ["Sign in with Google", "Sign out"]],
])("offers the actions for: %s", async (_name, next, expected) => {
    status = next
    await render()
    expect(buttons()).toEqual(expected)
})

it("follows the state through sign-in and sign-out", async () => {
    vi.mocked(api.antigravityAuthAction).mockImplementation(async (action) => {
        status = action === "logout" ? SIGNED_OUT : SIGNED_IN
        return { success: true }
    })
    status = SIGNED_OUT
    await render()
    await click("Sign in with Google")
    expect(buttons()).toEqual(["Switch account", "Sign out"])
    await click("Sign out")
    expect(buttons()).toEqual(["Sign in with Google"])
})

it("re-reads the state when switching signs out but the new sign-in fails", async () => {
    vi.mocked(api.antigravityAuthAction).mockImplementation(async () => {
        status = SIGNED_OUT
        throw new Error("Signed out. Sign-in failed")
    })
    status = SIGNED_IN
    await render()
    await click("Switch account")
    expect(buttons()).toEqual(["Sign in with Google"])
})

it("shows why the state could not be read", async () => {
    vi.mocked(api.antigravityAuthStatus).mockRejectedValue(new Error("boom"))
    await render()
    expect(container.textContent).toContain("boom")
    expect(buttons()).toEqual(["Retry"])
})
