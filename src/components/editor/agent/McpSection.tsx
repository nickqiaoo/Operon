import { useEffect, useMemo, useState } from 'react'
import { AlertTriangle, ChevronRight, Loader2, Power, PowerOff, RefreshCw } from 'lucide-react'
import { FormattedMessage, useIntl } from 'react-intl'
import { cn } from '@/lib/utils'
import { McpIcon } from '@/components/icons/McpIcon'

import * as agent from './agentControl'
import { INDENT, ROW, ROWS, Section } from './session-panel-parts'
import type { McpServerDTO, McpToolDTO } from './agentControl'
import { useChatRef } from '@/lib/chat-api-context'
import { IconButton } from '@/components/ui/icon-button'
import { type Resource, StateRow } from './section-state'

// `agentControl` answers this when the chat has no runtime session yet — every
// section would show the same error, so we swap the whole body for one message.

export function isMcpProblem(server: McpServerDTO): boolean {
  return server.status === 'failed' || server.status === 'needs-auth' || server.status === 'needs-client-registration'
}

// ── MCP ──────────────────────────────────────────────────────────────────────
// Broken servers sort to the top — with a dozen connected ones you shouldn't
// have to hunt for the one that isn't.
const NO_SERVERS: McpServerDTO[] = []
const MCP_RANK: Record<McpServerDTO['status'], number> = {
  failed: 0,
  'needs-auth': 1,
  'needs-client-registration': 2,
  pending: 3,
  connected: 4,
  disabled: 5,
  cancelled: 6,
  configured: 4,
}

export function McpSection({
  chatId,
  res,
  emptyText,
  canReconnect,
  canToggle,
}: {
  emptyText: React.ReactNode
  chatId: number
  res: Resource<{ servers: McpServerDTO[] }>
  canReconnect: boolean
  canToggle: boolean
}) {
  // The session runs on the machine this tab's chat lives on.
  const chat = useChatRef(chatId) ?? { chatId }
  const [expanded, setExpanded] = useState(true)
  const [busyServer, setBusyServer] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const servers = res.data?.servers ?? NO_SERVERS
  const sorted = useMemo(
    () => [...servers].sort((a, b) => MCP_RANK[a.status] - MCP_RANK[b.status] || a.name.localeCompare(b.name)),
    [servers],
  )
  const problems = servers.filter(isMcpProblem).length

  const runAction = async (name: string, action: () => Promise<unknown>) => {
    setBusyServer(name)
    setActionError(null)
    try {
      await action()
      res.reload()
    } catch (error) {
      setActionError(error instanceof Error ? error.message : String(error))
    } finally {
      setBusyServer(null)
    }
  }

  return (
    <Section
      icon={McpIcon}
      title={<FormattedMessage id="editor.session.mcp" defaultMessage="MCP servers" />}
      counts={{ total: servers.length, problems }}
      expanded={expanded}
      onToggle={() => setExpanded((v) => !v)}
    >
      <StateRow res={res} empty={servers.length === 0} emptyText={emptyText} />
      {actionError ? (
        <div className={cn(INDENT, 'flex items-start gap-2 py-2 text-[11px] text-destructive')}>
          <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
          <span className="break-words">{actionError}</span>
        </div>
      ) : null}
      <div className={ROWS}>
        {sorted.map((s) => (
          <McpRow
            key={s.name}
            chatId={chatId}
            server={s}
            busy={busyServer === s.name}
            canReconnect={canReconnect}
            canToggle={canToggle}
            onReconnect={() => void runAction(s.name, () => agent.mcpReconnect(chat, s.name))}
            onToggle={(enabled) => void runAction(s.name, () => agent.mcpToggle(chat, s.name, enabled))}
          />
        ))}
      </div>
    </Section>
  )
}

/** Message id per status. Only shown for statuses that need you to do something —
 *  `connected` never renders, but it stays in the map so the record is exhaustive. */
const MCP_STATUS_LABEL: Record<McpServerDTO['status'], { id: string; defaultMessage: string }> = {
  connected: { id: 'editor.session.mcpStatus.connected', defaultMessage: 'Connected' },
  'needs-auth': { id: 'editor.session.mcpStatus.needsAuth', defaultMessage: 'Needs auth' },
  'needs-client-registration': {
    id: 'editor.session.mcpStatus.needsRegistration',
    defaultMessage: 'Needs registration',
  },
  failed: { id: 'editor.session.mcpStatus.failed', defaultMessage: 'Failed' },
  pending: { id: 'editor.session.mcpStatus.pending', defaultMessage: 'Connecting' },
  disabled: { id: 'editor.session.mcpStatus.disabled', defaultMessage: 'Disabled' },
  cancelled: { id: 'editor.session.mcpStatus.cancelled', defaultMessage: 'Cancelled' },
  configured: { id: 'editor.session.mcpStatus.configured', defaultMessage: 'Configured' },
}

/**
 * A server's tools, fetched the first time you open the row.
 *
 * Not part of `mcp.list`: listing tools is a round trip to each server, and the panel
 * polls its list every few seconds — paying for six servers' tool lists on every tick,
 * to render something nobody has asked to see, is the kind of cost that makes a panel
 * feel heavy. Asked for once, then kept.
 */
