import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { RuntimeMcpServers } from '@operon/agent-runtime'
import type { Harness, HarnessSession, SessionIdentity } from 'operon-agents'
import {
  teammateOf,
  PEERS_SERVICE,
  type AgentRef,
  type PeerCounters,
  type PeerFleetStats,
  type PeerNetworkHandle,
  type PeersSettings,
  type TeammateIdentity,
} from 'operon-agents-peers'
import { getChatStorage, getProjectStorage, getSessionManager } from '../ai/state.js'
import { resolveMcpServersForSession, userMcpServersForCli } from '../mcp-config.js'
import { ensurePluginsLoaded } from './plugins.js'
import { EXTENSIONS_DIR } from './paths.js'
import { workspaceChatAgentContext } from '../workspace-assistant.js'

/**
 * Operon's side of Teams.
 *
 * Teams itself is a FILE extension (`server/src/extensions/peers`, distributed through the Operon
 * extension marketplace). It depends on nothing of this app: its teammate types and budget are its
 * own settings (declared in its manifest, stored and validated by the framework, edited through the
 * generic extension settings form), and what a teammate is born as — its prompt, title and model —
 * is decided by `peers()` itself.
 *
 * What is left here is what the HOST does for every session, teammates included:
 * - a teammate gets its environments and MCP servers like any other session (the harness's
 *   `resolveBindings`, see index.ts);
 * - a new teammate gets a chat row — its transcript in the sidebar — found through the harness's
 *   `sessions.onOpened` with `teammateOf` (`createTeammateChat`);
 * - the Settings / Agent panel views of the roster (`rosterForSession`, `rosterAll`, `disbandTeam`).
 *
 * The network is the extension's HARNESS half: one roster and mailbox for the whole
 * process, alive from the moment the extension is loaded until it is unloaded.
 */

export interface PeersHostDeps {
  harness: () => Harness | undefined
}

let deps: PeersHostDeps | undefined

export function configurePeersHost(next: PeersHostDeps): void {
  deps = next
}

/** A subagent leader's id can itself contain colons. */
export function parseTeamLabel(label: string): { creatorId: string; name: string } | undefined {
  const match = /^team:(.+):([^:]+)$/.exec(label)
  return match ? { creatorId: match[1]!, name: match[2]! } : undefined
}

/** Only called for a creation originating from the Teams extension. Installed bundles
 *  predating alpha.51 still pass the identity through session config until updated. */
export function createdTeammate(session: HarnessSession): TeammateIdentity | undefined {
  const current = teammateOf(session)
  if (current) return current
  const params = session.config.extensions?.[PEERS_SERVICE]
  if (!params || typeof params !== 'object' || !('member' in params)) return
  const member = params.member
  if (!member || typeof member !== 'object' || !('team' in member) || !('name' in member)) return
  const { team, name } = member
  if (typeof team !== 'string' || typeof name !== 'string') return
  const type = 'type' in member && typeof member.type === 'string' ? member.type : 'member'
  return { agentId: `${team}/${name}`, team, name, type }
}

function withId<T extends object>(meta: T | undefined, id: number): (T & { id: number }) | undefined {
  return meta ? { ...meta, id } : undefined
}

/** What the Teams extension is configured with right now: its settings, as the framework resolved
 *  them. Empty when the extension is not installed. */
export async function peersSettings(): Promise<PeersSettings> {
  const manager = deps?.harness()?.extensions
  if (!manager) return {}
  try {
    return ((await manager.getSettings(PEERS_SERVICE))?.value ?? {}) as PeersSettings
  } catch {
    // Not installed (no folder under the extensions dir): nothing is configured.
    return {}
  }
}

/**
 * The conversation-scoped MCP servers of a session restored without the UI handing them in: a peer
 * message to a recipient that is not loaded, or `resumeOperonSession`. Rebuilt from the chat record
 * because they carry this process's ports and identities. `host` is given for a session whose root
 * is on another machine, with the directory its MCP clients run in here.
 */
