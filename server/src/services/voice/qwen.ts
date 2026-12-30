import { randomUUID } from 'node:crypto'
import WebSocket from 'ws'
import { voiceProviders } from '@shared/voice'
import type { LiveEvent, LiveOptions, VoiceUpdate } from './provider.js'

export async function connectQwen({
  settings,
  key,
  instructions,
  context,
  sdp,
  signal,
  receive,
  disconnected,
}: LiveOptions) {
  const config = {
    type: 'session.update',
    session: {
      model: voiceProviders.qwen.model,
      delegation: { type: 'client' },
      voice: settings.voices.qwen,
      modalities: ['text', 'audio'],
      instructions: [
        instructions,
        context,
        'Respond aloud to the current speaker. Answer greetings and audio checks directly. If speech is unclear, ask a short clarifying question aloud.',
      ].join('\n'),
      turn_detection: { type: 'duplex' },
      transport: { type: 'rtc', sdp },
    },
  }
  const headers = { Authorization: 'Bearer ' + key }
  if (settings.workspace && !/^[a-z0-9-]+$/i.test(settings.workspace)) throw Error('Invalid DashScope workspace ID.')
  const region = settings.qwenRegion ?? (settings.workspace ? 'cn-beijing' : 'ap-southeast-1')
  const host = settings.workspace
    ? settings.workspace + '.' + region + '.maas.aliyuncs.com'
    : region + '.maas.qwencloudapi.com'
  const url = 'wss://' + host + '/api-ws/v1/live?model=qwen-audio-3.1-live'
  signal.throwIfAborted()
  const socket = new WebSocket(url, { headers, handshakeTimeout: 15000 })
  const send = (data: object) => {
    if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ event_id: randomUUID(), ...data }))
  }
  const abort = () => socket.terminate()
  signal.addEventListener('abort', abort, { once: true })
  const ready = await new Promise<string>((resolve, reject) => {
    socket.on('error', () => reject(Error('Voice control connection failed.')))
    socket.once('close', () => {
      signal.removeEventListener('abort', abort)
      reject(Error('Voice connection closed during setup.'))
      disconnected()
    })
    socket.on('message', (raw) => {
      let event: LiveEvent & { reason?: string; session?: { transport?: { sdp?: string } } }
      try {
        event = JSON.parse(raw.toString())
      } catch {
        return
      }
      if (event.type === 'session.created') send(config)
      if (event.type === 'session.updated' && event.session?.transport?.sdp) {
        resolve(event.session.transport.sdp.trim().replace(/\r?\n/g, '\r\n') + '\r\n')
      }
      if (event.type === 'error' || event.type === 'session.error') {
        reject(Error('Voice provider rejected the session.'))
        disconnected('Voice provider reported an error.')
        return
      }
      if (event.type === 'session.closed' && event.reason && event.reason !== 'close_requested') {
        const reasons = ['expired', 'content', 'remote_hangup', 'connection_lost']
        console.info('[voice] Qwen closed session:', reasons.includes(event.reason) ? event.reason : 'unknown')
      }
      receive(event)
    })
  })
  return {
    sdp: ready,
    update(update: VoiceUpdate) {
      // Without an ID Qwen interprets our reply as new user input.
      if (!update.delegationId) return
      send({
        type:
          update.kind === 'progress'
            ? 'session.thinking.append'
            : update.kind === 'question'
              ? 'session.instruction.append'
              : 'session.commentary.append',
        delegation_id: update.delegationId,
        content: update.text,
      })
    },
    close() {
      send({ type: 'session.close' })
    },
  }
}
