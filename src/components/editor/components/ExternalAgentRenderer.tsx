import { ThreadReceipt } from '@/components/logical-project/ThreadReceipt'
import { useContext } from 'react'
import { ProjectThreads } from '@/components/logical-project/project-thread-context'
import { workStateLabel } from '@/lib/coordinator-queries'
import { fileCitationsToText } from '@/lib/file-citation'
import { ChevronRightIcon, MessagesSquare } from 'lucide-react'
import { FormattedMessage, useIntl } from 'react-intl'
import { Trace, TraceDescription, TraceIcon, TraceLine, TraceTitle } from '@/components/ui/trace'
import { useChatPendingInputStore } from '@/stores/chat-pending-input-store'
import { useEditorStore } from '@/stores/editor-store'
import { externalAgentKey, isOnNode, useExternalAgentsStore } from '@/stores/external-agents-store'
import { chatKey, chatRefFromTabId, chatTabId } from '@/lib/chat-ref'
import { ChatApiProvider, useChatNodeId } from '@/lib/chat-api-context'
import { matchExternalAgentRun, parseExternalAgentRun } from '@/hooks/useExternalAgent'
import { useChatDbId } from './chat-db-id-context'
import { AgentChatNavigation } from '@/lib/agent-chat-navigation'
import { openChildChat, useOtherWorkspaceName } from '@/hooks/useChatChildren'
import type { UIMessage } from 'ai'
import type { WorkItem } from '@shared/coordinators'
import type { ActivityStatus } from '@shared/assistant'
import type { ExternalAgentView } from '@shared/external-agent'
import { codingAgentName } from '@/components/assistant/CodingAgentCard'
import { ACTIVITY_STATUS_MESSAGES } from '@/components/assistant/assistant-i18n'
import { ProviderIcon } from './ModelSelectorPanel'
import { antigravityMcpCall, unwrapToolEnvelope } from '@shared/tool-rendering/toolName'
import { ChildPendingInput } from './ChildPendingInput'
import { useModelDisplayName } from '@/lib/provider-queries'

/**
 * Check if a tool part is an external agent run tool.
 */
export function isExternalAgentTool(toolPart: { toolName?: string; name?: string }): boolean {
  const name = toolPart.toolName ?? toolPart.name ?? ''
  return (
    name === 'external_agent_run' ||
    name === 'mcp__external_agent__external_agent_run' ||
    name.endsWith('external_agent_run') ||
    name.endsWith('external_agent_send')
  )
}

export function hasExternalAgentResult(part: {
  toolName?: string
  name?: string
  input?: unknown
  args?: unknown
  output?: unknown
  result?: unknown
}): boolean {
  const raw = (part.input ?? part.args) as Record<string, unknown> | undefined
  const name = unwrapToolEnvelope(part.toolName ?? part.name ?? '', raw ?? {}).toolName
  const helper = /^(?:mcp__external_agent__|external_agent_)?helper_(?:start|continue)$/.test(name)
  return (
    (isExternalAgentTool(part) ||
      (helper &&
        !!findResult(part.result ?? part.output, (obj) =>
          obj.state === 'accepted' && obj.chat ? true : undefined,
        ))) &&
    (part.output !== undefined || part.result !== undefined)
  )
}

/**
 * The child agent a run or send call talks to: the id its output returned, else
 * the `agent_id` a send was given. Undefined when neither says (a Code Mode
 * program's nested call has an empty output).
 */
export function externalAgentIdOf(part: {
  toolName?: string
  name?: string
  input?: unknown
  args?: unknown
  output?: unknown
  result?: unknown
}): string | undefined {
  if (!isExternalAgentTool(part)) return undefined
  const fromOutput = findResult(part.result ?? part.output, (obj) =>
    typeof obj.agent_id === 'string' ? obj.agent_id : undefined,
  )
  if (fromOutput) return fromOutput
  const raw = (part.args ?? part.input) as Record<string, unknown> | undefined
  // MCP dynamic tools wrap the actual args in "arguments".
  const args = (raw?.arguments as Record<string, unknown> | undefined) ?? (raw && antigravityMcpCall(raw)?.input) ?? raw
  return typeof args?.agent_id === 'string' ? args.agent_id : undefined
}

