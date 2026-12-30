import { GoogleGenAI } from '@google/genai'
import { delegateTool, voiceProviders } from '@shared/voice'

export async function geminiToken(
  key: string,
  voice: string,
  instructions: string,
  context: string,
  signal: AbortSignal,
) {
  const client = new GoogleGenAI({
    apiKey: key,
    vertexai: false,
    httpOptions: { apiVersion: 'v1beta', baseUrl: 'https://generativelanguage.googleapis.com' },
  })
  try {
    const { id } = await client.interactions.create(
      {
        model: voiceProviders.gemini.model,
        store: false,
        api_version: 'v1beta',
        generation_config: { thinking_level: 'low', speech_config: [{ voice }] },
        system_instruction: [
          instructions,
          'For tasks call delegate_to_agent once per request. Continue talking while it works.',
          'Chat context and agent updates are informational. Never delegate them again.',
          context,
        ].join('\n'),
        tools: [
          {
            type: 'function',
            name: delegateTool,
            description: 'Send a new user request or correction to the existing chat agent.',
            parameters: {
              type: 'object',
              required: ['summary'],
              properties: {
                summary: { type: 'string', description: 'Briefly summarize the user request in their language.' },
              },
            },
          },
        ],
      },
      { signal, retries: { strategy: 'none' } },
    )
    if (!id) throw Error('Missing interaction ID.')
    // Only the handshake needs this credential. It cannot attach to other interactions.
    const { auth_token } = await client.interactions.authTokens.create(
      id,
      {
        api_version: 'v1beta',
        expire_time: new Date(Date.now() + 60_000).toISOString(),
      },
      { signal, retries: { strategy: 'none' } },
    )
    if (auth_token?.startsWith('auth_tokens/')) return { interactionId: id, token: auth_token }
  } catch {
    // Never forward SDK errors containing request headers, URL or chat history.
  }
  throw Error('Could not start Gemini Live. Check your connection, API key and model access.')
}
