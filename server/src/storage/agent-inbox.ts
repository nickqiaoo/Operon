import type Database from 'better-sqlite3'

export type InboxPolicy = 'stream' | 'interactive' | 'background' | 'task' | 'direct' | 'im' | 'trigger'
export type InboxState = 'pending' | 'accepted' | 'done' | 'failed' | 'uncertain' | 'cancelled'
export interface InboxEntry {
  id: number
  key: string
  chatId: number
  payload: string
  createdAt: number
}

/** Only the receiving host claims a delivery. Business authorization remains with its consumer. */
export class AgentInbox {
  constructor(
    private readonly db: Database.Database,
    private readonly node = '',
  ) {}

  enqueue(policy: InboxPolicy, chatId: number, key: string, payload: unknown, cancelled?: string): boolean {
    const now = Date.now()
    return (
      this.db
        .prepare(
          `INSERT INTO agent_inbox
      (recipient_node,recipient_chat_id,event_key,policy,state,reason,payload,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT DO NOTHING`,
        )
        .run(
          this.node,
          chatId,
          key,
          policy,
          cancelled ? 'cancelled' : 'pending',
          cancelled ?? null,
          cancelled ? null : JSON.stringify(payload),
          now,
          now,
        ).changes === 1
    )
  }

  claim(
    policy: InboxPolicy,
    chatId: number,
    claimId: string,
    limit = 1,
    options: { quiet?: boolean; key?: string; skipReason?: string } = {},
  ) {
    const quiet =
      options.quiet && policy === 'background'
        ? "AND (json_extract(payload,'$.worker') IS NOT 'heartbeat' OR json_extract(payload,'$.urgent')=1)"
        : ''
    // A pending row carrying this reason waits for a different kind of claimer.
    const filter = options.skipReason ? `${quiet} AND reason IS NOT ?` : quiet
    const rows = this.db
      .prepare(
        `UPDATE agent_inbox SET state='claimed',claim_id=?,updated_at=?,send_started_at=NULL
      WHERE state='pending' AND id IN (SELECT id FROM agent_inbox WHERE state='pending' AND policy=?
        AND recipient_node=? AND recipient_chat_id=? AND (? IS NULL OR event_key=?) ${filter}
        ORDER BY created_at,${policy === 'background' ? 'event_key,' : ''}id LIMIT ?)
      RETURNING id,event_key AS key,recipient_chat_id AS chatId,payload,created_at AS createdAt`,
      )
      .all(
        claimId,
        Date.now(),
        policy,
        this.node,
        chatId,
        options.key ?? null,
        options.key ?? null,
        ...(options.skipReason ? [options.skipReason] : []),
        limit,
      ) as InboxEntry[]
    return rows.sort(
      (a, b) => a.createdAt - b.createdAt || (policy === 'background' ? a.key.localeCompare(b.key) : a.id - b.id),
    )
  }

  mark(policy: InboxPolicy, chatId: number, claimId: string, mode: string): boolean {
    return (
      this.db
        .prepare(
          `UPDATE agent_inbox SET send_started_at=?,routed_as=?,updated_at=?
      WHERE policy=? AND recipient_node=? AND recipient_chat_id=? AND state='claimed' AND claim_id=?`,
        )
        .run(mode === 'rejected' ? null : Date.now(), mode, Date.now(), policy, this.node, chatId, claimId).changes > 0
    )
  }

  settle(
    policy: InboxPolicy,
    chatId: number,
    claimId: string,
    state: InboxState,
    reason?: string,
    key?: string,
  ): number {
    const keep = state === 'pending' || state === 'accepted' || state === 'uncertain'
    return this.db
      .prepare(
        `UPDATE agent_inbox SET state=?,updated_at=?,reason=?,
      payload=CASE WHEN ? THEN payload END, claim_id=CASE WHEN ? THEN NULL ELSE claim_id END
      WHERE policy=? AND recipient_node=? AND recipient_chat_id=? AND claim_id=?
      AND state IN ('claimed','accepted') AND (? IS NULL OR event_key=?)`,
      )
      .run(
        state,
        Date.now(),
        reason ?? null,
        Number(keep),
        Number(state === 'pending'),
        policy,
        this.node,
        chatId,
        claimId,
        key ?? null,
        key ?? null,
      ).changes
  }

  /**
   * `pendingReason` labels a claim that never started sending as it returns to
   * pending, so its consumer can tell whose claim it was.
   */
  recover(
    policy: InboxPolicy,
    receipt?: (chatId: number, claimId: string, key: string) => boolean | 'active',
    pendingReason?: (claimId: string) => string | undefined,
  ): number[] {
    return this.db
      .transaction(() => {
        const interrupted = this.db
          .prepare(
            `SELECT recipient_chat_id chatId,claim_id claimId,event_key AS key,
        state,send_started_at sent,routed_as mode FROM agent_inbox WHERE policy=? AND recipient_node=?
        AND state IN ('claimed','accepted')`,
          )
          .all(policy, this.node) as {
          chatId: number
          claimId: string
          key: string
          state: string
          sent: number | null
          mode: string | null
        }[]
        const saved = this.db.prepare('SELECT 1 FROM chat_messages WHERE chat_id=? AND uid=?')
        for (const row of interrupted) {
          const { chatId, claimId, key } = row
          const confirmed = receipt?.(chatId, claimId, key)
          if (confirmed === 'active') continue
          const injected = row.sent != null && row.mode === 'injection' && saved.get(chatId, claimId)
          const unsent = row.state === 'claimed' && row.sent == null
          const state = confirmed || injected ? 'done' : unsent ? 'pending' : 'uncertain'
          this.settle(policy, chatId, claimId, state, state === 'pending' ? pendingReason?.(claimId) : undefined, key)
        }
        return this.db
          .prepare(
            `SELECT DISTINCT recipient_chat_id FROM agent_inbox
        WHERE policy=? AND recipient_node=? AND state='pending'`,
          )
          .pluck()
          .all(policy, this.node) as number[]
      })
      .immediate()
  }
}
