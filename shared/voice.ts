export const voiceProviders = {
  openai: {
    name: 'GPT-Live 1.1',
    model: 'gpt-live-1.1',
    transport: 'webrtc',
    protocol: 'openai',
    // The Live API voice enum: the default and the shared voices first, then the Live voices table.
    voices: [
      'marin',
      'cedar',
      'alloy',
      'ash',
      'ballad',
      'coral',
      'echo',
      'sage',
      'shimmer',
      'verse',
      'pearl',
      'quartz',
      'ripple',
      'halo',
      'vesper',
      'willow',
      'stone',
      'gleam',
      'meridian',
      'bossa',
      'tempo',
      'beacon',
      'delta',
      'cinder',
      'calandria',
      'compas',
      'hornero',
      'luciernaga',
      'destello',
      'nuri',
      'juni',
      'flitz',
      'brise',
      'sillage',
      'nira',
      'harema',
      'shida',
      'noeul',
    ],
  },
  gemini: {
    name: 'Gemini Live 1',
    model: 'gemini-live-1',
    transport: 'webrtc',
    protocol: 'gemini',
    // Keep saved voice selections, including the Mandarin and Cantonese presets.
    voices: [
      'Kore',
      'zh-cn-concierge-1',
      'zh-cn-techagent-1',
      'yue-hk-advisor-1',
      'yue-hk-concierge-1',
      'Zephyr',
      'Puck',
      'Charon',
      'Fenrir',
      'Leda',
      'Orus',
      'Aoede',
      'Callirrhoe',
      'Autonoe',
      'Enceladus',
      'Iapetus',
      'Umbriel',
      'Algieba',
      'Despina',
      'Erinome',
      'Algenib',
      'Rasalgethi',
      'Laomedeia',
      'Achernar',
      'Alnilam',
      'Schedar',
      'Gacrux',
      'Pulcherrima',
      'Achird',
      'Zubenelgenubi',
      'Vindemiatrix',
      'Sadachbia',
      'Sadaltager',
      'Sulafat',
    ],
  },
  qwen: {
    name: 'Qwen Live',
    model: 'qwen-audio-4.0-realtime-preview',
    transport: 'webrtc',
    protocol: 'qwen',
    voices: ['zhixia', 'yunshu', 'xiaoman', 'wanfeng', 'qingyou', 'poxiao', 'maiya', 'wulong', 'xuesong'],
  },
} as const
export type VoiceProvider = keyof typeof voiceProviders

/** Display names for voices whose IDs are not names. */
export const voiceNames: Partial<Record<string, string>> = {
  'zh-cn-concierge-1': 'Mandarin Concierge',
  'zh-cn-techagent-1': 'Mandarin Tech Advisor',
  'yue-hk-advisor-1': 'Cantonese Advisor',
  'yue-hk-concierge-1': 'Cantonese Concierge',
}

/**
 * Hints for picking a voice. GPT-Live: language, regional influence and presentation from its voice
 * options table. Gemini: the label from the prebuilt voices table and the gender from voices.list.
 */
