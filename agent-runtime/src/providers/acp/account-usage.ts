/**
 * Account quota, read through the agent's own slash command.
 *
 * ACP has no quota method, so an agent that reports quota does it as a command
 * reply meant for people (Antigravity's `/usage`). The provider names the
 * command and parses its reply (`AcpProviderConfig.accountUsage`); this module
 * is the protocol half: run the command on a session that belongs to no chat,
 * collect the reply, and cache it.
 *
 * It never starts an agent process for this. A read borrows a process some
 * conversation already holds, and the descriptor probe — which spawns one
 * anyway at startup — takes a reading on its throwaway session. Otherwise the
 * last reading stands: while the agent isn't running nobody is spending its
 * quota from operon, and a background poll that spawned it could also land on
 * the agent's sign-in page.
 */

import { homedir } from 'node:os'
import type * as acp from '@agentclientprotocol/sdk/unstable'
import { createRuntimeLogger } from '../../logger.js'
import type { AcpConnection } from './connection.js'
import { isRetiredConnection, leaseRunningAcpConnection } from './connection-registry.js'
import type { AcpAccountUsage, AcpProviderConfig } from './types.js'

const logger = createRuntimeLogger('acp-account-usage')

/** How long a reading is served while the agent is running and could refresh it. */
const FRESH_MS = 2 * 60_000
const COMMAND_TIMEOUT_MS = 20_000

/**
 * Collects the agent's reply on one session while a command runs.
 *
 * Feed it every `session/update` for the session. Replies arrive as
 * `agent_message_chunk` notifications ahead of the `session/prompt` response
 * on the same stream, so once the request settles the text is complete.
 */
export class AcpReplyCollector {
  private chunks: string[] | null = null

  onUpdate(update: acp.SessionNotification['update']): void {
    if (!this.chunks || update.sessionUpdate !== 'agent_message_chunk') return
    if (update.content.type === 'text') this.chunks.push(update.content.text)
  }

  /** The reply to `text`, or null when busy, failed or timed out. */
  async run(connection: AcpConnection, sessionId: string, text: string): Promise<string | null> {
    if (this.chunks) return null
    this.chunks = []
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const response = await Promise.race([
        connection.agent.request('session/prompt', { sessionId, prompt: [{ type: 'text', text }] }),
        new Promise<null>((resolve) => {
          timer = setTimeout(() => resolve(null), COMMAND_TIMEOUT_MS)
        }),
      ])
      if (!response) {
        void connection.agent.notify('session/cancel', { sessionId }).catch(() => {})
        return null
      }
      return this.chunks.join('')
    } finally {
      if (timer) clearTimeout(timer)
      this.chunks = null
    }
  }
}

interface UtilitySession {
  sessionId: string
  collector: AcpReplyCollector
}

/** One chat-less session per agent process, opened on first use. */
const utilitySessions = new WeakMap<AcpConnection, Promise<UtilitySession>>()
/**
 * The last utility session per provider. A later process resumes it (when the
 * agent can) instead of opening another — each `session/new` leaves a
 * conversation behind in the agent's own history.
 */
const rememberedSessionIds = new Map<string, string>()

async function openUtilitySession(
  connection: AcpConnection,
  initialize: acp.InitializeResponse,
  providerId: string,
): Promise<UtilitySession> {
  const collector = new AcpReplyCollector()
  const callbacks = {
    onSessionUpdate: (params: acp.SessionNotification) => collector.onUpdate(params.update),
    // A command run is never something to approve.
    onRequestPermission: async (): Promise<acp.RequestPermissionResponse> => ({ outcome: { outcome: 'cancelled' } }),
    onExit: () => utilitySessions.delete(connection),
  }
  const cwd = homedir()
  const remembered = rememberedSessionIds.get(providerId)
  if (remembered && initialize.agentCapabilities?.sessionCapabilities?.resume != null) {
    const unregister = connection.registerSession(remembered, callbacks)
    try {
      await connection.agent.request('session/resume', { sessionId: remembered, cwd, mcpServers: [] })
      return { sessionId: remembered, collector }
    } catch {
      unregister()
    }
  }
  const created = await connection.agent.request('session/new', { cwd, mcpServers: [] })
  connection.registerSession(created.sessionId, callbacks)
  rememberedSessionIds.set(providerId, created.sessionId)
  return { sessionId: created.sessionId, collector }
}

