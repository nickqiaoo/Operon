import type { MachinePeer } from '@shared/delegations'
import { DeviceRequestError, type MachineAskEvent } from '@shared/e2ee/device-request'
import { apiAuthHeaders, getBaseUrl, windowKeyHeaders } from './api-client'

/**
 * Have this computer ask another one of the account to pair (Remote settings).
 * `onCode` gets the number to type over there. One request for as long as it
 * takes, so that closing the window takes the question down.
 */
export async function askMachine(input: {
  nodeId: string
  signal: AbortSignal
  onCode: (code: string) => void
}): Promise<MachinePeer> {
  const response = await fetch(`${await getBaseUrl()}/delegations/local/pair/ask`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...apiAuthHeaders(), ...(await windowKeyHeaders()) },
    body: JSON.stringify({ nodeId: input.nodeId }),
    signal: input.signal,
  })
  if (!response.ok || !response.body) throw new DeviceRequestError('failed')
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
  let buffer = ''
  for (;;) {
    const { done, value } = await reader.read()
    if (done) throw new DeviceRequestError('failed')
    buffer += value
    const lines = buffer.split('\n')
    buffer = lines.pop() ?? ''
    for (const line of lines) {
      if (!line.startsWith('data: ')) continue
      const event = JSON.parse(line.slice(6)) as MachineAskEvent
      if ('peer' in event) return event.peer
      if ('failed' in event) throw new DeviceRequestError(event.failed)
      input.onCode(event.code)
    }
  }
}
