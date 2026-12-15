export type IMSource = 'slack' | 'telegram' | 'discord' | string

export interface IMProviderRecord {
  id: number
  source: IMSource
  instanceId: string
  agentId: number | null
  selfUserId: string
  selfBotId: string | null
  displayName: string
  access: { shareMain: boolean; workspaces: boolean; diff: boolean; rooms: string[] }
  connected: boolean
  pairing?: { revision: string; senderId: string | null; displayName: string | null; confirmed: number }
  enabled: boolean
  createdAt: number
  updatedAt: number
}

export interface IMProviderCreateInput {
  source: IMSource
  instanceId: string
  agentId?: number | null
  selfUserId: string
  selfBotId?: string | null
  displayName: string
  credentialsJson: string
  configJson?: string | null
  enabled?: boolean
}

export interface IMProviderUpdateInput {
  instanceId?: string
  agentId?: number | null
  selfUserId?: string
  selfBotId?: string | null
  displayName?: string
  credentialsJson?: string
  configJson?: string | null
  enabled?: boolean
}

export interface IMCredentialField {
  key: string
  label: string
  secret: boolean
  required: boolean
  placeholder?: string
  helpText?: string
}

export interface IMSourceMeta {
  source: IMSource
  label: string
  icon: string
  credentialFields: IMCredentialField[]
}