export async function restoredMcpServers(
  session: Pick<SessionIdentity, 'id' | 'workDir'>,
  host?: { cwd?: string },
): Promise<RuntimeMcpServers | undefined> {
  const record = getSessionManager().findBySessionId(session.id)
  const storage = getChatStorage()
  const chat =
    storage?.findChatBySessionId(session.id) ??
    (record ? withId(storage?.getChatMeta(record.chatId), record.chatId) : undefined)
  if (chat?.metadata?.workflowAgent) return undefined
  await ensurePluginsLoaded()
  if (host && chat?.metadata?.peer) return userMcpServersForCli('operon')
  if (record?.params.mcpServers || !chat) return record?.params.mcpServers
  const workspace = chat.tp === 'chat' ? getProjectStorage() : undefined
  const actor =
    workspace &&
    workspaceChatAgentContext(workspace, {
      chatId: chat.id,
      workspaceId: chat.workspaceId,
      providerId: chat.providerId,
      modelId: chat.model,
    })
  return resolveMcpServersForSession('custom', {
    ...(actor && { ...actor, sourceChatId: chat.id }),
    chatId: chat.id,
    cwd: host ? host.cwd : session.workDir,
  })
}

/**
 * Make a newly spawned teammate a conversation in the sidebar: the chat row that is its
 * transcript, filed under its lead's workspace. Called from the harness's `sessions.onOpened` for a
 * create, so the row exists before the teammate's first turn. Throws when the row cannot be made —
 * the harness then rolls the spawn back and the lead is told, instead of a teammate running that
 * nobody can see.
 */
export async function createTeammateChat(
  session: HarnessSession,
  member: TeammateIdentity,
  source: { readonly id: string } | undefined,
  defaultModelId: () => Promise<string>,
): Promise<void> {
  const storage = getChatStorage()
  if (!storage) return
  const leadSessionId = source?.id ?? member.creatorSessionId
  // The lead is mid-turn right now (it is the turn that spawned us), and a chat's session id
  // only lands on its row when the turn ends — so on a lead's FIRST turn the row lookup misses.
  // The session manager still knows which chat is driving that session.
  const leadRecord = leadSessionId ? getSessionManager().findBySessionId(leadSessionId) : undefined
  const leadChat = leadSessionId
    ? (storage.findChatBySessionId(leadSessionId) ??
      (leadRecord ? withId(storage.getChatMeta(leadRecord.chatId), leadRecord.chatId) : undefined))
    : undefined
  const typeTitle = (await peersSettings()).types?.[member.type]?.title ?? member.type
  // The model was settled by Teams (the type's, or the lead's); the row shows what it runs on.
  const model = typeof session.modelSetting === 'string' ? session.modelSetting : await defaultModelId()
  storage.createChat({
    tp: 'teammate',
    title: `${member.name} · ${typeTitle}`,
    workspaceId: leadChat?.workspaceId,
    model,
    providerId: 'custom',
    sessionId: session.id,
    updatedAt: Date.now(),
    metadata: {
      ...(leadChat?.metadata?.sshEnvironment && { sshEnvironment: leadChat.metadata.sshEnvironment }),
      peer: {
        name: member.name,
        team: member.team,
        type: member.type,
        creatorSessionId: leadSessionId ?? '',
        ...(leadChat ? { leadChatId: leadChat.id } : {}),
      },
    },
  })
}

/**
 * Disband a team and close its sessions. Transcripts and already accepted mail survive.
 */
export async function disbandTeam(label: string): Promise<{ members: number }> {
  const harness = deps?.harness()
  if (!harness || !harness.services.has(PEERS_SERVICE)) throw new Error('The Teams extension is not loaded')
  if (!parseTeamLabel(label)) throw new Error(`Not a team label: ${label}`)
  const net = harness.services.handle<PeerNetworkHandle>(PEERS_SERVICE)
  if (!(await net.list()).some((ref) => ref.labels?.includes(label))) throw new Error(`No team ${label} on the roster`)
  const { members } = await net.disbandTeam(label)
  for (const ref of members) await harness.sessions.close(ref.sessionId).catch(() => undefined)
  return { members: members.length }
}

