import { randomUUID } from 'node:crypto'
import OpenAI from 'openai'
import { SidebandWS } from 'openai/resources/live/sideband/ws'
import { voiceProviders } from '@shared/voice'
import type { LiveOptions, VoiceUpdate } from './provider.js'

export async function connectOpenAI({
  settings,
  key,
  instructions,
  context,
  sdp,
  signal,
  receive,
  disconnected,
}: LiveOptions) {
  // Keep the voice credential on the official endpoint even when the host uses a chat proxy.
  const client = new OpenAI({
    apiKey: key,
    baseURL: 'https://api.openai.com/v1',
    organization: null,
    project: null,
    maxRetries: 0,
    logLevel: 'off',
  })
  const { session, transport } = await client.live
    .create(
      {
        transport: { type: 'webrtc', sdp },
        session: {
          model: voiceProviders.openai.model,
          delegation: { type: 'client' },
          instructions,
          audio: { output: { voice: settings.voices.openai } },
          input: context
            ? [{ type: 'message', role: 'developer', content: [{ type: 'input_text', text: context }] }]
            : undefined,
        },
      },
      { signal },
    )
    .catch((error: unknown) => {
      // SDK errors can include the provider's response body. Only send the status to the renderer.
      const status = error instanceof OpenAI.APIError && error.status ? ' (HTTP ' + error.status + ')' : ''
      throw Error('OpenAI Live could not start the call' + status + '.')
    })
  signal.throwIfAborted()
  if (!session?.id || !transport?.sdp) throw Error('Missing Live session or SDP answer.')
  const sideband = new SidebandWS(client, { session_id: session.id }, { handshakeTimeout: 15000 })
  const abort = () => sideband.socket.terminate()
  signal.addEventListener('abort', abort, { once: true })

  sideband.on('session.input_transcript.delta', receive)
  sideband.on('session.output_transcript.delta', receive)
  sideband.on('session.delegation.created', receive)
  sideband.on('session.usage.updated', (event) => receive({ ...event, usage: { ...event.usage } }))
  sideband.on('session.closed', (event) => receive({ ...event, usage: { ...event.usage } }))

  // Attach before returning the answer so the agent sees even the first delegated request.
  await new Promise<void>((resolve, reject) => {
    sideband.on('error', () => {
      reject(Error('OpenAI Live control connection failed.'))
      disconnected('OpenAI Live control connection failed.')
    })
    sideband.on('close', () => {
      signal.removeEventListener('abort', abort)
      reject(Error('Voice connection closed during setup.'))
      disconnected()
    })
    sideband.socket.once('open', () => resolve())
  })

  return {
    sdp: transport.sdp,
    update(update: VoiceUpdate) {
      if (sideband.socket.readyState !== 1) return
      sideband.send({
        event_id: randomUUID(),
        type: update.kind === 'progress' ? 'session.thinking.append' : 'session.commentary.append',
        delegation_id: update.delegationId ?? null,
        content: update.text,
      })
    },
    close() {
      // Continue reading trailing transcript deltas and usage until session.closed or the drain deadline.
      if (sideband.socket.readyState === 1) sideband.send({ type: 'session.close', event_id: randomUUID() })
    },
  }
}
