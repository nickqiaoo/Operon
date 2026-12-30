// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { IntlProvider } from 'react-intl'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { api } from '@/lib/api'
import { aiUsageKeys } from '@/lib/chat-queries'
import { AccountUsageRail } from './AccountUsageRail'

vi.mock('@/lib/api', () => ({
  api: { aiGetCodexUsage: vi.fn(), aiGetClaudeUsage: vi.fn(), aiGetAntigravityUsage: vi.fn(), aiGetGrokUsage: vi.fn() },
}))
vi.mock('@/lib/event-stream', () => ({ subscribeEvents: vi.fn(() => ({ close: vi.fn() })) }))

type Result<K extends keyof typeof api> = Awaited<ReturnType<Extract<(typeof api)[K], (...args: never[]) => unknown>>>
type Claude = Result<'aiGetClaudeUsage'>
type Codex = Result<'aiGetCodexUsage'>
type Antigravity = Result<'aiGetAntigravityUsage'>
type Grok = Result<'aiGetGrokUsage'>

const CLAUDE: Claude = { success: true, data: { windows: { five_hour: { status: 'allowed', utilization: 10 } } } }
const CODEX: Codex = {
  success: true,
  data: {
    rateLimits: {
      limitId: 'codex',
      limitName: null,
      primary: { usedPercent: 12, windowDurationMins: 300, resetsAt: null },
      secondary: null,
      credits: null,
      planType: 'pro',
    },
  },
}
const ANTIGRAVITY: Antigravity = {
  success: true,
  data: {
    buckets: [{ group: 'Gemini Models', label: 'Weekly Limit Remaining', remainingPercent: 97 }],
    fetchedAt: 1,
  },
}
const GROK: Grok = {
  success: true,
  data: {
    buckets: [{ group: 'Grok', label: 'Weekly limit remaining', remainingPercent: 42 }],
    plan: 'SuperGrok Lite',
    fetchedAt: 1,
  },
}

let root: Root
let container: HTMLDivElement
let client: QueryClient
let finish: {
  claude: (r: Claude) => void
  codex: (r: Codex) => void
  antigravity: (r: Antigravity) => void
  grok: (r: Grok) => void
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 20))
const flush = async (run: () => void = () => {}) => {
  await act(async () => {
    run()
    await settle()
  })
  await act(settle)
}
/** The rail top to bottom: a spinner reads "…Name", a ring by its test id. */
const rail = () =>
  [...container.querySelectorAll('[role="progressbar"],button[data-testid^="rail-usage-"]')].map((el) =>
    el.getAttribute('role') === 'progressbar' ? `…${el.getAttribute('aria-label')}` : el.getAttribute('data-testid'),
  )

beforeEach(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  finish = {} as typeof finish
  vi.mocked(api.aiGetClaudeUsage).mockImplementation(
    () =>
      new Promise((resolve) => {
        finish.claude = resolve
      }),
  )
  vi.mocked(api.aiGetCodexUsage).mockImplementation(
    () =>
      new Promise((resolve) => {
        finish.codex = resolve
      }),
  )
  vi.mocked(api.aiGetAntigravityUsage).mockImplementation(
    () =>
      new Promise((resolve) => {
        finish.antigravity = resolve
      }),
  )
  vi.mocked(api.aiGetGrokUsage).mockImplementation(
    () =>
      new Promise((resolve) => {
        finish.grok = resolve
      }),
  )
  client = new QueryClient()
  container = document.createElement('div')
  root = createRoot(container)
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <IntlProvider locale="en">
          <TooltipProvider>
            <AccountUsageRail />
          </TooltipProvider>
        </IntlProvider>
      </QueryClientProvider>,
    )
  })
  await flush()
})

afterEach(async () => {
  await act(async () => root.unmount())
  client.clear()
})

it('spins for each provider and swaps its ring in place as readings arrive', async () => {
  expect(rail()).toEqual(['…Claude', '…Codex', '…Antigravity', '…Grok'])
  await flush(() => finish.antigravity(ANTIGRAVITY))
  expect(rail()).toEqual(['…Claude', '…Codex', 'rail-usage-antigravity', '…Grok'])
  await flush(() => finish.claude(CLAUDE))
  expect(rail()).toEqual(['rail-usage-claude-code', '…Codex', 'rail-usage-antigravity', '…Grok'])
  await flush(() => finish.codex(CODEX))
  expect(rail()).toEqual(['rail-usage-claude-code', 'rail-usage-codex', 'rail-usage-antigravity', '…Grok'])
  await flush(() => finish.grok(GROK))
  expect(rail()).toEqual(['rail-usage-claude-code', 'rail-usage-codex', 'rail-usage-antigravity', 'rail-usage-grok'])
})

it('draws the remaining 42% on the left of the weekly ring', async () => {
  await flush(() => finish.grok(GROK))
  const ring = container.querySelector('[data-testid="rail-usage-grok"]')
  expect(ring?.getAttribute('aria-label')).toContain('42% left')
  const fill = ring?.querySelector('path[stroke-dasharray]')
  await vi.waitFor(() => expect(fill?.getAttribute('stroke-dasharray')).toBe('42 200'))
  // Both SVG semicircles must sweep counter-clockwise from the top.
  const arcs = fill?.getAttribute('d')?.split(' A ').slice(1)
  expect(arcs?.map((arc) => arc.split(' ')[4])).toEqual(['0', '0'])
})

it('keeps the Grok ring visible when the full weekly budget remains', async () => {
  await flush(() =>
    finish.grok({
      success: true,
      data: {
        buckets: [{ group: 'Grok', label: 'Weekly limit remaining', remainingPercent: 100 }],
        fetchedAt: 1,
      },
    }),
  )
  expect(container.querySelector('[data-testid="rail-usage-grok"]')?.getAttribute('aria-label')).toContain('100% left')
})

it('drops a provider that has nothing to report', async () => {
  await flush(() => finish.antigravity({ success: true, data: null }))
  await flush(() => finish.grok({ success: true, data: null }))
  expect(rail()).toEqual(['…Claude', '…Codex'])
})

it('does not spin again when a provider that failed is polled later', async () => {
  // A first read that gave up, as for an account that is not signed in.
  client.setQueryDefaults(aiUsageKeys.claude(), { retry: false })
  const query = client.getQueryCache().find({ queryKey: aiUsageKeys.claude() })!
  await flush(() => {
    query.setState({
      ...query.state,
      status: 'error',
      error: new Error('no'),
      errorUpdateCount: 1,
      fetchStatus: 'fetching',
    })
  })
  await flush(() => {
    query.setState({ ...query.state, status: 'pending', error: null })
  })
  expect(rail()).toEqual(['…Codex', '…Antigravity', '…Grok'])
})

it('draws one whole ring for a provider with a single budget, not a split one with a bare arc', async () => {
  await flush(() => finish.grok(GROK))
  await flush(() => finish.codex(CODEX))
  const arcs = (id: string) => container.querySelectorAll(`[data-testid="rail-usage-${id}"] svg > g`).length
  // Grok: one weekly pool. Codex here reports only its 5-hour window — same rule.
  expect(arcs('grok')).toBe(1)
  expect(arcs('codex')).toBe(1)
})
