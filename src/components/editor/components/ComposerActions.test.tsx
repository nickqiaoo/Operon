// @vitest-environment jsdom
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { IntlProvider } from 'react-intl'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useMentionOverlay } from './useMentionOverlay'
import { ThinkingEffortPicker } from './ThinkingEffortPicker'
import { installedPluginsOn } from '@/lib/plugin-queries'
import { installedSkillsOn } from '@/lib/skill-queries'
import { appCatalog } from '@/lib/mcp-app-queries'

vi.mock('@/stores/project-store', () => ({ useProjectStore: () => null }))
vi.mock('@/hooks/useIsMobile', () => ({ useIsMobileShell: () => false }))

let root: Root
let host: HTMLDivElement
let client: QueryClient

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  client = new QueryClient()
  client.setQueryData(installedPluginsOn().queryKey, [
    {
      id: 'a',
      displayName: 'A',
      enabled: true,
      state: 'ok',
      source: 'local-path',
      skillCount: 0,
      mcpServerCount: 0,
      enabledMcpServerCount: 0,
      hasErrors: false,
    },
  ])
  client.setQueryData(installedSkillsOn().queryKey, [])
  client.setQueryData(appCatalog().queryKey, [])
})

afterEach(() => {
  act(() => root.unmount())
  client.clear()
  host.remove()
  vi.unstubAllGlobals()
})

it('puts Goal and Plan before plugins and removes only the @ query when toggled', () => {
  const toggle = vi.fn()
  const actions = (['goal', 'plan'] as const).map((id) => ({
    id,
    label: id,
    active: false,
    disabled: false,
    description: '',
    toggle,
  }))
  let overlay: ReturnType<typeof useMentionOverlay>
  function Draft() {
    const [input, setInput] = useState('before @ after')
    overlay = useMentionOverlay({ input, setInput, enabled: true, actions })
    return <span>{input}</span>
  }
  act(() =>
    root.render(
      <QueryClientProvider client={client}>
        <Draft />
      </QueryClientProvider>,
    ),
  )
  act(() => overlay.setMentionCursor(8))
  expect(overlay!.mention.suggestions.map((item) => item.path)).toEqual(['goal', 'plan', 'plugin:a'])
  act(() => overlay.handleMentionSelect(overlay.mention.suggestions[1], 8))
  expect(toggle).toHaveBeenCalledOnce()
  expect(host.textContent).toBe('before after')
  expect(overlay!.mention.isOpen).toBe(false)
})

it('keeps Fast inside the effort picker and leaves the chosen effort unchanged', async () => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
  const change = vi.fn()
  function Picker() {
    const [open, setOpen] = useState(false)
    const [fast, setFast] = useState(false)
    return (
      <ThinkingEffortPicker
        options={[
          { value: 'low', label: 'Low' },
          { value: 'high', label: 'High' },
        ]}
        value="high"
        onChange={change}
        open={open}
        onOpenChange={setOpen}
        fast={{ enabled: fast, toggle: () => setFast(!fast) }}
      />
    )
  }
  act(() =>
    root.render(
      <IntlProvider locale="en">
        <Picker />
      </IntlProvider>,
    ),
  )
  const bolt = () => document.querySelector<HTMLButtonElement>('[data-testid="chat-fast-toggle"]')
  expect(bolt()).toBeNull()
  await act(async () => host.querySelector('button')!.click())
  expect(bolt()?.getAttribute('aria-pressed')).toBe('false')
  act(() => bolt()!.click())
  expect(bolt()?.getAttribute('aria-pressed')).toBe('true')
  expect(document.querySelector('[data-testid="chat-thinking-level"]')?.textContent).toBe('High')
  expect(change).not.toHaveBeenCalled()
})