/**
 * Whether an earlier part of the same message already shows this child agent.
 * A reply that sends one child several messages (a correction, a retry after a
 * quota error) still talks to one conversation, so it gets one line.
 */
export function isRepeatExternalAgentLine(parts: readonly unknown[], index: number): boolean {
  const own = externalAgentIdOf(parts[index] as Parameters<typeof externalAgentIdOf>[0])
  if (!own) return false
  return parts
    .slice(0, index)
    .some((part) => externalAgentIdOf(part as Parameters<typeof externalAgentIdOf>[0]) === own)
}

export interface ExternalAgentResultMetadata {
  taskId: string
  agentType: string
  description: string
  childChatId: string
  dbChatId?: number
  status?: string
  agentId?: string
}

/**
 * Check if a user message is an external agent result notification.
 */
export function isExternalAgentResultMessage(text: string): boolean {
  return text.includes('<external-agent-result>')
}

/**
 * Parse external agent result metadata from the notification message.
 */
export function parseExternalAgentResult(text: string): ExternalAgentResultMetadata | null {
  const taskIdMatch = text.match(/<task-id>(.*?)<\/task-id>/)
  const agentTypeMatch = text.match(/<agent-type>(.*?)<\/agent-type>/)
  const descriptionMatch = text.match(/<description>(.*?)<\/description>/)
  const childChatIdMatch = text.match(/<child-chat-id>(.*?)<\/child-chat-id>/)

  if (!taskIdMatch || !agentTypeMatch || !descriptionMatch || !childChatIdMatch) return null

  const dbChatIdMatch = text.match(/<db-chat-id>(\d+)<\/db-chat-id>/)

  return {
    taskId: taskIdMatch[1],
    status: text.match(/<status>(.*?)<\/status>/)?.[1],
    agentId: text.match(/<agent-id>(.*?)<\/agent-id>/)?.[1],
    agentType: agentTypeMatch[1],
    description: descriptionMatch[1],
    childChatId: childChatIdMatch[1],
    dbChatId: dbChatIdMatch ? parseInt(dbChatIdMatch[1], 10) : undefined,
  }
}

/**
 * Extract task_id from the tool output (handles nested adapter formats).
 */
export function extractExternalAgentTaskId(toolPart: { result?: unknown; output?: unknown }): string | undefined {
  return findResult(toolPart.result ?? toolPart.output, (obj) =>
    typeof obj.task_id === 'string' ? obj.task_id : undefined,
  )
}

/** Reads a tool's own answer out of whatever each provider wraps it in. */
export function findResult<T>(raw: unknown, read: (obj: Record<string, unknown>) => T | undefined): T | undefined {
  if (!raw) return undefined

  const tryParse = (value: unknown): Record<string, unknown> | null => {
    if (!value) return null
    if (typeof value === 'string') {
      try {
        return JSON.parse(value) as Record<string, unknown>
      } catch {
        return null
      }
    }
    if (typeof value === 'object' && value !== null) {
      return value as Record<string, unknown>
    }
    return null
  }

  const dig = (obj: Record<string, unknown>, depth: number): T | undefined => {
    if (depth > 5) return undefined
    const result = read(obj)
    if (result !== undefined) return result

    for (const key of ['result', 'output', 'response', 'content', 'text'] as const) {
      const value = obj[key]
      if (typeof value === 'string') {
        const inner = tryParse(value)
        if (inner) {
          const found = dig(inner, depth + 1)
          if (found) return found
        }
        continue
      }

      if (Array.isArray(value)) {
        for (const item of value) {
          if (typeof item !== 'object' || item === null) continue
          const found = dig(item as Record<string, unknown>, depth + 1)
          if (found) return found
        }
        continue
      }

      if (typeof value === 'object' && value !== null) {
        const found = dig(value as Record<string, unknown>, depth + 1)
        if (found) return found
      }
    }

    return undefined
  }

  const parsed = tryParse(raw)
  return parsed ? dig(parsed, 0) : undefined
}

