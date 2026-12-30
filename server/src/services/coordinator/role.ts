import type { CoordinatorOwner } from '@shared/coordinators'
import type { ExternalAgentBinding } from '@shared/external-agent'
import type { RemoteAgentParent } from '@shared/delegations'
import { CoordinatorError, type CoordinatorStore } from '../../storage/coordinators.js'
import type { ChatMeta } from '../../types/chat.js'

/**
 * What a chat is, read from its own stored binding alone. Static: it says what
 * the chat claims to be, never whether that is still allowed. Links, owners,
 * peer trust, scope, archive state, approvals and turn ids are checked again by
 * each sensitive operation; nothing here authorizes anything on its own.
 */
export type ChatBinding =
  /** Not started by a coordinator, a bot or the assistant. */
  | { kind: 'none' }
  /** A webhook worker or a triggered thread: its output belongs to Activity and runs isolated. */
  | { kind: 'isolated'; binding: ExternalAgentBinding }
  /** Started by the personal assistant. */
  | { kind: 'activity'; binding: ExternalAgentBinding }
  /** A bot's own execution session (private task, heartbeat, schedule). */
  | { kind: 'worker'; binding: ExternalAgentBinding; worker: NonNullable<ExternalAgentBinding['worker']> }
  /** A delegated thread: a project's, a bot's, or one started from another machine. */
  | { kind: 'thread'; binding: ExternalAgentBinding }

export function chatBinding(meta: Pick<ChatMeta, 'metadata'> | undefined): ChatBinding {
  const binding = meta?.metadata?.externalAgent
  if (!binding) return { kind: 'none' }
  if (binding.worker === 'webhook' || binding.trigger) return { kind: 'isolated', binding }
  if (binding.assistantActivityId) return { kind: 'activity', binding }
  if (binding.worker) return { kind: 'worker', binding, worker: binding.worker }
  return { kind: 'thread', binding }
}

export function isUnattendedWorker(meta?: ChatMeta) {
  // Scheduled runs can wait for approval in the bot's Activity view.
  return meta?.metadata?.externalAgent?.worker === 'heartbeat'
}

/**
 * A bot's private execution session: started by the bot's own home, on no
 * workspace, not from another machine or the assistant. Both the session prompt
 * and the progress reporting endpoint use this persisted binding.
 */
export function isPrivateWorker(meta: ChatMeta, owner: CoordinatorOwner) {
  const child = meta.metadata?.externalAgent
  return (
    !!child?.operationId &&
    !!child.worker &&
    owner.kind === 'bot' &&
    child.botId === owner.botId &&
    meta.workspaceId == null &&
    child.rootCoordinatorChatId === child.parentChatId &&
    !child.remoteParent &&
    !child.assistantActivityId
  )
}

/**
 * Who a chat speaks for in a coordinator turn, resolved from persisted records
 * on every entry (follow-ups and reports included).
 */
export type CoordinatorRole =
  /** A side chat forked from a coordinator: same owner, not another coordinator. */
  | { kind: 'side'; owner: CoordinatorOwner }
  /**
   * A project's or a bot's main chat. `self` is the coordinator it is; `owner`
   * the one it acts for (the same, unless it also mirrors a remote thread).
   */
  | { kind: 'main'; owner: CoordinatorOwner; self: CoordinatorOwner }
  /** Delegated work. `remote` is set when another machine's project dispatched it here. */
  | { kind: 'thread'; owner: CoordinatorOwner; binding: ExternalAgentBinding; remote?: RemoteAgentParent }
  /** A bot's own execution session. */
  | { kind: 'worker'; owner: CoordinatorOwner; binding: ExternalAgentBinding; remote?: RemoteAgentParent }

/** The role's name as the turn profile and tool scoping use it. */
export function roleName(role: CoordinatorRole): 'project' | 'bot' | 'thread' | 'worker' | 'side' {
  switch (role.kind) {
    case 'side':
      return 'side'
    case 'main':
      return role.self.kind
    case 'thread':
      return 'thread'
    case 'worker':
      return 'worker'
    default:
      return unreachable(role)
  }
}

function unreachable(value: never): never {
  throw new Error('Unknown coordinator role: ' + JSON.stringify(value))
}

/**
 * Resolve a chat's coordinator role, or undefined for an ordinary chat. A
 * mirror of a remote project's thread must still be linked here; a worker must
 * still be its bot's private session. Throws when the records disagree.
 */
export function resolveCoordinatorRole(
  store: CoordinatorStore,
  chatId: number,
  meta: ChatMeta | undefined,
  selfNode: string,
): CoordinatorRole | undefined {
  if (meta?.tp === 'side' && meta.metadata?.parentChatId) {
    const parent = store.owner(meta.metadata.parentChatId)
    if (parent) return { kind: 'side', owner: parent }
  }
  const main = store.owner(chatId)
  const child = meta?.metadata?.externalAgent
  if (!main && !child?.operationId) return
  const remote = child?.remoteParent
  const mirror =
    remote && child.operationId && meta?.workspaceId
      ? store.mirroredProject(remote, selfNode, chatId, child.operationId)
      : undefined
  if (remote && !mirror) throw new CoordinatorError('invalid_link', 403)
  const owner: CoordinatorOwner | undefined = mirror
    ? { kind: 'project', ...mirror }
    : (main ?? (child && store.owner(child.parentChatId)))
  if (!meta || !owner) throw new CoordinatorError('coordinator_unavailable')
  if (child?.worker && (main || !isPrivateWorker(meta, owner))) throw new CoordinatorError('invalid_worker', 403)
  if (main) return { kind: 'main', owner, self: main }
  // `child` is set here: without a main chat the early return above needs an operation.
  if (!child) throw new CoordinatorError('coordinator_unavailable')
  return child.worker
    ? { kind: 'worker', owner, binding: child, remote }
    : { kind: 'thread', owner, binding: child, remote }
}
