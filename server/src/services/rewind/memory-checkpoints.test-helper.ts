import type { CheckpointRecord, CheckpointStorageAdapter, TurnFileChangeRecord } from '../../storage/interface.js'

/** Checkpoint storage without a database, for tests. */
export class InMemoryCheckpointStorage implements CheckpointStorageAdapter {
  private data = new Map<number, Map<string, CheckpointRecord>>()
  private changes = new Map<string, TurnFileChangeRecord[]>()

  addTurnFileChanges(chatId: number, messageUid: string, changes: readonly TurnFileChangeRecord[]): void {
    this.changes.set(`${chatId}:${messageUid}`, [...this.listTurnFileChanges(chatId, messageUid), ...changes])
  }

  listTurnFileChanges(chatId: number, messageUid: string): TurnFileChangeRecord[] {
    return this.changes.get(`${chatId}:${messageUid}`) ?? []
  }

  saveCheckpoint(chatId: number, messageUid: string, entry: CheckpointRecord): void {
    let chat = this.data.get(chatId)
    if (!chat) {
      chat = new Map()
      this.data.set(chatId, chat)
    }
    chat.set(messageUid, entry)
  }

  setCheckpointEnd(chatId: number, messageUid: string, endSnapshotId: string, overlapped?: boolean): void {
    const entry = this.data.get(chatId)?.get(messageUid)
    if (!entry) return
    entry.endSnapshotId = endSnapshotId
    if (overlapped) entry.overlapped = true
  }

  getCheckpoint(chatId: number, messageUid: string): CheckpointRecord | undefined {
    return this.data.get(chatId)?.get(messageUid)
  }

  listCheckpoints(chatId: number): Record<string, CheckpointRecord> {
    return Object.fromEntries(this.data.get(chatId)?.entries() ?? [])
  }

  removeCheckpoints(chatId: number): void {
    this.data.delete(chatId)
  }

  pruneCheckpoints(chatId: number, keep: number): string[] {
    const chat = this.data.get(chatId)
    if (!chat) return []
    const sorted = [...chat.entries()].sort((a, b) => b[1].createdAt - a[1].createdAt)
    const evicted = sorted.slice(keep).map(([uid]) => uid)
    for (const uid of evicted) chat.delete(uid)
    return evicted
  }
}