type AgentCardProps = {
  toolPart: { args?: Record<string, unknown>; input?: Record<string, unknown>; result?: unknown; output?: unknown }
  notificationInfo?: ExternalAgentResultMetadata
}

// Dispatch receipts can describe a batch. Only accepted chats still present
// in this Coordinator are navigable, never a guessed agent id.
export function threadReceipts(output: unknown, items: readonly WorkItem[]) {
  return findResult(output, (obj) => {
    const runs: unknown[] = Array.isArray(obj.runs) ? obj.runs : [obj]
    // A cancelled form already has a trace. No agent was started.
    if (
      runs.length &&
      runs.every(
        (run) => run && typeof run === 'object' && 'operationId' in run && 'state' in run && run.state === 'cancelled',
      )
    )
      return []
    const matches = runs.flatMap((run) => {
      if (!run || typeof run !== 'object' || !('state' in run) || run.state !== 'accepted' || !('chat' in run))
        return []
      const ref = run.chat
      if (!ref || typeof ref !== 'object' || !('nodeId' in ref) || typeof ref.nodeId !== 'string' || !('chatId' in ref))
        return []
      const item = items.find((i) => i.chat.chatId === ref.chatId && i.chat.nodeId === ref.nodeId)
      return item ? [{ item, operationId: 'operationId' in run ? run.operationId : undefined }] : []
    })
    return matches.length ? matches : undefined
  })
}

export function ExternalAgentToolRenderer(props: AgentCardProps) {
  const project = useContext(ProjectThreads)
  const intl = useIntl()
  if (project) {
    const items = threadReceipts(props.toolPart.result ?? props.toolPart.output, project.items)?.map((run) => run.item)
    if (items?.length === 0) return null
    if (items && project.openDelivery)
      return (
        <div className="flex w-full min-w-0 max-w-xl flex-col gap-2">
          {items.map((item) => (
            <ThreadReceipt
              key={chatKey(item.chat)}
              item={item}
              machine={project.machines?.find((m) => m.nodeId === item.chat.nodeId)}
              onOpen={() => project.open(item.chat.chatId, item.chat.nodeId)}
            />
          ))}
        </div>
      )
    if (items)
      return (
        <Trace>
          {items.map((item) => (
            <button
              key={chatKey(item.chat)}
              type="button"
              onClick={() =>
                item.chat.nodeId === project.nodeId
                  ? project.open(item.chat.chatId)
                  : project.open(item.chat.chatId, item.chat.nodeId)
              }
            >
              <TraceLine status={item.state === 'working' ? 'running' : item.state === 'failed' ? 'error' : undefined}>
                <TraceIcon>
                  <MessagesSquare className="size-4" />
                </TraceIcon>
                <TraceTitle>{fileCitationsToText(item.title)}</TraceTitle>
                <TraceDescription>{workStateLabel(intl, item.state)}</TraceDescription>
                <TraceIcon>
                  <ChevronRightIcon />
                </TraceIcon>
              </TraceLine>
            </button>
          ))}
        </Trace>
      )
  }
  return <AgentCard {...props} />
}

