// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { transitionPage } from './page-transition'

const shell = vi.hoisted(() => ({ capturePage: vi.fn(), revealPage: vi.fn() }))
vi.mock('@/lib/native', () => ({ NativeShell: shell }))

afterEach(() => {
  vi.resetAllMocks()
  vi.unstubAllGlobals()
})

it.each(['push', 'pop'] as const)('waits for the new page to paint before the native %s', async (direction) => {
  const frames: FrameRequestCallback[] = []
  vi.stubGlobal('requestAnimationFrame', (frame: FrameRequestCallback) => frames.push(frame))
  shell.capturePage.mockResolvedValue({ captured: true })
  shell.revealPage.mockResolvedValue(undefined)
  const change = vi.fn()
  await transitionPage(direction, change, true)
  expect(shell.capturePage.mock.invocationCallOrder[0]).toBeLessThan(change.mock.invocationCallOrder[0])
  expect(change).toHaveBeenCalledOnce()
  frames.shift()!(0)
  expect(shell.revealPage).not.toHaveBeenCalled()
  frames.shift()!(16)
  expect(shell.revealPage).toHaveBeenCalledWith({ direction })
})

it('navigates without a second animation during swipe back or reduced motion', async () => {
  const change = vi.fn()
  shell.capturePage.mockResolvedValue({ captured: false })
  await transitionPage('pop', change, true)
  vi.stubGlobal('matchMedia', () => ({ matches: true }))
  await transitionPage('push', change, true)
  expect(change).toHaveBeenCalledTimes(2)
  expect(shell.capturePage).toHaveBeenCalledOnce()
  expect(shell.revealPage).not.toHaveBeenCalled()
})
