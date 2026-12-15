export interface TriggerConfig {
  name: string
  instructions: string
  mode: 'notify' | 'run'
  workspaceId?: number
  providerId?: string
  model?: string
}
export interface TriggerView extends TriggerConfig {
  id: string
  revision: number
  enabled: boolean
  pendingCount: number
  url: string
  registration: 'local' | 'pending' | 'active'
}
export interface TriggerRun {
  id: string
  state: string
  createdAt: number
  childChatId?: number
  reason?: string
}
export type TriggerChange =
  | { action: 'create'; config: TriggerConfig }
  | { action: 'update'; id: string; revision: number; config?: TriggerConfig; enabled?: boolean }
  | { action: 'rotate' | 'delete' | 'clear'; id: string; revision: number }
  | { action: 'test' | 'run'; id: string; revision: number; input: Record<string, unknown> }
export interface TriggerResponse {
  items: TriggerView[]
  secret?: string
  preview?: string
  runId?: string
  clearedCount?: number
}