export const voiceNotes: Partial<Record<string, string>> = {
  pearl: 'English · Australian · Feminine',
  quartz: 'English · Australian · Feminine',
  ripple: 'English · Australian · Masculine',
  halo: 'English · British · Feminine',
  vesper: 'English · British · Masculine',
  willow: 'English · Irish · Feminine',
  stone: 'English · Irish · Masculine',
  gleam: 'English · North American · Feminine',
  meridian: 'English · North American · Masculine',
  bossa: 'Portuguese · Brazilian · Feminine',
  tempo: 'Portuguese · Brazilian · Masculine',
  beacon: 'English · Filipino · Masculine',
  delta: 'English · Southern U.S. · Feminine',
  cinder: 'English · Southern U.S. · Masculine',
  calandria: 'Spanish · Argentine · Feminine',
  compas: 'Spanish · Argentine · Masculine',
  hornero: 'Spanish · Argentine · Masculine',
  luciernaga: 'Spanish · Mexican · Feminine',
  destello: 'Spanish · Mexican · Masculine',
  nuri: 'German · Feminine',
  juni: 'German · Feminine',
  flitz: 'German · Masculine',
  brise: 'French · Feminine',
  sillage: 'French · Masculine',
  nira: 'Hindi · Feminine',
  harema: 'Japanese · Feminine',
  shida: 'Japanese · Masculine',
  noeul: 'Korean · Feminine',
  Zephyr: 'Bright · Female',
  Puck: 'Upbeat · Male',
  Charon: 'Informative · Male',
  Kore: 'Firm · Female',
  Fenrir: 'Excitable · Male',
  Leda: 'Youthful · Female',
  Orus: 'Firm · Male',
  Aoede: 'Breezy · Female',
  Callirrhoe: 'Easy-going · Female',
  Autonoe: 'Bright · Female',
  Enceladus: 'Breathy · Male',
  Iapetus: 'Clear · Male',
  Umbriel: 'Easy-going · Male',
  Algieba: 'Smooth · Male',
  Despina: 'Smooth · Female',
  Erinome: 'Clear · Female',
  Algenib: 'Gravelly · Male',
  Rasalgethi: 'Informative · Male',
  Laomedeia: 'Upbeat · Female',
  Achernar: 'Soft · Female',
  Alnilam: 'Firm · Male',
  Schedar: 'Even · Male',
  Gacrux: 'Mature · Female',
  Pulcherrima: 'Forward · Neutral',
  Achird: 'Friendly · Male',
  Zubenelgenubi: 'Casual · Male',
  Vindemiatrix: 'Gentle · Female',
  Sadachbia: 'Lively · Male',
  Sadaltager: 'Knowledgeable · Male',
  Sulafat: 'Warm · Female',
  'zh-cn-concierge-1': 'Chinese · Mandarin · Male',
  'zh-cn-techagent-1': 'Chinese · Mandarin · Female',
  'yue-hk-advisor-1': 'Chinese · Cantonese · Female',
  'yue-hk-concierge-1': 'Chinese · Cantonese · Male',
}
export interface VoiceSettings {
  /** Shows the voice button in chat. Off by default, even with a key configured. */
  enabled: boolean
  provider: VoiceProvider
  voices: Record<VoiceProvider, string>
  workspace: string
  qwenRegion?: 'ap-southeast-1' | 'cn-beijing'
}
export interface VoiceConfig extends VoiceSettings {
  configured: Record<VoiceProvider, boolean>
}
export interface VoiceTranscript {
  id: string
  role: 'user' | 'assistant'
  source: 'voice' | 'text'
  text: string
  startMs: number
  endMs: number
  /** Keep speech before the keyboard turn that followed it. */
  beforeMessageId?: string
}
export interface VoiceCallRecord {
  callId: string
  provider: VoiceProvider
  model: string
  startedAt: number
  endedAt: number
  endReason: 'user' | 'switched-chat' | 'disconnected' | 'error'
  usage?: Record<string, unknown>
  leftover: VoiceTranscript[]
  carriedInto?: string
  /** Never replay inputs that may have reached the agent or were rejected. */
  review?: { messageId: string; delegationId: string; text: string; uncertain: boolean }[]
}
export const delegateTool = 'delegate_to_agent'

export interface VoiceUpdate {
  kind: 'progress' | 'receipt' | 'result' | 'question' | 'error'
  text: string
  delegationId?: string
  ongoing?: boolean
  completedIds?: string[]
}

// Only control data crosses the app server. Media flows directly over WebRTC.
export type VoiceClientEvent =
  | {
      type: 'transcript'
      eventId?: string
      role: VoiceTranscript['role']
      text: string
      startMs: number
      endMs: number
    }
  | { type: 'delegate'; id: string; summary: string }
  | { type: 'cancel'; id: string }
  | { type: 'usage'; totalTokenCount: number }
  | { type: 'drained' }

// The execution agent is selected independently of the live audio provider.
export interface VoiceDraft {
  providerId: string
  modelId?: string
  workspaceId?: number
  modeId?: string
  thinkingLevel?: string
  serviceTier?: string
}

export type VoiceTranscriptEvent =
  | { type: 'caption'; callId: string; entry: VoiceTranscript; role: VoiceTranscript['role']; text: string }
  | { type: 'voice.boundary'; callId: string; messageId: string }
  | { type: 'voice.discard'; callId: string }

export type VoiceEvent =
  | VoiceTranscriptEvent
  | { type: 'chat.required' }
  | { type: 'chat.bound'; chatId: number }
  | { type: 'token'; token: string; interactionId: string }
  | { type: 'update'; update: VoiceUpdate }
  | { type: 'drain' }
  | { type: 'answer'; sdp: string }
  | {
      type: 'delivery'
      status: 'started' | 'injected' | 'followup' | 'unknown' | 'accepted' | 'cancelled' | 'failed'
      draft?: string
    }
  | { type: 'error'; message: string }
  | { type: 'saved' }
