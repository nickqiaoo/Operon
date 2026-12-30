// @vitest-environment jsdom
import { act, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { IntlProvider } from 'react-intl'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { PullOverview } from '@shared/code-review'
import type { ReviewMachine } from './use-review-machine'

const native = vi.hoisted(() => ({
  listeners: new Set<(event: { phase: string; id?: string; gesture: string }) => void>(),
  target: undefined as string | null | undefined,
}))
vi.mock('@/lib/native', async (original) => ({
  ...(await original<typeof import('@/lib/native')>()),
  nativePlatform: () => 'ios',
  nativeTopBarTakesSpace: () => false,
  NativeShell: {
    addListener: async (_: string, listener: (event: { phase: string; id?: string; gesture: string }) => void) => {
      native.listeners.add(listener)
      return {
        remove: async () => {
          native.listeners.delete(listener)
        },
      }
    },
    setChatSwipeTarget: async ({ id }: { id: string | null }) => {
      native.target = id
    },
    finishChatSwipe: async () => {},
  },
}))
vi.mock('@pierre/diffs/react', () => ({ PatchDiff: ({ patch }: { patch: string }) => <pre>{patch}</pre> }))
const review = vi.hoisted(() => ({ machines: [] as ReviewMachine[], retry: () => {} }))
vi.mock('./use-review-machine', () => ({
  useReviewMachine: () => ({
    ...review,
    found: review.machines.find((m) => m.state === 'signed-in'),
    asking: false,
    fallback: review.machines[0],
  }),
}))
const url = 'https://github.com/acme/operon/pull/412'
const item = {
  url,
  repo: 'acme/operon',
  number: 412,
  title: 'Keep the composer up',
  state: 'OPEN',
  isDraft: false,
  author: { login: 'bee' },
  updatedAt: '2026-12-29T00:00:00Z',
  additions: 1,
  deletions: 0,
  reviewDecision: '',
} as const
const pull: PullOverview = {
  ...item,
  body: '',
  createdAt: item.updatedAt,
  headRefName: 'fix',
  baseRefName: 'main',
  headRefOid: 'h1',
  baseRefOid: 'b1',
  changedFiles: 1,
  commentCount: 0,
  mergeable: 'MERGEABLE',
  mergeStateStatus: 'CLEAN',
  autoMerge: false,
  runs: [],
  reviewers: [],
  activity: [],
  activityTruncated: false,
  viewer: { login: 'me', isAuthor: false, canMerge: true, canRequestReviews: false },
  mergeMethods: ['squash'],
}
vi.mock('@/lib/chat-api-context', async (original) => ({
  ...(await original<typeof import('@/lib/chat-api-context')>()),
  useChatApi: () => ({
    reviewPulls: async (group: string) => (group === 'review' ? { items: [item], total: 1 } : { items: [], total: 0 }),
    reviewPull: async () => pull,
    reviewFiles: async () => ({
      head: 'h1',
      base: 'b1',
      truncated: false,
      files: [{ path: 'src/a.ts', status: 'M', additions: 1, deletions: 0, patch: '@@ -1 +1 @@\n+a\n', sha: 's1' }],
    }),
    reviewThreads: async () => ({ threads: [] }),
    reviewReport: async () => ({ report: null }),
    reviewChats: async () => ({ chats: [] }),
  }),
}))

import { dispatchBack, useMobileSwipeBack } from '@/hooks/useAndroidBackButton'
import { MobileCodeReview, type OpenPulls } from './MobileCodeReview'
import { MobileHeaderContext, type MobileHeaderShell, type MobileHeaderSpec } from './MobileHeader'
import { NativeFeaturesContext } from './useMobileTabs'

Object.assign(globalThis, {
  IS_REACT_ACT_ENVIRONMENT: true,
  ResizeObserver: class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
})
window.matchMedia = ((media: string) => ({
  media,
  matches: true,
  addEventListener() {},
  removeEventListener() {},
})) as unknown as typeof window.matchMedia

let container: HTMLDivElement
let root: ReturnType<typeof createRoot>
/** What the bar shows now: at most one page may have it. */
const bar = new Map<object, MobileHeaderSpec>()
const title = () => {
  expect(bar.size).toBe(1)
  return [...bar.values()][0].navigation?.title
}
const onBack = vi.fn()
const onPreviewUnder = vi.fn()
let change: (open: OpenPulls) => void

beforeEach(() => {
  review.machines = [{ key: 'local', label: 'Studio', online: true, state: 'signed-in' }]
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
  bar.clear()
  vi.clearAllMocks()
})
afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
})

const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20))
  })
const press = async (text: string) => {
  const button = [...container.querySelectorAll('button')].find(
    (b) => !b.closest('[hidden]') && (b.getAttribute('aria-label') ?? b.textContent)?.includes(text),
  )
  expect(button, text).toBeTruthy()
  await act(async () => button!.click())
  await settle()
}
const back = async () => {
  await act(async () => {
    dispatchBack()
  })
  await settle()
}
const swipe = (phase: 'begin' | 'cancel' | 'commit') =>
  act(async () => {
    for (const listener of [...native.listeners]) listener({ phase, id: native.target ?? undefined, gesture: 'g' })
  })