/** Older marketplace bundles expose a single shared stats() instead of stats(teamId). */
type LegacyNetwork = Pick<PeerNetworkHandle, 'list' | 'reconcile'> & {
  ownedMembers(sessionId: string): Promise<AgentRef[]>
  stats(): Promise<PeerFleetStats>
}

function network(): PeerNetworkHandle | LegacyNetwork | undefined {
  const harness = deps?.harness()
  if (!harness || !harness.services.has(PEERS_SERVICE)) return undefined
  return harness.services.handle<PeerNetworkHandle | LegacyNetwork>(PEERS_SERVICE)
}

/** Run once at startup, before the marketplace can replace the loaded bundle. An
 *  older bundle can still deliver its own queue. The new runtime drops old entries
 *  during reconciliation, so preserve any remaining ones for manual recovery. */
export async function reconcilePeers(): Promise<void> {
  const net = network()
  if (!net) return
  if (!('ownedMembers' in net)) await backupLegacyMail()
  await net.reconcile()
}

async function backupLegacyMail(): Promise<void> {
  const directory = join(EXTENSIONS_DIR, '.data', PEERS_SERVICE)
  const raw = await readFile(join(directory, 'mailbox.json'), 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error
    return undefined
  })
  if (!raw) return
  const queues: Record<string, Array<{ sessionId?: string; address?: string; mode?: string }>> = JSON.parse(raw)
  const legacy = Object.entries(queues).some(([id, queue]) =>
    queue.some((m) => m.sessionId !== id || !m.address || !m.mode),
  )
  if (!legacy) return
  const backup = join(directory, `mailbox.legacy-${Date.now()}.json`)
  await writeFile(backup, raw, { flag: 'wx', mode: 0o600 })
  console.warn(`[operon.peers] Saved undeliverable legacy mail to ${backup}`)
}

// ── DTOs ─────────────────────────────────────────────────────────────────────
export interface PeerMemberDTO {
  name: string
  type: string
  typeTitle: string
  description?: string
  status: AgentRef['status']
  sessionId: string
  chatId?: number
  updatedAt: number
  /** Tool approvals parked on this member's session (nobody is live to answer them). */
  pendingApprovals: number
}

export interface PeerTeamDTO {
  label: string
  name: string
  creatorSessionId: string
  leadChatId?: number
  leadStatus?: AgentRef['status']
  members: PeerMemberDTO[]
  stats?: PeersStatsDTO
}

/** Usage by member, including its subagents. Older Teams bundles report one shared ledger. */
export interface PeerAgentStatsDTO extends PeerCounters {
  agentId: string
  /** How the row reads: a teammate's name, the lead's chat title, or the raw id. */
  label: string
  /** `other` = a conversation that mounted the hub but is in no team — spend nobody asked a team for. */
  kind: 'member' | 'lead' | 'other'
}

export interface PeersStatsDTO {
  totals: PeerCounters
  /** The totals, split by who spent it. Descending by `totalTokens`. */
  agents: PeerAgentStatsDTO[]
  budget: NonNullable<PeersSettings['budget']>
  /** The reason peer traffic is paused, when the budget is exhausted. */
  exceeded?: string
}

export interface PeersRosterDTO {
  /** The Teams extension is loaded and its network is up. */
  available: boolean
  teams: PeerTeamDTO[]
  stats: PeersStatsDTO | null
  types: Array<{ id: string; title: string; description?: string }>
}

async function toMemberDTO(ref: AgentRef, settings: PeersSettings): Promise<PeerMemberDTO> {
  const storage = getChatStorage()
  const cfg = settings.types?.[ref.type]
  const chat = storage?.findChatBySessionId(ref.sessionId)
  const session = deps?.harness()?.sessions.get(ref.sessionId)
  let pendingApprovals = 0
  if (session) {
    try {
      pendingApprovals = (await session.pendingInterruptions()).length
    } catch {
      pendingApprovals = 0
    }
  }
  return {
    name: ref.name ?? ref.agentId,
    type: ref.type,
    typeTitle: cfg?.title ?? ref.type,
    ...(ref.description ? { description: ref.description } : {}),
    status: ref.status,
    sessionId: ref.sessionId,
    ...(chat ? { chatId: chat.id } : {}),
    updatedAt: chat?.updatedAt ?? 0,
    pendingApprovals,
  }
}

