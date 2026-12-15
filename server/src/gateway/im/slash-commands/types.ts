import type { SessionManager } from '../../../services/ai/session-manager.js'
import type { SqliteStorage } from '../../../storage/sqlite.js'
import type { IMSource } from '../../../types/im.js'
import type { SessionConfigStore } from '../interactive/session-config.js'
import type { ChannelRef, IMProvider } from '../types.js'

export interface InteractiveCommandContext {
  provider: IMProvider
  ref: ChannelRef
  channelKey: string
  source: IMSource
  externalId: string
  commandName: string
  args: string | undefined
}

export type SlashCommandContext = InteractiveCommandContext

export interface SlashCommandDeps {
  storage: SqliteStorage
  sessionManager: SessionManager
  sessionConfigStore: SessionConfigStore
}

export interface SlashCommand {
  name: string
  description: string
  handler: (ctx: SlashCommandContext, deps: SlashCommandDeps) => Promise<void>
}
