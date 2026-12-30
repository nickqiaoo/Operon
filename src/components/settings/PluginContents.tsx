import { useState, type ReactNode } from 'react'
import { FormattedMessage, useIntl } from 'react-intl'
import { AlertTriangle, Check, ChevronRight, KeyRound, Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { MarkdownRenderer } from '@/components/ui/markdown-renderer'
import { usePluginMcpTools, usePluginSkillContent, type SkillOrigin } from '@/lib/plugin-queries'
import type { OperonMarketplaceMcpServerDTO, OperonMcpToolDTO, OperonPluginMcpServerDTO } from '@/types/plugin'
import { StatusBadge } from '@/components/ui/status-badge'
import { PluginLogo } from './PluginLogo'
import { EmptyLine } from './PluginDetail'

// One MCP server row. `ownControls` (plugins with several servers) adds its own switch and Connect;
// a plugin's only server leaves both to the page header and the sign-in card. Clicking the row opens
// a dialog with the server's tools (lazy-fetched by connecting — only openable once authorized,
// since tools/list needs a session).
export function McpServerRow({
  pluginId,
  server,
  logoUrl,
  brand,
  pluginEnabled,
  ownControls,
  busy,
  connecting,
  onConnect,
  onCancelConnect,
  onDisconnect,
  onToggleEnabled,
}: {
  pluginId: string
  server: OperonPluginMcpServerDTO
  logoUrl?: string
  brand?: string
  pluginEnabled: boolean
  ownControls: boolean
  busy: string | null
  connecting: string | null
  onConnect: () => void
  onCancelConnect: () => void
  onDisconnect: () => void
  onToggleEnabled: (enabled: boolean) => void
}) {
  const intl = useIntl()
  const [open, setOpen] = useState(false)
  const needsAuth = server.requiresAuth && !server.authenticated
  const canOpen = !needsAuth
  const toolsQuery = usePluginMcpTools(pluginId, server.name, { enabled: open })
  const tools = toolsQuery.data ?? null
  const loading = toolsQuery.isFetching && tools == null
  const error = toolsQuery.error?.message ?? null
  const openDialog = () => setOpen(true)

  const meta =
    server.transport === 'http'
      ? intl.formatMessage({ id: 'settings.plugins.mcp.remote', defaultMessage: 'Remote (HTTP)' })
      : intl.formatMessage({ id: 'settings.plugins.mcp.local', defaultMessage: 'Local (stdio)' })
  const write = (tools ?? []).filter((t) => t.write)
  const read = (tools ?? []).filter((t) => !t.write)

  const identity = (
    <>
      <PluginLogo url={logoUrl} name={server.name} color={brand} size="md" />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <span className="truncate text-sm font-medium">{server.name}</span>
          {server.requiresAuth && server.authenticated && (
            <span className="inline-flex items-center gap-0.5 text-[11px] font-medium text-status-ok">
              <Check className="h-3 w-3" />{' '}
              <FormattedMessage id="settings.plugins.mcp.connected" defaultMessage="Connected" />
            </span>
          )}
          {needsAuth && (
            <span className="shrink-0 text-[11px] text-muted-foreground">
              <FormattedMessage id="settings.plugins.mcp.notConnected" defaultMessage="Not connected" />
            </span>
          )}
        </div>
        <div className="text-xs text-muted-foreground">{meta}</div>
      </div>
    </>
  )

  return (
    <div className="flex items-center gap-3 py-3">
      {canOpen ? (
        <button
          type="button"
          onClick={openDialog}
          className="group -mx-2 flex min-w-0 flex-1 items-center gap-3 rounded-lg px-2 py-1 text-left transition-colors hover:bg-row-hover"
        >
          {identity}
          <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground/70 transition-colors group-hover:text-foreground" />
        </button>
      ) : (
        <div className="flex min-w-0 flex-1 items-center gap-3">{identity}</div>
      )}
      <div className="flex shrink-0 items-center gap-2">
        {needsAuth &&
          ownControls &&
          (connecting === server.name ? (
            <Button size="sm" variant="ghost" className="h-8 gap-1.5 text-xs" onClick={onCancelConnect}>
              <Loader2 className="h-3.5 w-3.5 animate-spin" />{' '}
              <FormattedMessage id="settings.plugins.cancel" defaultMessage="Cancel" />
            </Button>
          ) : (
            <Button
              size="sm"
              variant="secondary"
              className="h-8 gap-1.5"
              disabled={connecting !== null || !pluginEnabled || !server.enabled}
              onClick={onConnect}
            >
              <KeyRound className="h-3.5 w-3.5" />{' '}
              <FormattedMessage id="settings.plugins.connect" defaultMessage="Connect" />
            </Button>
          ))}
        {server.requiresAuth && server.authenticated && (
          <Button
            size="sm"
            variant="ghost"
            className="h-7 text-xs text-muted-foreground"
            disabled={busy !== null}
            onClick={onDisconnect}
          >
            <FormattedMessage id="settings.plugins.disconnect" defaultMessage="Disconnect" />
          </Button>
        )}
        {ownControls && (
          <Switch
            aria-label={server.name}
            checked={server.enabled}
            disabled={busy !== null || !pluginEnabled}
            onCheckedChange={onToggleEnabled}
          />
        )}
      </div>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="flex max-h-[85vh] flex-col gap-0 overflow-hidden p-0 sm:max-w-2xl">
          <DialogHeader className="space-y-0 border-b border-border/40 p-5 text-left">
            <div className="flex items-center gap-3">
              <PluginLogo url={logoUrl} name={server.name} color={brand} size="lg" />
              <div className="min-w-0">
                <DialogTitle>
                  {server.name}{' '}
                  <span className="font-normal text-muted-foreground">
                    <FormattedMessage id="settings.plugins.mcp.serverLabel" defaultMessage="MCP server" />
                  </span>
                </DialogTitle>
                <DialogDescription className="text-xs">
                  {meta}
                  {tools ? (
                    <FormattedMessage
                      id="settings.plugins.mcp.toolCounts"
                      defaultMessage=" · {total} tools ({write} write, {read} read)"
                      values={{ total: tools.length, write: write.length, read: read.length }}
                    />
                  ) : (
                    ''
                  )}
                </DialogDescription>
              </div>
            </div>
          </DialogHeader>
          <div className="overflow-auto p-5">
            {loading ? (
              <div className="flex items-center gap-2 text-sm text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin" />{' '}
                <FormattedMessage id="settings.plugins.mcp.loadingTools" defaultMessage="Loading tools…" />
              </div>
            ) : error ? (
              <div className="flex items-start gap-2 text-xs text-destructive">
                <AlertTriangle className="h-3.5 w-3.5 mt-0.5 shrink-0" /> {error}
              </div>
            ) : tools && tools.length > 0 ? (
              <div className="space-y-5">
                {write.length > 0 && (
                  <ToolGroup
                    title={<FormattedMessage id="settings.plugins.mcp.toolsWrite" defaultMessage="Write" />}
                    tools={write}
                  />
                )}
                {read.length > 0 && (
                  <ToolGroup
                    title={<FormattedMessage id="settings.plugins.mcp.toolsRead" defaultMessage="Read" />}
                    tools={read}
                  />
                )}
              </div>
            ) : (
              <EmptyLine>
                <FormattedMessage id="settings.plugins.mcp.noTools" defaultMessage="No tools reported." />
              </EmptyLine>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  )
}

function ToolGroup({ title, tools }: { title: ReactNode; tools: OperonMcpToolDTO[] }) {
  return (
    <div className="space-y-2.5">
      <div className="text-xs font-semibold text-muted-foreground">
        {title} <span className="text-muted-foreground">{tools.length}</span>
      </div>
      <div className="space-y-3">
        {tools.map((t) => (
          <div key={t.name} className="grid grid-cols-1 gap-x-4 gap-y-1 sm:grid-cols-[minmax(0,12rem)_1fr]">
            <code className="text-xs text-foreground/80">{t.name}</code>
            {t.description && <span className="text-xs leading-relaxed text-muted-foreground">{t.description}</span>}
          </div>
        ))}
      </div>
    </div>
  )
}

// A read-only MCP server row for a not-yet-installed plugin: its tools can't be listed until the
// plugin is installed (and any OAuth server authorized), so this just previews name/transport/auth.
export function MarketMcpRow({
  server,
  logoUrl,
  brand,
}: {
  server: OperonMarketplaceMcpServerDTO
  logoUrl?: string
  brand?: string
}) {
  const intl = useIntl()
  const meta =
    server.transport === 'http'
      ? intl.formatMessage({ id: 'settings.plugins.mcp.remote', defaultMessage: 'Remote (HTTP)' })
      : intl.formatMessage({ id: 'settings.plugins.mcp.local', defaultMessage: 'Local (stdio)' })
  return (
    <div className="flex items-center gap-3 py-3">
      <PluginLogo url={logoUrl} name={server.name} color={brand} size="md" />
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm font-medium">{server.name}</div>
        <div className="text-xs text-muted-foreground">{meta}</div>
      </div>
      {server.requiresAuth && (
        <StatusBadge tone="warn">
          <KeyRound />
          <FormattedMessage id="settings.plugins.requiresSignIn" defaultMessage="Requires sign-in" />
        </StatusBadge>
      )}
    </div>
  )
}

// One skill row: clicking opens a dialog rendering its SKILL.md, read from an installed plugin's
// store or a marketplace entry's cached repo (`origin`).
export function SkillRow({
  skill,
  logoUrl,
  brand,
  conflict = false,
  origin,
}: {
  skill: string
  logoUrl?: string
  brand?: string
  /** Another skill already owns this name, so agents don't see this one. */
  conflict?: boolean
  origin: SkillOrigin
}) {
  const [open, setOpen] = useState(false)
  const contentQuery = usePluginSkillContent(origin, skill, { enabled: open })
  const content = contentQuery.data ?? null
  const loading = contentQuery.isFetching && content == null
  const error = contentQuery.error?.message ?? null
  const openDialog = () => setOpen(true)

  return (
    <>
      <button
        type="button"
        onClick={openDialog}
        className="group -mx-2 flex w-[calc(100%+1rem)] items-center gap-3 rounded-lg px-2 py-2.5 text-left transition-colors hover:bg-row-hover"
      >
        <PluginLogo url={logoUrl} name={skill} color={brand} size="md" />
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-medium">{skill}</div>
          {conflict && (
            <div className="mt-0.5 flex items-center gap-1 text-xs text-status-warn">
              <AlertTriangle className="h-3 w-3 shrink-0" />
              <FormattedMessage
                id="settings.plugins.skillConflict"
                defaultMessage="Conflicts with an existing skill — not synced"
              />
            </div>
          )}
        </div>
        <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground/70 transition-colors group-hover:text-foreground" />
      </button>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          aria-describedby={undefined}
          className="flex max-h-[85vh] flex-col gap-0 overflow-hidden p-0 sm:max-w-2xl"
        >
          <DialogHeader className="space-y-0 border-b border-border/40 p-5 text-left">
            <div className="flex items-center gap-3">
              <PluginLogo url={logoUrl} name={skill} color={brand} size="lg" />
              <DialogTitle>
                {skill}{' '}
                <span className="font-normal text-muted-foreground">
                  <FormattedMessage id="settings.plugins.skillLabel" defaultMessage="Skill" />
                </span>
              </DialogTitle>
            </div>
          </DialogHeader>
          <div className="overflow-auto p-5">
            {loading ? (
              <div className="flex items-center gap-2 text-sm text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin" />{' '}
                <FormattedMessage id="settings.plugins.loading" defaultMessage="Loading…" />
              </div>
            ) : error ? (
              <div className="flex items-start gap-2 text-xs text-destructive">
                <AlertTriangle className="h-3.5 w-3.5 mt-0.5 shrink-0" /> {error}
              </div>
            ) : content ? (
              <MarkdownRenderer content={content} className="text-sm" />
            ) : (
              <EmptyLine>
                <FormattedMessage id="settings.plugins.emptySkill" defaultMessage="Empty skill." />
              </EmptyLine>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </>
  )
}
