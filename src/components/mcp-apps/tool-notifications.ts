import { hashKey } from '@tanstack/react-query'
import type { AppBridge } from '@modelcontextprotocol/ext-apps/app-bridge'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'

/** A new connection receives a snapshot. Subsequent updates send only changed fields, in order. */
export function toolNotifications(bridge: Pick<AppBridge, 'sendToolInput' | 'sendToolResult'>) {
  let inputKey: string | undefined
  let resultKey: string | undefined
  let queue = Promise.resolve()
  return (id: string, input: Record<string, unknown>, result: CallToolResult) => {
    const nextInput = hashKey([id, input])
    const nextResult = hashKey([id, result])
    if (inputKey !== nextInput) {
      inputKey = nextInput
      queue = queue.then(() => bridge.sendToolInput({ arguments: input }))
    }
    if (resultKey !== nextResult) {
      resultKey = nextResult
      queue = queue.then(() => bridge.sendToolResult(result))
    }
    return queue
  }
}
