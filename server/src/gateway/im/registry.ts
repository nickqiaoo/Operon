import type { SqliteStorage } from '../../storage/sqlite.js'
import type { IMProviderRecord, IMSource } from '../../types/im.js'
import type { IMProvider } from './types.js'

export interface ProviderFactory {
  readonly source: IMSource
  create(record: IMProviderRecord): IMProvider
}

export interface ConnectionConsumer {
  attach(provider: IMProvider): () => void
  ready(provider: IMProvider): void
}

export class IMProviderRegistry {
  private factories = new Map<IMSource, ProviderFactory>()
  private active = new Map<number, { provider: IMProvider; dispose: () => void }>()
  private starting = new Map<number, Promise<IMProvider | null>>()
  private consumer?: ConnectionConsumer

  constructor(private storage: SqliteStorage) {}

  register(factory: ProviderFactory) {
    this.factories.set(factory.source, factory)
  }
  setConsumer(consumer: ConnectionConsumer) {
    this.consumer = consumer
  }
  getProvider(id: number) {
    return this.active.get(id)?.provider
  }

  async startAll(): Promise<void> {
    for (const record of this.storage.listIMProviders({ enabled: true })) {
      await this.startOne(record).catch(() => console.warn('[IM] Connection unavailable', record.id))
    }
  }

  async stopAll() {
    await Promise.allSettled(
      [...new Set([...this.active.keys(), ...this.starting.keys()])].map((id) => this.stopOne(id)),
    )
  }

  async startOne(record: IMProviderRecord) {
    const pending = this.starting.get(record.id)
    if (pending) return pending
    const attempt = this.connect(record)
    this.starting.set(record.id, attempt)
    try {
      return await attempt
    } finally {
      this.starting.delete(record.id)
    }
  }

  private async connect(record: IMProviderRecord) {
    const existing = this.getProvider(record.id)
    if (existing) return existing
    if (!record.enabled) return null
    const bot = this.storage.getAgent(record.agentId)
    if (!bot || bot.hidden) return null
    const provider = this.factories.get(record.source)?.create(record)
    if (!provider || !this.consumer) throw new Error('Unsupported platform')
    const dispose = this.consumer.attach(provider)
    try {
      await provider.start(this.storage)
      this.storage.updateIMProvider(record.id, { selfUserId: provider.selfUserId, selfBotId: provider.selfBotId })
      this.active.set(record.id, { provider, dispose })
      this.consumer.ready(provider)
      return provider
    } catch (error) {
      this.active.delete(record.id)
      dispose()
      await provider.stop().catch(() => {})
      throw error
    }
  }

  async stopOne(id: number) {
    await this.starting.get(id)?.catch(() => {})
    const old = this.active.get(id)
    if (!old) return
    this.active.delete(id)
    old.dispose()
    await old.provider.stop()
  }
}
