import { queryOptions, useQuery } from '@tanstack/react-query'
import type { VoiceConfig } from '@shared/voice'
import { request } from './api-client'

export const voiceKeys = {
  all: ['voice'] as const,
  settings: () => [...voiceKeys.all, 'settings'] as const,
}

export const voiceSettingsQuery = queryOptions({
  queryKey: voiceKeys.settings(),
  queryFn: () => request<VoiceConfig>('/voice/settings'),
})

/** Whether chats offer the voice button. Stays false while settings load or fail to load. */
export function useVoiceEnabled(active = true) {
  const { data } = useQuery({ ...voiceSettingsQuery, enabled: active })
  return !!data?.enabled
}
