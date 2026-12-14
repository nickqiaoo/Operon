import { Behavior, GoogleGenAI, Modality, Type } from '@google/genai'
import { delegateTool, voiceProviders } from '@shared/voice'

// The renderer gets a one-use session credential. Keep model, tools and chat context on the token.
export async function geminiToken(key: string, voiceName: string, instructions: string, context: string, signal: AbortSignal) {
  const client = new GoogleGenAI({
    apiKey: key, vertexai: false,
    httpOptions: { apiVersion: 'v1beta', baseUrl: 'https://generativelanguage.googleapis.com' },
  })
  try {
    const token = await client.authTokens.create({ config: {
      uses: 1, abortSignal: signal,
      newSessionExpireTime: new Date(Date.now() + 60_000).toISOString(),
      liveConnectConstraints: {
        model: voiceProviders.gemini.model,
        config: {
          responseModalities: [Modality.AUDIO],
          speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName } } },
          inputAudioTranscription: {}, outputAudioTranscription: {},
          contextWindowCompression: { slidingWindow: {} },
          systemInstruction: [instructions,
            'For tasks call delegate_to_agent once per request. Continue talking while it works.',
            'Keyboard messages and agent updates are context only. Never delegate them again.', context,
          ].join('\n'),
          tools: [{ functionDeclarations: [{
            name: delegateTool, behavior: Behavior.NON_BLOCKING,
            description: 'Send a new user request or correction to the existing chat agent.',
            parameters: { type: Type.OBJECT, required: ['summary'], properties: {
              summary: { type: Type.STRING, description: 'Briefly summarize the user request in their language.' },
            } },
          }] }],
        },
      },
    } })
    if (token.name?.startsWith('auth_tokens/')) return token.name
  } catch {
    // Never forward SDK errors containing request headers, URL or chat history.
  }
  throw Error('Could not start Gemini Live. Check your Gemini API key and model access.')
}
