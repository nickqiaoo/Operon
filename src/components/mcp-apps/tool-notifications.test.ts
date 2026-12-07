import { describe, expect, it, vi } from 'vitest'
import { PARTIAL_INPUT_INTERVAL_MS, toolNotifications, type NotifyClock } from './tool-notifications'

function createFakeClock() {
  let t = 1000
  let nextId = 1
  const timers = new Map<number, { due: number; fn: () => void }>()
  const clock: NotifyClock = {
    now: () => t,
    setTimeout: (fn, ms) => {
      const id = nextId++
      timers.set(id, { due: t + ms, fn })
      return id as unknown as ReturnType<typeof setTimeout>
    },
    clearTimeout: (timer) => {
      timers.delete(timer as unknown as number)
    },
  }
  const advance = (ms: number) => {
    t += ms
    for (const [id, entry] of [...timers.entries()]) {
      if (entry.due <= t && timers.has(id)) {
        timers.delete(id)
        entry.fn()
      }
    }
  }
  return { clock, advance }
}

function createBridge(order?: string[]) {
  return {
    sendToolInputPartial: vi.fn(async (_params: { arguments?: Record<string, unknown> }) => {
      order?.push('partial')
    }),
    sendToolInput: vi.fn(async (_params: { arguments?: Record<string, unknown> }) => {
      order?.push('input')
    }),
    sendToolResult: vi.fn(async () => {
      order?.push('result')
    }),
  }
}

describe('toolNotifications', () => {
  it('sends the first partial immediately and throttles subsequent ones to the latest args', async () => {
    const { clock, advance } = createFakeClock()
    const bridge = createBridge()
    const notify = toolNotifications(bridge, clock)

    await notify.update('c1', { step: 1 }, undefined, true)
    expect(bridge.sendToolInputPartial).toHaveBeenCalledTimes(1)
    expect(bridge.sendToolInputPartial).toHaveBeenLastCalledWith({ arguments: { step: 1 } })

    advance(40)
    await notify.update('c1', { step: 2 }, undefined, true)
    advance(40)
    await notify.update('c1', { step: 3 }, undefined, true)
    expect(bridge.sendToolInputPartial).toHaveBeenCalledTimes(1)

    advance(PARTIAL_INPUT_INTERVAL_MS)
    await Promise.resolve()
    expect(bridge.sendToolInputPartial).toHaveBeenCalledTimes(2)
    expect(bridge.sendToolInputPartial).toHaveBeenLastCalledWith({ arguments: { step: 3 } })
  })

  it('cancels pending partial on complete input and preserves partial -> input -> result order', async () => {
    const order: string[] = []
    const { clock, advance } = createFakeClock()
    const bridge = createBridge(order)
    const notify = toolNotifications(bridge, clock)

    await notify.update('c1', { step: 1 }, undefined, true)
    advance(50)
    await notify.update('c1', { step: 2 }, undefined, true)
    await notify.update('c1', { step: 3 }, undefined, false)
    await notify.update('c1', { step: 3 }, { content: [{ type: 'text', text: 'ok' }] }, false)
    advance(PARTIAL_INPUT_INTERVAL_MS)
    await Promise.resolve()

    expect(order).toEqual(['partial', 'input', 'result'])
    expect(bridge.sendToolInputPartial).toHaveBeenCalledTimes(1)
    expect(bridge.sendToolInput).toHaveBeenCalledTimes(1)
    expect(bridge.sendToolResult).toHaveBeenCalledTimes(1)
  })

  it('deduplicates repeated complete input and result for the same call id', async () => {
    const { clock } = createFakeClock()
    const bridge = createBridge()
    const notify = toolNotifications(bridge, clock)

    await notify.update('c1', { a: 1, b: 2 }, { content: [] }, false)
    await notify.update('c1', { b: 2, a: 1 }, { content: [] }, false)
    expect(bridge.sendToolInput).toHaveBeenCalledTimes(1)
    expect(bridge.sendToolResult).toHaveBeenCalledTimes(1)
  })

  it('resends input and result for a new toolCallId and cancels any pending partial from the old call', async () => {
    const { clock, advance } = createFakeClock()
    const bridge = createBridge()
    const notify = toolNotifications(bridge, clock)

    await notify.update('c1', { step: 1 }, undefined, true)
    advance(30)
    await notify.update('c1', { step: 2 }, undefined, true)

    await notify.update('c2', { step: 2 }, { content: [] }, false)
    advance(PARTIAL_INPUT_INTERVAL_MS)
    await Promise.resolve()

    expect(bridge.sendToolInputPartial).toHaveBeenCalledTimes(1)
    expect(bridge.sendToolInput).toHaveBeenCalledTimes(1)
    expect(bridge.sendToolResult).toHaveBeenCalledTimes(1)
  })

  it('cancels pending partial notifications on dispose', async () => {
    const { clock, advance } = createFakeClock()
    const bridge = createBridge()
    const notify = toolNotifications(bridge, clock)

    await notify.update('c1', { step: 1 }, undefined, true)
    advance(20)
    await notify.update('c1', { step: 2 }, undefined, true)
    notify.dispose()
    advance(PARTIAL_INPUT_INTERVAL_MS)
    await Promise.resolve()

    expect(bridge.sendToolInputPartial).toHaveBeenCalledTimes(1)
  })
})
