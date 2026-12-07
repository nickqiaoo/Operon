import { hashKey } from '@tanstack/react-query'
import type { AppBridge } from '@modelcontextprotocol/ext-apps/app-bridge'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'

/** At most one partial-input notification per this interval; the latest one always goes out. */
export const PARTIAL_INPUT_INTERVAL_MS = 150

type Bridge = Pick<AppBridge, 'sendToolInput' | 'sendToolInputPartial' | 'sendToolResult'>
export interface NotifyClock {
  now: () => number
  setTimeout: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>
  clearTimeout: (timer: ReturnType<typeof setTimeout>) => void
}
const realClock: NotifyClock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (timer) => clearTimeout(timer),
}

/**
 * Tool notifications for one app connection, in protocol order: partial inputs while the
 * arguments are written (throttled), then the complete input, then the result. A new
 * connection receives a snapshot; later updates send only what changed.
 */
export function toolNotifications(bridge: Bridge, clock: NotifyClock = realClock) {
  let callId: string | undefined
  let inputKey: string | undefined
  let resultKey: string | undefined
  let lastPartialAt = Number.NEGATIVE_INFINITY
  let timer: ReturnType<typeof setTimeout> | undefined
  let pending: Record<string, unknown> = {}
  let queue = Promise.resolve()
  const enqueue = (send: () => Promise<void>) => {
    queue = queue.then(send)
    return queue
  }
  const cancel = () => {
    if (timer !== undefined) clock.clearTimeout(timer)
    timer = undefined
  }
  const sendPartial = () => {
    timer = undefined
    lastPartialAt = clock.now()
    const args = pending
    void enqueue(() => bridge.sendToolInputPartial({ arguments: args }))
  }
  return {
    update(id: string, input: Record<string, unknown>, result: CallToolResult | undefined, partial: boolean) {
      if (id !== callId) {
        cancel()
        callId = id
        inputKey = undefined
        resultKey = undefined
        lastPartialAt = Number.NEGATIVE_INFINITY
      }
      if (partial && result === undefined) {
        pending = input
        if (timer !== undefined) return queue
        const wait = lastPartialAt + PARTIAL_INPUT_INTERVAL_MS - clock.now()
        if (wait <= 0) sendPartial()
        else timer = clock.setTimeout(sendPartial, wait)
        return queue
      }
      cancel()
      const nextInput = hashKey([id, input])
      if (inputKey !== nextInput) {
        inputKey = nextInput
        void enqueue(() => bridge.sendToolInput({ arguments: input }))
      }
      if (result !== undefined) {
        const nextResult = hashKey([id, result])
        if (resultKey !== nextResult) {
          resultKey = nextResult
          void enqueue(() => bridge.sendToolResult(result))
        }
      }
      return queue
    },
    dispose: cancel,
  }
}