/** Opens an external agent's conversation; undefined when there is none to open. */
export function useOpenAgentChat({
  live,
  nodeId,
  tabId: targetTabId,
  description,
  providerId,
  dbChatId,
}: {
  /** The agent as its machine reports it now, when it is still listed. */
  live: ExternalAgentView | undefined
  /** The machine the conversation lives on. */
  nodeId: string | undefined
  tabId: string | undefined
  description: string
  providerId: string
  dbChatId?: number
}): (() => void) | undefined {
  const intl = useIntl()
  const setActiveTab = useEditorStore((s) => s.setActiveTab)
  const openChatTab = useEditorStore((s) => s.openChatTab)
  const setTabChatId = useEditorStore((s) => s.setTabChatId)
  const tabExists = useEditorStore((s) => s.tabs.some((t) => t.id === targetTabId))
  const project = useContext(ProjectThreads)
  const reveal = useContext(AgentChatNavigation)
  if (!live && !targetTabId) return undefined
  return () => {
    const target = targetTabId && chatRefFromTabId(targetTabId)
    if (
      project &&
      target &&
      project.items.some(
        (item) => item.chat.chatId === target.chatId && item.chat.nodeId === (target.nodeId ?? project.nodeId),
      )
    ) {
      project.open(target.chatId, target.nodeId)
      return
    }
    // The usual case now that children don't open a tab when they start: open it
    // with the child's own model and mode.
    if (live) {
      void openChildChat(
        {
          childChatId: live.childChatId,
          nodeId,
          title: live.description,
          providerId: live.providerId,
          modelId: live.modelId,
          modeId: live.modeId,
          workspaceId: live.workspaceId,
        },
        reveal,
      )
      return
    }
    if (!targetTabId) return
    let tabId = targetTabId
    if (tabExists) {
      setActiveTab(tabId)
    } else {
      // A conversation reopened from history may already have a session-local tab id.
      const title = intl.formatMessage(
        { id: 'editor.external.tabTitle', defaultMessage: 'Agent: {desc}' },
        { desc: description },
      )
      tabId = openChatTab(targetTabId, title, undefined, providerId, true)
    }
    if (dbChatId !== undefined) setTabChatId(tabId, dbChatId)
    reveal?.(tabId)
  }
}

