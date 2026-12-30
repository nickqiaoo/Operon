// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { rightPanelResizing, usePanelAnimation, usePanelTargetWidth } from './use-panel-animation'

let root: ReturnType<typeof createRoot>
let panel: ReturnType<typeof usePanelAnimation>

function Panel({ ownerKey, open }: { ownerKey?: string; open: boolean }) {
  panel = usePanelAnimation({ ownerKey, isVisible: open, size: ownerKey ? 340 : 720 })
  return null
}

afterEach(async () => {
  await act(async () => root.unmount())
  vi.unstubAllGlobals()
})

function mockFrames() {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const frames = new Map<number, FrameRequestCallback>()
  let id = 0
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => {
    frames.set(++id, fn)
    return id
  })
  vi.stubGlobal('cancelAnimationFrame', (key: number) => frames.delete(key))
  root = createRoot(document.createElement('div'))
  return async (now: number) => {
    await act(async () => {
      const callbacks = [...frames.values()]
      frames.clear()
      callbacks.forEach((fn) => fn(now))
    })
  }
}

it('animates the new tab width in both directions but never lags behind a drag or owner switch', async () => {
  const tick = mockFrames()
  let target: ReturnType<typeof usePanelTargetWidth>
  function Width({ size, layout, owner }: { size: number; layout: string; owner: string }) {
    target = usePanelTargetWidth(size, layout, owner)
    return null
  }
  const show = (size: number, layout: string, owner = 'bot') =>
    act(async () => root.render(<Width size={size} layout={layout} owner={owner} />))
  await show(400, 'details')
  await show(720, 'tools')
  expect(target!.get()).toBe(400)
  expect(rightPanelResizing.get()).toBe(true)
  await tick(0)
  await tick(16)
  const halfway = target!.get()
  expect(halfway).toBeGreaterThan(400)
  expect(halfway).toBeLessThan(450)
  await show(400, 'details')
  expect(target!.get()).toBe(halfway)
  await tick(32)
  await tick(48)
  expect(target!.get()).toBeLessThan(halfway)
  await show(425, 'details')
  await tick(64)
  expect(target!.get()).toBe(425)
  expect(rightPanelResizing.get()).toBe(false)
  await show(340, 'overview', 'project')
  expect(target!.get()).toBe(340)
})

it('restores the destination layout immediately and animates only toggles within the same owner', async () => {
  const tick = mockFrames()
  const show = (open: boolean, ownerKey?: string) =>
    act(async () => root.render(<Panel ownerKey={ownerKey} open={open} />))
  const project = 'coordinator/project/one'
  await show(true, project)
  await show(false)
  expect(panel.progress.get()).toBe(0)
  expect(panel.collapsed).toBe(true)
  await show(true, project)
  expect(panel.progress.get()).toBe(1)
  expect(panel.collapsed).toBe(false)

  await show(false, project)
  await tick(0)
  await tick(16)
  expect(panel.progress.get()).toBeGreaterThan(0)
  expect(panel.progress.get()).toBeLessThan(1)
  await show(false)
  expect(panel.progress.get()).toBe(0)
  expect(panel.collapsed).toBe(true)
  await show(true)
  await show(false, project)
  expect(panel.collapsed).toBe(true)
})