function useMcpTools(chatId: number, name: string, enabled: boolean) {
  // The session runs on the machine this tab's chat lives on.
  const chat = useChatRef(chatId)
  const [tools, setTools] = useState<McpToolDTO[] | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!chat || !enabled || tools != null) return
    setError(null)
    let cancelled = false
    agent
      .mcpTools(chat, name)
      .then((r) => !cancelled && setTools(r.tools))
      .catch((e: unknown) => !cancelled && setError(e instanceof Error ? e.message : String(e)))
    return () => {
      cancelled = true
    }
  }, [chat, name, enabled, tools])

  return { tools, error }
}

function McpRow({
  chatId,
  server,
  busy,
  canReconnect,
  canToggle,
  onReconnect,
  onToggle,
}: {
  chatId: number
  server: McpServerDTO
  busy: boolean
  canReconnect: boolean
  canToggle: boolean
  onReconnect: () => void
  onToggle: (enabled: boolean) => void
}) {
  const intl = useIntl()
  const [open, setOpen] = useState(false)
  const { tools, error: toolsError } = useMcpTools(chatId, server.name, open)
  const needsAttention =
    server.status === 'failed' || server.status === 'needs-auth' || server.status === 'needs-client-registration'
  return (
    // `group` so the row's controls can stay hidden until you point at it. Six copies
    // of the same refresh icon down the right edge read as decoration, not as buttons,
    // and they made every row look busy while nothing was happening.
    <div className={cn(ROW, 'group -mx-1 rounded px-1 hover:bg-secondary-hover')}>
      <div className="flex h-5 items-center gap-2">
        {/* No status dot: a server that needs you already says so in words on the
            right, and a healthy one needs no mark at all. */}
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          disabled={server.status !== 'connected'}
          className="flex min-w-0 flex-1 items-center gap-2 text-left disabled:cursor-default"
        >
          <span className="min-w-0 truncate">{server.name}</span>
          {server.transport && <span className="shrink-0 text-[11px] text-muted-foreground">{server.transport}</span>}
          {server.status === 'connected' && (
            <ChevronRight
              className={cn(
                'h-3 w-3 shrink-0 text-muted-foreground/70 transition-[transform,opacity]',
                open ? 'rotate-90 opacity-100' : 'opacity-0 group-hover:opacity-100',
              )}
            />
          )}
        </button>
        {/* "Connected" six times over is noise; a status only earns words when it
            is one you have to do something about. */}
        {server.status !== 'connected' && (
          <span className={cn('shrink-0 text-[11px]', needsAttention ? 'text-status-error' : 'text-muted-foreground')}>
            <FormattedMessage {...MCP_STATUS_LABEL[server.status]} />
          </span>
        )}
        {busy ? (
          <Loader2 className="h-3 w-3 shrink-0 animate-spin text-muted-foreground" />
        ) : (
          <span className="flex shrink-0 items-center opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
            {canReconnect ? (
              <IconButton
                onClick={onReconnect}
                disabled={server.status === 'disabled' || server.status === 'pending'}
                label={intl.formatMessage(
                  { id: 'editor.session.reconnect', defaultMessage: 'Reconnect {name}' },
                  { name: server.name },
                )}
              >
                <RefreshCw className="h-3 w-3" />
              </IconButton>
            ) : null}
            {canToggle ? (
              server.status === 'disabled' ? (
                <IconButton
                  onClick={() => onToggle(true)}
                  label={intl.formatMessage(
                    { id: 'editor.session.enable', defaultMessage: 'Enable {name}' },
                    { name: server.name },
                  )}
                >
                  <Power className="h-3 w-3" />
                </IconButton>
              ) : (
                <IconButton
                  onClick={() => onToggle(false)}
                  label={intl.formatMessage(
                    { id: 'editor.session.disable', defaultMessage: 'Disable {name}' },
                    { name: server.name },
                  )}
                >
                  <PowerOff className="h-3 w-3" />
                </IconButton>
              )
            ) : null}
          </span>
        )}
      </div>
      {server.error && <div className="pb-1 pl-3.5 text-[11px] text-status-error break-words">{server.error}</div>}
      {open && (
        <div className="pb-1 pl-3.5">
          {toolsError ? (
            <div className="py-0.5 text-[11px] text-status-error">{toolsError}</div>
          ) : tools == null ? (
            <div className="flex items-center gap-1.5 py-0.5 text-[11px] text-muted-foreground">
              <Loader2 className="h-3 w-3 animate-spin" />{' '}
              <FormattedMessage id="editor.session.loadingTools" defaultMessage="Loading tools…" />
            </div>
          ) : tools.length === 0 ? (
            <div className="py-0.5 text-[11px] text-muted-foreground">
              <FormattedMessage id="editor.session.noTools" defaultMessage="No tools." />
            </div>
          ) : (
            tools.map((t) => (
              <div key={t.name} className="flex items-baseline gap-2 py-px" title={t.description}>
                <span className="min-w-0 truncate text-xs text-foreground/70">{t.name}</span>
                {t.description && (
                  <span className="min-w-0 flex-1 truncate text-[11px] text-muted-foreground">{t.description}</span>
                )}
              </div>
            ))
          )}
        </div>
      )}
    </div>
  )
}