function AgentCard({ toolPart, notificationInfo }: AgentCardProps) {
  const intl = useIntl()
  const rawArgs = (toolPart.args ?? toolPart.input ?? {}) as Record<string, unknown>
  // MCP dynamic tools wrap actual args in "arguments", direct tools have them at top level
  const args = (rawArgs.arguments as Record<string, unknown>) ?? rawArgs
  const parsed = parseExternalAgentRun({
    ...toolPart,
    type: 'dynamic-tool',
    toolName: 'external_agent_run',
  } as UIMessage['parts'][number])
  const parentChatId = useChatDbId()
  // Agents, their chats and pending input are all reported by the machine this
  // chat lives on, under that machine's ids.
  const nodeId = useChatNodeId()
  const ownId = parsed?.agentId ?? (typeof args.agent_id === 'string' ? args.agent_id : undefined)
  // A call nested in a Code Mode program has an empty output; find its agent by what it asked for.
  const matchedId = useExternalAgentsStore((s) =>
    ownId
      ? undefined
      : matchExternalAgentRun(
          [...s.agents.values()].filter((agent) => isOnNode(agent, nodeId)),
          parentChatId,
          { agentType: args.agent_type, description: args.description },
        ),
  )
  const agentId = ownId ?? matchedId
  const live = useExternalAgentsStore((s) => (agentId ? s.agents.get(externalAgentKey(nodeId, agentId)) : undefined))
  const agentType = live?.providerId ?? parsed?.agentType ?? (args.agent_type as string) ?? 'agent'
  const description = live?.description ?? parsed?.description ?? (args.description as string) ?? ''

  const childId = live?.childChatId ?? parsed?.childChatId
  // An agent started on another machine lives there: its chat id, tab and pending input are that machine's.
  const childNodeId = live?.remote?.nodeId ?? nodeId
  const childKey = childId != null ? chatKey({ nodeId: childNodeId, chatId: childId }) : undefined
  const pending = useChatPendingInputStore((s) => (childKey != null ? s.pendingByChat.get(childKey) : undefined))
  const targetTabId = childId ? chatTabId({ nodeId: childNodeId, chatId: childId }) : notificationInfo?.childChatId
  const handleClick = useOpenAgentChat({
    live,
    nodeId: childNodeId,
    tabId: targetTabId,
    description: notificationInfo?.description ?? description,
    providerId: notificationInfo?.agentType ?? agentType,
    dbChatId: notificationInfo?.dbChatId,
  })

  const waiting = childId != null && !!pending?.length
  const status = waiting ? 'waiting' : activityStatusOf(live?.status ?? notificationInfo?.status)
  const chosenModel = live?.modelId ?? parsed?.model ?? (typeof args.model === 'string' ? args.model : undefined)
  const modelName = useModelDisplayName(agentType, chosenModel, childNodeId)
  const model = chosenModel && chosenModel !== 'default' ? (modelName ?? chosenModel) : undefined
  const workspace = useOtherWorkspaceName(live?.workspaceId)
  const error = live?.status === 'failed' ? live.error : undefined
  const openLabel = intl.formatMessage({ id: 'assistant.coding.openConversation', defaultMessage: 'Open conversation' })

  // The run as a Subagent line: who and what, on which model, and its state;
  // the line opens the child conversation. Whatever the child is blocked on
  // sits under it as Items, like any other question for the person.
  let statusLabel = status && ACTIVITY_STATUS_MESSAGES[status]
  if (waiting) {
    statusLabel = pending.some((item) => item.toolName === 'AskUserQuestion')
      ? { id: 'channel.thread.status.waiting', defaultMessage: 'Needs input' }
      : { id: 'editor.subagent.needsApproval', defaultMessage: 'Needs approval' }
  } else if (status === 'done') {
    statusLabel = { id: 'channel.agentStatus.completed', defaultMessage: 'Completed' }
  }
  const line = (
    <TraceLine status={status === 'running' ? 'running' : status === 'failed' ? 'error' : undefined}>
      <TraceIcon>
        <ProviderIcon id={agentType} size={16} />
      </TraceIcon>
      <TraceTitle>{description || codingAgentName(agentType)}</TraceTitle>
      <TraceDescription className="min-w-0 shrink truncate phone:hidden">
        {[
          codingAgentName(agentType),
          model,
          live?.remote ? `${live.remote.machine} · ${live.remote.workspace}` : workspace,
        ]
          .filter(Boolean)
          .join(' · ')}
      </TraceDescription>
      {statusLabel && (
        <TraceDescription className={status === 'waiting' ? 'text-status-warn' : undefined}>
          <FormattedMessage {...statusLabel} />
        </TraceDescription>
      )}
      {handleClick && (
        <TraceIcon>
          <ChevronRightIcon />
        </TraceIcon>
      )}
    </TraceLine>
  )

  return (
    <div className="flex min-w-0 flex-col gap-2">
      <Trace>
        {handleClick ? (
          <button type="button" onClick={handleClick} aria-label={openLabel} title={openLabel}>
            {line}
          </button>
        ) : (
          line
        )}
      </Trace>
      {error && <div className="line-clamp-2 pl-6 text-xs text-status-error">{error}</div>}
      {waiting && handleClick ? (
        <ChatApiProvider nodeId={childNodeId}>
          <ChildPendingInput childChatId={childId} pending={pending} onOpen={handleClick} />
        </ChatApiProvider>
      ) : null}
    </div>
  )
}

/** The child's turn state in the assistant's vocabulary, so both cards read the same. */
function activityStatusOf(status: string | undefined): ActivityStatus | null {
  switch (status) {
    case 'queued':
    case 'running':
      return 'running'
    case 'completed':
      return 'done'
    case 'failed':
      return 'failed'
    case 'cancelled':
    case 'interrupted':
      return 'stopped'
    default:
      return null
  }
}
