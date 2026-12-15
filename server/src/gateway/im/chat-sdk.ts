import { Chat } from 'chat'
import { MemoryStateAdapter } from '@chat-adapter/state-memory'
import { createSlackAdapter } from '@chat-adapter/slack'
import { createTelegramAdapter } from '@chat-adapter/telegram'
import type { SqliteStorage } from '../../storage/sqlite.js'
import { pairing } from './pairing.js'

// Keep the SDK's transient locks and deduplication local. Telegram's pending
// polling retries must survive process restarts and be isolated per installation.
class ConnectionState extends MemoryStateAdapter {
  constructor(
    private storage: SqliteStorage,
    private id: number,
  ) {
    super()
  }
  override async get<T>(key: string) {
    if (key.startsWith('telegram:polling:')) return this.storage.get<T>('im.offset.' + this.id) ?? null
    return super.get<T>(key)
  }
  override async delete(key: string) {
    if (key.startsWith('telegram:polling:')) return this.storage.delete('im.offset.' + this.id)
    return super.delete(key)
  }
  override async set<T>(key: string, value: T, ttl?: number) {
    if (key.startsWith('telegram:polling:')) return this.storage.set('im.offset.' + this.id, value)
    return super.set(key, value, ttl)
  }
}

export async function connectSDK(
  storage: SqliteStorage,
  id: number,
  userName: string,
  credentials: { botToken: string; appToken?: string; botUserId?: string },
  receive: (raw: unknown, mentioned?: boolean) => Promise<void>,
  action: (value: string, channel: string, thread?: string) => Promise<unknown>,
) {
  const adapter = credentials.appToken
    ? createSlackAdapter({ mode: 'socket', ...credentials })
    : createTelegramAdapter({
        mode: 'polling',
        botToken: credentials.botToken,
        persistThreadHistory: false,
        longPolling: { deleteWebhook: false, dropPendingUpdates: false },
      })
  const sdk = new Chat({
    userName,
    adapters: { [adapter.name]: adapter },
    state: new ConnectionState(storage, id),
    concurrency: 'concurrent',
    logger: 'silent',
  })
  sdk.onDirectMessage(async (_, message) => {
    await receive(message.raw)
  })
  sdk.onNewMention(async (_, message) => {
    await receive(message.raw, true)
  })
  sdk.onSlashCommand(async (event) => {
    await receive(event.raw)
  })
  sdk.onAction(async (event) => {
    const owner = pairing(storage, id)
    const provider = storage.getIMProvider(id)
    if (
      !provider?.enabled ||
      (provider.agentId && (!owner?.confirmed || owner.senderId !== event.user.userId || !owner.channel))
    )
      return
    const raw = event.raw as {
      data?: string
      channel?: { id: string }
      message?: {
        chat?: { id: number }
        message_thread_id?: number
        thread_ts?: string
      }
    }
    const channel = String(raw.message?.chat?.id ?? raw.channel?.id)
    if (
      provider.agentId
        ? channel !== owner?.channel
        : provider.source === 'telegram'
          ? channel !== event.user.userId
          : !channel.startsWith('D')
    )
      return
    const thread = raw.message?.message_thread_id ?? raw.message?.thread_ts
    await action(raw.data ?? event.actionId, channel, thread ? String(thread) : undefined)
  })
  try {
    await sdk.initialize()
  } catch (error) {
    await sdk.shutdown().catch(() => {})
    throw error
  }
  return () => sdk.shutdown()
}
