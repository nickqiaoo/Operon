import { useEffect } from 'react'
import type { AppCallFrame } from '@shared/mcp-apps'
import { subscribeEvents } from '@/lib/event-stream'
import { queryClient } from '@/lib/query-client'
import { invalidateAfterPluginChange } from '@/lib/plugin-queries'
import { handleAppCall } from './app-calls'

/**
 * One app-level subscription to calls the server sends to open app panels (agents editing the
 * workflow canvas). Each call is handled once; a reconnect's snapshot repeats ones still pending.
 */
export function AppCallsSync() {
  useEffect(() => {
    const seen = new Set<string>()
    const subscription = subscribeEvents<AppCallFrame>('app-calls', {
      onEvent: (frame) => {
        if (frame.type === 'catalog') {
          void invalidateAfterPluginChange(queryClient, frame.appId)
          return
        }
        const calls = frame.type === 'sync' ? frame.calls : [frame.call]
        for (const call of calls) {
          if (seen.has(call.id)) continue
          seen.add(call.id)
          void handleAppCall(call)
        }
      },
    })
    return () => subscription.close()
  }, [])
  return null
}
