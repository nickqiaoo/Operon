// @vitest-environment jsdom
import { act, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { IntlProvider } from 'react-intl'
import { expect, it, vi } from 'vitest'
import { usePhoneTitle } from '@/components/coordinator/PhonePanels'
import { MobileHeaderContext, type MobileHeaderShell } from './MobileHeader'
import { MobileCoordinator } from './MobileCoordinator'
import { useNavigationStore } from '@/stores/navigation-store'
import { dispatchBack, useMobileSwipeBack } from '@/hooks/useAndroidBackButton'

type SwipeEvent = { id: string; gesture: string; phase: 'begin' | 'cancel' | 'commit' }
const swipe = vi.hoisted(() => ({
  target: vi.fn(async (_options: { id: string | null; preview?: boolean }) => {}),
  listener: undefined as ((event: SwipeEvent) => void) | undefined,
}))
vi.mock('@/lib/native', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/native')>()),
  nativePlatform: () => 'ios',
  NativeShell: {
    setChatSwipeTarget: swipe.target,
    finishChatSwipe: async () => {},
    addListener: async (name: string, listener: (event: SwipeEvent) => void) => {
      if (name === 'chatSwipe') swipe.listener = listener
      return {
        remove: async () => {
          if (swipe.listener === listener) swipe.listener = undefined
        },
      }
    },
  },
}))

function SwipeBridge() {
  useMobileSwipeBack()
  return null
}

vi.mock('@/stores/workspace-sync', () => ({ switchPanelOwner: vi.fn() }))
vi.mock('@/stores/coordinator-ui-store', () => ({ useCoordinatorUiStore: () => false }))
vi.mock('@/components/coordinator/CoordinatorPanels', () => ({
  CoordinatorPanelProvider: ({ children }: { children: ReactNode }) => children,
  CoordinatorSlot: ({ section }: { section: string }) => <div data-panel={section}>{section}</div>,
}))
vi.mock('@/components/bot/BotHomePage', () => ({
  BotHomePage: () => {
    usePhoneTitle('Alex', 'Air')
    return <textarea />
  },
}))
vi.mock('@/components/logical-project/LogicalProjectPage', () => ({
  LogicalProjectPage: () => {
    usePhoneTitle('Operon', 'Studio')
    return <textarea />
  },
}))

it.each([
  { project: true, title: 'Operon', primary: 'overview', details: 'context', other: 'pulls', reduceMotion: false },
  { project: false, title: 'Alex', primary: 'activity', details: 'bot', other: 'bot-files', reduceMotion: false },
  { project: false, title: 'Alex', primary: 'activity', details: 'bot', other: 'bot-files', reduceMotion: true },
])(
  'routes the floating $title header to its own panels and back (reduce motion: $reduceMotion)',
  async ({ project, title, primary, details, other, reduceMotion }) => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    const container = document.createElement('div')
    const root = createRoot(container)
    const onBack = vi.fn()
    const onPreviewRoot = vi.fn()
    const drag = (gesture: string, phase: SwipeEvent['phase']) => {
      const target = swipe.target.mock.calls.at(-1)?.[0]
      expect(target?.preview).toBe(true)
      if (!target?.id || !swipe.listener) throw new Error('Missing swipe target')
      const id = target.id
      return act(async () => swipe.listener?.({ id, gesture, phase }))
    }
    const publishHeader = vi.fn<MobileHeaderShell['publishHeader']>()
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
      publishHeader,
      clearHeader: vi.fn(),
    }
    const header = () => publishHeader.mock.calls.at(-1)![1]
    const animation = { pause: vi.fn(), play: vi.fn(), cancel: vi.fn() }
    const animate = vi.fn(() => animation)
    const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'animate')
    Object.defineProperty(HTMLElement.prototype, 'animate', { configurable: true, value: animate })
    vi.stubGlobal('matchMedia', () => ({ matches: reduceMotion }))
    const shouldAnimate = !project && !reduceMotion
    try {
      await act(async () =>
        root.render(
          <IntlProvider locale="en">
            <MobileHeaderContext.Provider value={shell}>
              <SwipeBridge />
              <MobileCoordinator
                onPreviewRoot={onPreviewRoot}
                project={project}
                keyboardOpen={false}
                onBack={onBack}
                onOpenChat={vi.fn()}
              />
            </MobileHeaderContext.Provider>
          </IntlProvider>,
        ),
      )
      expect(container.querySelector('header')).toBeNull()
      expect(header().navigation?.title).toBe(title)
      await act(async () => header().actions?.[0].onClick())
      expect(container.textContent).toBe(primary)
      if (shouldAnimate) await vi.waitFor(() => expect(animation.play).toHaveBeenCalledOnce())
      const panel = container.querySelector('[data-panel]')!
      await drag('panel', 'begin')
      expect(header().navigation?.title).toBe(title)
      expect(onPreviewRoot).not.toHaveBeenCalled()
      expect(panel.closest('[hidden]')).not.toBeNull()
      await drag('panel', 'cancel')
      expect(panel.closest('[hidden]')).toBeNull()
      expect(container.contains(panel)).toBe(true)
      expect(container.textContent).toBe(primary)
      expect(animate).toHaveBeenCalledTimes(shouldAnimate ? 1 : 0)
      await act(async () => header().menu?.onSelect(other))
      if (shouldAnimate) expect(animation.cancel).toHaveBeenCalledOnce()
      expect(container.textContent).toBe(other)
      await act(async () => header().navigation?.onBack())
      expect(onBack).not.toHaveBeenCalled()
      expect(header().navigation?.onTitlePress).toBeUndefined()
      expect(header().menu?.nodes.map((node) => node.id)).toContain(details)
      await act(async () => header().menu?.onSelect(details))
      expect(container.textContent).toBe(details)
      await act(async () => {
        expect(dispatchBack()).toBe(true)
      })
      const owner = project
        ? ({ kind: 'project', logicalProjectId: 'test' } as const)
        : ({ kind: 'bot', botId: 7 } as const)
      await act(async () =>
        useNavigationStore.getState().showMain({ ...owner, thread: { chatId: 9, title: 'Worker' } }),
      )
      await drag('expanded', 'begin')
      expect(onPreviewRoot).not.toHaveBeenCalled()
      await drag('expanded', 'commit')
      expect(useNavigationStore.getState().main).toEqual(owner)
      expect(onBack).not.toHaveBeenCalled()
      const draft = container.querySelector('textarea')!
      draft.value = 'unsent'
      await drag('home', 'begin')
      expect(onPreviewRoot).toHaveBeenLastCalledWith(true)
      await drag('home', 'cancel')
      expect(onPreviewRoot).toHaveBeenLastCalledWith(false)
      expect(container.querySelector('textarea')).toBe(draft)
      expect(draft.value).toBe('unsent')
      expect(onBack).not.toHaveBeenCalled()
      await drag('return', 'begin')
      await drag('return', 'commit')
      expect(onBack).toHaveBeenCalledOnce()
    } finally {
      await act(async () => root.unmount())
      if (original) Object.defineProperty(HTMLElement.prototype, 'animate', original)
      else Reflect.deleteProperty(HTMLElement.prototype, 'animate')
      vi.unstubAllGlobals()
      useNavigationStore.getState().showWorkbench()
    }
  },
)
