import { AgentInbox } from './agent-inbox.js'
import { createHash } from 'node:crypto'
import type Database from 'better-sqlite3'
import type { CoordinatorAgentEvent } from '@shared/delegations'

export interface ReportSource {
  chatId: number
  parent: number
  linkId?: string
  /** On an execution host only, the remote destination of this turn's outcome. */
  remoteParent?: { nodeId: string; origin: CoordinatorAgentEvent['origin'] }
  worker?: string
  executor?: { kind: 'bot'; id: number; name?: string } | { kind: 'provider'; providerId?: string }
  title: string
}
export interface Report extends ReportSource {
  /** Only present on received reports. A remote chat id cannot identify a local chat. */
  targetNodeId?: string
  origin?: CoordinatorAgentEvent['origin']
  turnId: string
  approvalId?: string
  status: 'completed' | 'failed' | 'needs_input' | 'spec_update' | 'progress' | 'interrupted'
  result: string
  urgent?: boolean
}
export interface Wake {
  createdAt: number
  operationId: string
  report: Report
}

type State = 'pending' | 'accepted' | 'done' | 'failed' | 'uncertain' | 'cancelled'

/** Every background report turn uses this request prefix. Anything else is a person's turn. */
export const REPORT_REQUEST_PREFIX = 'coordinator-report-'
/**
 * Reports a person's turn claimed but did not deliver (it failed, was stopped,
 * or the app exited before sending). They wait for the next real user input and
 * never start a background report turn on their own.
 */
export const DEFERRED = 'deferred'

/** Only local coordinators consume wakes. Their threads may run on different hosts. */
export class CoordinatorWakes {
  constructor(private db: Database.Database) {}

  // Use only visible notices still in this chat. Session rotation and long
  // conversations must not make a recurring issue sound new again.
  recentHeartbeatNotices(parent: number) {
    return this.db
      .prepare(
        `WITH notices AS (
      SELECT id, message_index, json_extract(head, '$.metadata.turnEndedAt') AS sent
      FROM chat_messages WHERE chat_id=? AND json_extract(head, '$.role')='assistant'
        AND json_extract(head, '$.metadata.heartbeatNotice')=1
      ORDER BY message_index DESC LIMIT 3
    )
    SELECT sent, substr(group_concat(json_extract(payload, '$.text'), ' ' ORDER BY idx), 1, 800) AS text
    FROM notices JOIN chat_message_parts ON message_id=notices.id
    WHERE json_extract(payload, '$.type')='text'
      AND json_extract(payload, '$.providerMetadata.runtime.superseded') IS NOT 1
    GROUP BY notices.id ORDER BY message_index DESC`,
      )
      .all(parent) as { sent: number | null; text: string }[]
  }

  thread(node: string, chatId: number) {
    return this.db
      .prepare(
        `SELECT project_node_id nodeId, coordinator_chat_id parent, link_id linkId,
      chat_origin origin, logical_project_id projectId FROM logical_project_links
      WHERE target_kind='chat' AND target_node_id=? AND target_id=?`,
      )
      .get(node, chatId) as
      | { nodeId: string; parent: number; linkId: string; origin: CoordinatorAgentEvent['origin']; projectId: string }
      | undefined
  }

  awaitingLink(node: string, target: string, event: CoordinatorAgentEvent) {
    const { linkId, parentChatId, childChatId } = event
    if (
      this.db
        .prepare("SELECT 1 FROM coordinator_operations WHERE source_node_id=? AND invocation_key=? AND kind='revoke'")
        .get(node, 'revoke/' + linkId)
    )
      return false
    if (event.origin === 'manual') {
      return !!this.db
        .prepare(
          `SELECT 1 FROM coordinator_link_ops WHERE source_node_id=? AND link_id=? AND state='pending'
        AND coordinator_chat_id=? AND target_node_id=? AND target_chat_id=?`,
        )
        .get(node, linkId, parentChatId, target, childChatId)
    }
    return !!this.db
      .prepare(
        `SELECT 1 FROM coordinator_operations WHERE source_node_id=? AND operation_id=?
      AND kind='dispatch' AND state IN ('pending','claimed','uncertain')
      AND coordinator_chat_id=? AND target_node_id=? AND target_chat_id IS NULL`,
      )
      .get(node, linkId, parentChatId, target)
  }