async function render(first: OpenPulls, features: { floatingControls?: boolean } = {}) {
  const shell: MobileHeaderShell = {
    native: true,
    nativeRootHeaders: true,
    topInset: '0px',
    barHeight: 44,
    tabBarOverlay: 0,
    projectName: null,
    workspaceName: null,
    openContext: vi.fn(),
    bell: null,
    publishHeader: (owner, spec) => {
      bar.set(owner, spec)
    },
    clearHeader: (owner) => {
      bar.delete(owner)
    },
  }
  const Shell = () => {
    const [open, setOpen] = useState(first)
    useEffect(() => {
      change = setOpen
    }, [])
    useMobileSwipeBack()
    return (
      <MobileCodeReview
        open={open}
        keyboardOpen={false}
        onChange={setOpen}
        onBack={onBack}
        onPreviewUnder={onPreviewUnder}
      />
    )
  }
  await act(async () =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <IntlProvider locale="en">
          <NativeFeaturesContext value={features}>
            <MobileHeaderContext.Provider value={shell}>
              <Shell />
            </MobileHeaderContext.Provider>
          </NativeFeaturesContext>
        </IntlProvider>
      </QueryClientProvider>,
    ),
  )
  await settle()
}

it('gives the bar to one page at a time, and goes back one at a time', async () => {
  await render({ list: true, urls: [] })
  expect(title()).toBe('Code Review')
  await press('Keep the composer up')
  expect(title()).toBe('#412')
  await press('Changes')
  await press('a.ts')
  expect(title()).toBe('a.ts')
  await back()
  expect(title()).toBe('#412')
  await back()
  expect(title()).toBe('Code Review')
  expect(onBack).not.toHaveBeenCalled()
  await back()
  expect(onBack).toHaveBeenCalledOnce()
})

it('shows the page underneath while a swipe back is under way', async () => {
  await render({ list: true, urls: [url] })
  await swipe('begin')
  expect(title()).toBe('Code Review')
  await swipe('cancel')
  expect(title()).toBe('#412')
  await swipe('begin')
  await swipe('commit')
  await settle()
  expect(title()).toBe('Code Review')
  await swipe('begin')
  expect(onPreviewUnder).toHaveBeenLastCalledWith(true)
  await swipe('cancel')
  expect(onPreviewUnder).toHaveBeenLastCalledWith(false)
})

it('goes from a link straight back to where the link was', async () => {
  await render({ list: false, urls: [url] })
  expect(title()).toBe('#412')
  await swipe('begin')
  expect(onPreviewUnder).toHaveBeenLastCalledWith(true)
  await swipe('cancel')
  expect(onPreviewUnder).toHaveBeenLastCalledWith(false)
  await back()
  expect(onBack).toHaveBeenCalledOnce()
})

it('keeps a pull request as it was under one opened from it', async () => {
  const next = 'https://github.com/acme/operon/pull/413'
  await render({ list: false, urls: [url] })
  await press('Changes')
  await press('a.ts')
  await act(async () => change({ list: false, urls: [url, next] }))
  await settle()
  expect(title()).toBe('#413')
  await swipe('begin')
  expect(title()).toBe('a.ts')
  await swipe('cancel')
  expect(title()).toBe('#413')
  await swipe('begin')
  await swipe('commit')
  await settle()
  expect(title()).toBe('a.ts')
  await back()
  expect(title()).toBe('#412')
  expect(onPreviewUnder).not.toHaveBeenCalled()
  expect(onBack).not.toHaveBeenCalled()
})

it('says what is missing on which machine, and still leads to GitHub', async () => {
  review.machines = [{ key: 'local', label: 'Studio', online: true, state: 'signed-out' }]
  await render({ list: false, urls: [url] })
  expect(title()).toBe('#412')
  expect(container.textContent).toContain('GitHub CLI on Studio')
  expect(container.textContent).toContain('View on GitHub')
  await act(async () => root.unmount())
  root = createRoot(container)
  bar.clear()
  review.machines = [{ key: 'local', label: 'Studio', online: true, state: 'outdated' }]
  await render({ list: true, urls: [] })
  expect(container.textContent).toContain('Update Operon on Studio')
})

it('hands segments and footer pills to the native Liquid Glass shell when available', async () => {
  await render({ list: false, urls: [url] }, { floatingControls: true })
  const current = () => {
    expect(bar.size).toBe(1)
    return [...bar.values()][0]
  }
  expect(container.querySelector('[data-slot="segmented-control"]')).toBeNull()
  expect(current().segments?.items).toEqual([
    { id: 'overview', label: 'Overview' },
    { id: 'changes', label: 'Changes', added: '+1', removed: undefined },
  ])
  expect(current().footer?.actions.map((a) => [a.id, a.symbol])).toEqual([
    ['submit', undefined],
    ['merge', 'GitMerge'],
  ])
  await act(async () => {
    current().segments?.onSelect('changes')
  })
  await settle()
  await press('a.ts')
  expect(title()).toBe('a.ts')
  expect(current().segments).toBeUndefined()
  expect(current().footer?.caption).toBe('0/1 viewed')
  expect(current().footer?.actions.map((a) => a.id)).toEqual(['next'])
})