function utilitySession(
  connection: AcpConnection,
  initialize: acp.InitializeResponse,
  providerId: string,
): Promise<UtilitySession> {
  let session = utilitySessions.get(connection)
  if (!session) {
    session = openUtilitySession(connection, initialize, providerId)
    // A failed open must not stick: the next read tries again.
    session.catch(() => utilitySessions.delete(connection))
    utilitySessions.set(connection, session)
  }
  return session
}

const cache = new Map<string, AcpAccountUsage>()
const inFlight = new Map<string, Promise<AcpAccountUsage | null>>()
/** The descriptor probe running for each provider, which is about to take a reading. */
const probes = new Map<string, Promise<unknown>>()

/** Lets a read that has nothing yet wait for this probe's reading. */
export function trackAcpProbe<T>(providerId: string, probe: Promise<T>): Promise<T> {
  const settled = probe.then(() => {}, () => {}).then(() => {
    if (probes.get(providerId) === settled) probes.delete(providerId)
  })
  probes.set(providerId, settled)
  return probe
}

/**
 * Fold a reply into the cache. A reply the parser understood but that holds no
 * buckets ("not applicable for this sign-in") clears the reading; one it could
 * not read at all leaves the last reading in place.
 */
function record(config: AcpProviderConfig, reply: string | null): void {
  if (reply == null || !config.accountUsage) return
  const buckets = config.accountUsage.parse(reply)
  if (buckets === null) {
    logger.debug(`${config.providerId} ${config.accountUsage.command} reply was not understood`)
    return
  }
  if (buckets.length === 0) cache.delete(config.providerId)
  else cache.set(config.providerId, { buckets, fetchedAt: Date.now() })
}

/**
 * Take a reading on a session the caller already has open — the descriptor
 * probe's. Never throws: quota is display-only.
 */
export async function captureAcpAccountUsage(
  config: AcpProviderConfig,
  connection: AcpConnection,
  sessionId: string,
  collector: AcpReplyCollector,
): Promise<void> {
  if (!config.accountUsage) return
  try {
    record(config, await collector.run(connection, sessionId, config.accountUsage.command))
  } catch (error) {
    logger.debug(`${config.providerId} quota read failed: ${error instanceof Error ? error.message : String(error)}`)
  }
}

/**
 * The provider's account quota: fresh when the agent is running, otherwise the
 * last reading. Before the first one it waits for a probe that is already
 * running (at startup, the window asks before that finishes), and is null when
 * there is none. `force` skips the freshness window.
 */
export async function getAcpAccountUsage(
  config: AcpProviderConfig,
  options?: { force?: boolean },
): Promise<AcpAccountUsage | null> {
  if (!config.accountUsage) return null
  const cached = cache.get(config.providerId) ?? null
  if (!options?.force && cached && Date.now() - cached.fetchedAt < FRESH_MS) return cached

  const pending = inFlight.get(config.providerId)
  if (pending) return pending

  const read = (async () => {
    const lease = await leaseRunningAcpConnection(config.providerId)
    if (!lease) {
      if (!cached) await probes.get(config.providerId)
      return cache.get(config.providerId) ?? null
    }
    try {
      const session = await utilitySession(lease.connection, lease.initialize, config.providerId)
      const reply = await session.collector.run(lease.connection, session.sessionId, config.accountUsage!.command)
      if (!isRetiredConnection(lease.connection)) record(config, reply)
      return cache.get(config.providerId) ?? null
    } catch (error) {
      logger.warn(`${config.providerId} quota read failed: ${error instanceof Error ? error.message : String(error)}`)
      return cached
    } finally {
      lease.release()
    }
  })()
  inFlight.set(config.providerId, read)
  try {
    return await read
  } finally {
    if (inFlight.get(config.providerId) === read) inFlight.delete(config.providerId)
  }
}

export function clearAcpAccountUsage(providerId: string): void {
  cache.delete(providerId)
  inFlight.delete(providerId)
  probes.delete(providerId)
  rememberedSessionIds.delete(providerId)
}

/** Tests only. */
export function resetAcpAccountUsageForTests(): void {
  cache.clear()
  inFlight.clear()
  probes.clear()
  rememberedSessionIds.clear()
}
