// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { IntlProvider } from 'react-intl'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { api } from '@/lib/api'
import { MobileUsageStrip } from './MobileUsageStrip'

vi.mock('@/lib/api', () => ({
  api: { aiGetCodexUsage: vi.fn(), aiGetClaudeUsage: vi.fn(), aiGetAntigravityUsage: vi.fn(), aiGetGrokUsage: vi.fn() },
}))
vi.mock('@/lib/event-stream', () => ({ subscribeEvents: vi.fn(() => ({ close: vi.fn() })) }))
vi.mock('@/components/project/RemoteMachineTrees', () => ({
  useOtherMachines: () => [],
  useMachinePages: () => [],
  useThisMachineLabel: () => null,
}))

let root: Root
let client: QueryClient
let container: HTMLDivElement

const render = async (active: boolean) => {
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <IntlProvider locale="en">
          <MobileUsageStrip active={active} />
        </IntlProvider>
      </QueryClientProvider>,
    ),
  )
  await act(() => new Promise((resolve) => setTimeout(resolve, 20)))
}
const strip = () => container.querySelector<HTMLButtonElement>('[data-testid="mobile-usage"]')

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
  }))
  vi.clearAllMocks()
  vi.mocked(api.aiGetClaudeUsage).mockResolvedValue({
    success: true,
    data: {
      subscriptionType: 'max_20x',
      windows: { five_hour: { status: 'allowed', utilization: 10 }, seven_day: { status: 'allowed', utilization: 60 } },
    },
  })
  vi.mocked(api.aiGetCodexUsage).mockResolvedValue({ success: true })
  vi.mocked(api.aiGetAntigravityUsage).mockResolvedValue({ success: true, data: null })
  vi.mocked(api.aiGetGrokUsage).mockResolvedValue({
    success: true,
    data: {
      buckets: [{ group: 'Grok', label: 'Weekly limit remaining', remainingPercent: 5 }],
      fetchedAt: 1,
    },
  })
  client = new QueryClient()
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  client.clear()
  vi.unstubAllGlobals()
})

it('prints the 5-hour window beside each ring, even with less of the week left, and leaves out providers without a quota', async () => {
  await render(true)
  expect(
    Array.from(strip()!.querySelectorAll('[data-provider]'), (el) => [
      el.getAttribute('data-provider'),
      el.textContent,
    ]),
  ).toEqual([
    ['claude-code', '90%'],
    ['grok', '5%'],
  ])
  expect(strip()!.getAttribute('aria-label')).toBe('Usage, Claude 90% left, Grok 5% left')
})

it("opens every provider's windows in one sheet, and closes it when Focus is covered", async () => {
  await render(true)
  await act(async () => strip()!.click())
  const details = document.querySelector('[data-testid="mobile-usage-details"]')
  expect(Array.from(details!.querySelectorAll('h3'), (el) => el.textContent)).toEqual(['Claude · Max 20x plan', 'Grok'])
  expect(details!.textContent).toContain('5-hour limit90% left')
  expect(details!.textContent).toContain('Weekly limit40% left')
  await render(false)
  await render(true)
  await vi.waitFor(() => expect(document.querySelector('[data-testid="mobile-usage-details"]')).toBeNull())
})

it('asks for nothing while Focus is hidden, and shows nothing when no provider has a quota', async () => {
  vi.mocked(api.aiGetClaudeUsage).mockResolvedValue({ success: true })
  vi.mocked(api.aiGetGrokUsage).mockResolvedValue({ success: true, data: null })
  await render(false)
  expect(api.aiGetClaudeUsage).not.toHaveBeenCalled()
  expect(strip()).toBeNull()
  await render(true)
  expect(api.aiGetClaudeUsage).toHaveBeenCalledOnce()
  expect(strip()).toBeNull()
})