  private key(node: string, report: Report) {
    const key = [node, report.parent, report.linkId, report.chatId, report.turnId, report.approvalId]
    if (report.worker === 'heartbeat' && report.urgent) key.push('urgent')
    if (report.status === 'progress') key.push('progress', report.result)
    const target = report.targetNodeId ?? node
    if (target !== node) key.push(target)
    const hash = createHash('sha256').update(JSON.stringify(key)).digest('hex')
    return 'wake/' + hash
  }

  recorded(node: string, report: Report) {
    return !!this.db
      .prepare(
        "SELECT 1 FROM agent_inbox WHERE policy='background' AND recipient_node=? AND recipient_chat_id=? AND event_key=?",
      )
      .get(node, report.parent, this.key(node, report))
  }

  record(node: string, report: Report) {
    return new AgentInbox(this.db, node).enqueue('background', report.parent, this.key(node, report), report)
  }

  /** With `deferred`, also count reports only a user turn may take. */
  pending(node: string, parent: number, deferred = false) {
    return !!this.db
      .prepare(
        `SELECT 1 FROM agent_inbox WHERE policy='background' AND state='pending'
      AND recipient_node=? AND recipient_chat_id=? AND (? OR reason IS NOT ?) LIMIT 1`,
      )
      .get(node, parent, Number(deferred), DEFERRED)
  }

  /** A background turn never takes deferred reports. A user turn takes them with the rest. */
  claim(node: string, parent: number, request: string, options: { quiet?: boolean; background: boolean }): Wake[] {
    return new AgentInbox(this.db, node)
      .claim('background', parent, request, 20, {
        quiet: options.quiet,
        ...(options.background && { skipReason: DEFERRED }),
      })
      .map((row) => ({ operationId: row.key, createdAt: row.createdAt, report: JSON.parse(row.payload) as Report }))
  }

  /** Return a person's undelivered claim to pending for their next input only. */
  defer(node: string, parent: number, request: string) {
    new AgentInbox(this.db, node).settle('background', parent, request, 'pending', DEFERRED)
  }

  sending(node: string, parent: number, request: string) {
    new AgentInbox(this.db, node).mark('background', parent, request, 'turn')
  }

  settle(node: string, parent: number, request: string, state: State, operationId?: string) {
    new AgentInbox(this.db, node).settle('background', parent, request, state, undefined, operationId)
  }

  interruptedWorkers() {
    return this.db
      .prepare(
        `SELECT id, json_extract(metadata,'$.externalAgent.lastTurn.turnId') AS turnId
      FROM chats WHERE tp='subagent' AND json_extract(metadata,'$.externalAgent.worker') = 'private'
      AND json_extract(metadata,'$.externalAgent.lastTurn.status') IN ('running','queued')`,
      )
      .all() as { id: number; turnId: string }[]
  }

  recover(node: string, active: (parent: number, request: string) => boolean) {
    // Only a final reply carries the receipt. Never infer success from a checkpoint.
    const receipt = this.db
      .prepare(`SELECT 1 FROM chat_messages m, json_each(m.head,'$.metadata.coordinatorOperationIds') op
        WHERE m.chat_id=? AND json_extract(m.head,'$.role')='assistant'
        AND json_extract(m.head,'$.metadata.coordinatorRequestId')=? AND op.value=? LIMIT 1`)
    const parents = new AgentInbox(this.db, node).recover(
      'background',
      (parent, request, key) => (active(parent, request) ? 'active' : !!receipt.get(parent, request, key)),
      (request) => (request.startsWith(REPORT_REQUEST_PREFIX) ? undefined : DEFERRED),
    )
    // Deferred reports wait for user input, so they schedule nothing.
    return parents.filter((parent) => this.pending(node, parent))
  }
}
