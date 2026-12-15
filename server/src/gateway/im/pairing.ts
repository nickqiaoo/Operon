import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import type { SqliteStorage } from '../../storage/sqlite.js'
import type { IMEvent } from './types.js'

export interface Pairing {
  revision: string
  senderId: string | null
  channel: string | null
  displayName: string | null
  confirmed: number
  expiresAt: number | null
}

export type ConnectionDB = Pick<SqliteStorage, 'getDatabase'>

export function pairing(storage: ConnectionDB, id: number): Pairing | undefined {
  return storage
    .getDatabase()
    .prepare(
      `SELECT revision, sender_id AS senderId, channel,
    display_name AS displayName, confirmed, expires_at AS expiresAt FROM im_pairings
    WHERE provider_id=? AND (confirmed=1 OR expires_at>?)`,
    )
    .get(id, Date.now()) as Pairing | undefined
}

// Replacing a pairing closes only the connection's own contexts. Private Bot
// and workspace chats keep their history and may still be open on desktop.
export function revokePair(storage: ConnectionDB, id: number) {
  const db = storage.getDatabase()
  db.transaction(() => {
    const now = Date.now()
    db.prepare('DELETE FROM im_pairings WHERE provider_id=?').run(id)
    db.prepare(
      `UPDATE chats SET scope_closed_at=?,scope_status='offline'
      WHERE scope_closed_at IS NULL AND scope_kind IN ('slack','telegram')
      AND json_extract(scope_data,'$.imProviderInstanceId')=?`,
    ).run(now, id)
    db.prepare(
      `UPDATE agent_inbox SET state='cancelled',reason='connection_revoked',payload=NULL,updated_at=?
      WHERE policy='im' AND state IN ('pending','claimed') AND send_started_at IS NULL
      AND json_extract(payload,'$.id')=?`,
    ).run(now, id)
    db.prepare(
      `UPDATE im_outbox SET state='cancelled',payload=NULL,updated_at=?
      WHERE connection_id=? AND state='pending'`,
    ).run(now, id)
  }).immediate()
}

export function pairCode(storage: ConnectionDB, id: number) {
  const code = randomBytes(8).toString('hex')
  const expiresAt = Date.now() + 300_000
  const db = storage.getDatabase()
  db.transaction(() => {
    revokePair(storage, id)
    db.prepare(
      `INSERT INTO im_pairings(provider_id,revision,digest,expires_at)
    VALUES(?,?,?,?)`,
    ).run(id, randomUUID(), createHash('sha256').update(code).digest('hex'), expiresAt)
  }).immediate()
  return { code, expiresAt }
}

export function claimCode(storage: ConnectionDB, id: number, event: IMEvent, code: string) {
  if (!event.isDM || event.senderIsBot || !event.senderId) return false
  const db = storage.getDatabase()
  return db
    .transaction(() => {
      const digest = db
        .prepare(
          `UPDATE im_pairings SET attempts=attempts+1
      WHERE provider_id=? AND digest IS NOT NULL AND attempts < 6 AND expires_at>? RETURNING digest`,
        )
        .pluck()
        .get(id, Date.now()) as string | undefined
      if (!digest || !timingSafeEqual(Buffer.from(digest, 'hex'), createHash('sha256').update(code).digest()))
        return false
      db.prepare(`UPDATE im_pairings SET digest=NULL,sender_id=?,channel=?,display_name=? WHERE provider_id=?`).run(
        event.senderId,
        event.sourceChannel,
        event.senderName,
        id,
      )
      return true
    })
    .immediate()
}

export function confirmPair(storage: ConnectionDB, id: number, revision: string) {
  return !!storage
    .getDatabase()
    .prepare(
      `UPDATE im_pairings SET confirmed=1,expires_at=NULL
    WHERE provider_id=? AND sender_id IS NOT NULL AND revision=? AND expires_at>?`,
    )
    .run(id, revision, Date.now()).changes
}

export interface Access {
  shareMain: boolean
  workspaces: boolean
  diff: boolean
  rooms: string[]
}

export function access(configJson: string | null): Access {
  const config = configJson ? (JSON.parse(configJson) as Partial<Access>) : {}
  const rooms = Array.isArray(config.rooms)
    ? config.rooms.filter((id) => typeof id === 'string' && /^(?:[CG][A-Z0-9]+|-\d+)$/.test(id)).slice(0, 20)
    : []
  return {
    rooms,
    shareMain: config.shareMain === true,
    workspaces: config.workspaces === true,
    diff: config.diff === true,
  }
}

// A new pairing is a new identity, even when both users have the same nickname.
export function privateKey(revision: string, event: IMEvent) {
  return JSON.stringify(['v1', revision, event.senderId, event.sourceChannel, event.threadRef ?? null])
}
