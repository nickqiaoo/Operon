import { queryOptions, useQuery } from '@tanstack/react-query'
import type { VoiceConfig } from '@shared/voice'
import { localTransport, requestVia, type ApiTransport } from './api-client'

export const voiceKeys = {
  all: ['voice'] as const,
  settings: () => [...voiceKeys.all, 'settings'] as const,
}

export function voiceSettingsQueryFor(transport: ApiTransport) {
  return queryOptions({
    queryKey: transport.nodeId ? ([...voiceKeys.settings(), transport.nodeId] as const) : voiceKeys.settings(),
    queryFn: () => requestVia<VoiceConfig>(transport, '/voice/settings'),
  })
}

export const voiceSettingsQuery = voiceSettingsQueryFor(localTransport)

/** Whether chats offer the voice button. Stays false while settings load or fail to load. */
export function useVoiceEnabled(active = true) {
  const { data } = useQuery({ ...voiceSettingsQuery, enabled: active })
  return !!data?.enabled
}