function statsDTO(stats: PeerFleetStats, settings: PeersSettings, teams: PeerTeamDTO[]): PeersStatsDTO {
  const budget = settings.budget ?? {}
  const { totals } = stats
  const exceeded =
    budget.maxTotalCost !== undefined && totals.cost >= budget.maxTotalCost
      ? `cost limit reached ($${totals.cost.toFixed(4)} / $${budget.maxTotalCost})`
      : budget.maxWakes !== undefined && totals.wakes >= budget.maxWakes
        ? `wake limit reached (${totals.wakes} / ${budget.maxWakes})`
        : undefined
  const agents = stats.agents
    .filter((a) => a.totalTokens > 0)
    .map((a) => ({ ...a, ...labelAgent(a.agentId, teams) }))
    .sort((a, b) => b.totalTokens - a.totalTokens)
  return { totals, agents, budget, ...(exceeded ? { exceeded } : {}) }
}

function labelAgent(agentId: string, teams: PeerTeamDTO[]): { label: string; kind: PeerAgentStatsDTO['kind'] } {
  for (const team of teams) {
    const member = team.members.find((m) => agentId === `${team.label}/${m.name}`)
    if (member) return { label: member.name, kind: 'member' }
    if (agentId === team.creatorSessionId) return { label: chatTitle(agentId) ?? `${team.name} lead`, kind: 'lead' }
  }
  return { label: chatTitle(agentId) ?? agentId.slice(0, 12), kind: 'other' }
}

function chatTitle(sessionId: string): string | undefined {
  return getChatStorage()?.findChatBySessionId(sessionId)?.title?.trim() || undefined
}

function typesDTO(settings: PeersSettings): PeersRosterDTO['types'] {
  return Object.entries(settings.types ?? {}).map(([id, t]) => ({
    id,
    title: t.title,
    ...(t.description ? { description: t.description } : {}),
  }))
}

/** A single roster snapshot covers both empty teams and leads with several teams. */
async function roster(sessionId?: string): Promise<PeersRosterDTO> {
  const settings = await peersSettings()
  const types = typesDTO(settings)
  const net = network()
  if (!net) return { available: false, teams: [], stats: null, types }

  const refs = await net.list()
  const byId = new Map(refs.map((ref) => [ref.agentId, ref]))
  const byLabel = new Map<string, PeerTeamDTO>()
  for (const ref of refs) {
    for (const label of ref.labels ?? []) {
      const parsed = parseTeamLabel(label)
      if (!parsed) continue
      const lead = byId.get(parsed.creatorId)
      const creatorSessionId = lead?.sessionId ?? parsed.creatorId
      if (sessionId !== undefined && creatorSessionId !== sessionId) continue
      let team = byLabel.get(label)
      if (!team) {
        const leadChat = getChatStorage()?.findChatBySessionId(creatorSessionId)
        team = {
          label,
          name: parsed.name,
          creatorSessionId,
          leadChatId: leadChat?.id,
          leadStatus: lead?.status,
          members: [],
        }
        byLabel.set(label, team)
      }
      if (ref.agentId !== parsed.creatorId) team.members.push(await toMemberDTO(ref, settings))
    }
  }

  const teams = [...byLabel.values()]
  // Marketplace bundles can lag the app. The old stats() ignores arguments and
  // returns a global budget, so never show it once per team.
  if ('ownedMembers' in net) {
    const stats = await net.stats()
    return { available: true, teams, stats: statsDTO(stats, settings, teams), types }
  }
  await Promise.all(
    teams.map(async (team) => {
      team.stats = statsDTO(await net.stats(team.label), settings, [team])
    }),
  )
  return { available: true, teams, stats: null, types }
}

export function rosterForSession(sessionId: string): Promise<PeersRosterDTO> {
  return roster(sessionId)
}

export function rosterAll(): Promise<PeersRosterDTO> {
  return roster()
}
