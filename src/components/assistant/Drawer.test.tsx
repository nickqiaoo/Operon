// @vitest-environment jsdom
import { act, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

type Swipe = { id: string; gesture: string; phase: 'begin' | 'cancel' | 'commit' }
const bridge = vi.hoisted(() => ({
  swipe: undefined as ((event: Swipe) => void) | undefined,
  target: null as string | null,
}))
vi.mock('@/lib/native', () => ({
  nativePlatform: () => 'ios',
  NativeShell: {
    addListener: async (_: string, listener: (event: Swipe) => void) => {
      bridge.swipe = listener
      return { remove: async () => {} }
    },
    setChatSwipeTarget: async ({ id }: { id: string | null }) => {
      bridge.target = id
    },
    finishChatSwipe: async () => {},
  },
}))

import { useMobileSwipeBack, usePageBack } from '@/hooks/useAndroidBackButton'
import { PageVisibleContext } from '@/lib/page-visibility'
import { DrawerShell, useDrawer } from './Drawer'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const container = document.createElement('div')
let root: ReturnType<typeof createRoot>
beforeEach(() => {
  root = createRoot(container)
})
afterEach(() => act(async () => root.unmount()))

function Files() {
  const [file, setFile] = useState<string | null>('notes.md')
  const { shown, active, hidden } = useDrawer(file, () => setFile(null))
  return (
    shown && (
      <DrawerShell active={active} hidden={hidden}>
        <textarea defaultValue={shown} />
      </DrawerShell>
    )
  )
}
const swipe = (phase: Swipe['phase']) =>
  act(async () => bridge.swipe?.({ id: bridge.target ?? '', gesture: 'edge', phase }))
const field = () => container.querySelector('textarea')
const inSight = () => !!field() && !field()!.closest('[hidden]')

it('is swiped off the page under it, keeping what was typed when let go early', async () => {
  function Phone() {
    useMobileSwipeBack()
    return <Files />
  }
  await act(async () => root.render(<Phone />))
  field()!.value = 'typed'
  await swipe('begin')
  expect(inSight()).toBe(false)
  await swipe('cancel')
  expect(inSight()).toBe(true)
  expect(field()!.value).toBe('typed')
  await swipe('begin')
  await swipe('commit')
  // Gone with the picture of it: no slide-out of its own afterwards.
  expect(field()).toBeNull()
})

it('stays below the page that uncovers it', async () => {
  const close = vi.fn()
  function Phone() {
    useMobileSwipeBack()
    const [open, setOpen] = useState(true)
    const previewing = usePageBack(open, () => {
      close()
      setOpen(false)
    })
    return (
      <PageVisibleContext value={!open || previewing}>
        <Files />
      </PageVisibleContext>
    )
  }
  await act(async () => root.render(<Phone />))
  const page = bridge.target
  await swipe('begin')
  expect(bridge.target).toBe(page)
  await swipe('commit')
  expect(close).toHaveBeenCalledOnce()
  expect(inSight()).toBe(true)
  await swipe('begin')
  await swipe('commit')
  expect(field()).toBeNull()
  expect(close).toHaveBeenCalledOnce()
})
