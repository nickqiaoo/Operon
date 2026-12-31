// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { IntlProvider } from 'react-intl'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { SecurePairingCard } from './SecurePairingCard'

const mocks = vi.hoisted(() => ({
  jsQR: vi.fn<() => { data: string } | null>(),
  pairRemoteNode: vi.fn(async () => {}),
}))
vi.mock('jsqr', () => ({ default: mocks.jsQR }))
vi.mock('@/lib/e2ee/pairing', () => ({
  pairRemoteNode: mocks.pairRemoteNode,
  parsePairingQr: (raw: string) => ({ nodeId: raw, desktopName: 'Studio' }),
}))

const stopTrack = vi.fn()
const onPaired = vi.fn()

let root: Root
let host: HTMLDivElement

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  host = document.createElement('div')
  root = createRoot(host)
  vi.useFakeTimers()
  mocks.jsQR.mockReturnValue(null)
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia: async () => ({ getTracks: () => [{ stop: stopTrack }] }) },
  })
  vi.spyOn(HTMLVideoElement.prototype, 'videoWidth', 'get').mockReturnValue(640)
  vi.spyOn(HTMLVideoElement.prototype, 'videoHeight', 'get').mockReturnValue(480)
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue()
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockReturnValue()
  const context: Partial<CanvasRenderingContext2D> = {
    drawImage: vi.fn(),
    getImageData: () => ({ data: new Uint8ClampedArray(4), width: 640, height: 480 }) as ImageData,
  }
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context as CanvasRenderingContext2D & null)
})

afterEach(() => {
  act(() => root.unmount())
  vi.unstubAllGlobals()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))

async function scan() {
  act(() =>
    root.render(
      <IntlProvider locale="en">
        <SecurePairingCard nodeLabel="Studio" onPaired={onPaired} onBack={() => {}} />
      </IntlProvider>,
    ),
  )
  const start = [...host.querySelectorAll('button')].find((button) => button.textContent?.includes('Scan pairing'))
  act(() => start!.click())
  // The camera opens a frame after the video is on the page.
  await pass(20)
}

it('looks for a code about ten times a second, not on every frame', async () => {
  await scan()
  expect(mocks.jsQR).toHaveBeenCalledTimes(1)
  await pass(1000)
  expect(mocks.jsQR.mock.calls.length).toBeGreaterThanOrEqual(10)
  expect(mocks.jsQR.mock.calls.length).toBeLessThanOrEqual(11)
})

it('stops looking once the camera is closed', async () => {
  await scan()
  act(() => host.querySelector<HTMLButtonElement>('video ~ button')!.click())
  const looked = mocks.jsQR.mock.calls.length
  await pass(1000)
  expect(mocks.jsQR).toHaveBeenCalledTimes(looked)
  expect(stopTrack).toHaveBeenCalled()
})

it('pairs with the code it finds, once', async () => {
  await scan()
  mocks.jsQR.mockReturnValue({ data: 'node-1' })
  await pass(1000)
  expect(mocks.pairRemoteNode).toHaveBeenCalledTimes(1)
  expect(onPaired).toHaveBeenCalledWith({ nodeId: 'node-1', label: 'Studio' })
})
