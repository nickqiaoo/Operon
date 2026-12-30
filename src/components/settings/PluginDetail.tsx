import { useChatApi } from '@/lib/chat-api-context'
import { useCallback, useEffect, useRef, type CSSProperties, type ReactNode } from 'react'
import { useQueryClient, useMutation } from '@tanstack/react-query'
import { FormattedMessage, useIntl } from 'react-intl'
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Download,
  ExternalLink,
  KeyRound,
  Loader2,
  RefreshCw,
  Trash2,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { AppSettings } from '@/components/mcp-apps/AppSettings'
import { Switch } from '@/components/ui/switch'
import { usePageVisible } from '@/lib/page-visibility'
import { invalidatePluginInfo, useMarketplacePluginInfo, usePluginInfo } from '@/lib/plugin-queries'
import { openExternalUrl } from '@/lib/open-external'
import type { OperonPluginDTO } from '@/types/plugin'
import { APP_EXTENSION_SOURCE_PREFIX, type MarketEntryView } from './plugin-market'
import { PluginLogo } from './PluginLogo'
import { MarketMcpRow, McpServerRow, SkillRow } from './PluginContents'
import { unwrap } from '@/lib/unwrap'
import { useKeyedAction } from '@/hooks/useKeyedAction'

/** The framework's local callback server catches the redirect; ask until the tokens land. */
async function waitForSignIn(
  api: ReturnType<typeof useChatApi>,
  pluginId: string,
  server: string,
  signal: AbortSignal,
): Promise<'connected' | 'incomplete' | 'timeout' | 'cancelled'> {
  const deadline = Date.now() + 3 * 60 * 1000
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 2000))
    if (signal.aborted) return 'cancelled'
    const status = await api.pluginsMcpAuthStatus(pluginId)
    if (signal.aborted) return 'cancelled'
    const found = status.servers?.find((entry) => entry.server === server)
    if (found?.authenticated) return 'connected'
    // Flow ended without success (browser closed / denied / errored).
    if (found && !found.pending) return 'incomplete'
  }
  return 'timeout'
}

// ── Plugin detail (unified: installed + marketplace) ─────────────────────────
export function PluginDetail({
  id,
  marketView,
  installed,
  logo,
  installing,
  installError,
  onInstall,
  onUpdate,
  onOpenApp,
  onChanged,
  onBack,
}: {
  id: string
  marketView: MarketEntryView | null
  installed: OperonPluginDTO[]
  logo?: { logoUrl?: string; brandColor?: string }
  installing: boolean
  installError: string | null
  onInstall?: () => void
  onUpdate?: () => void
  onOpenApp?: () => void
  onChanged: () => Promise<void> | void
  onBack: () => void
}) {
  const api = useChatApi()
  const queryClient = useQueryClient()
  const intl = useIntl()
  const installedPlugin = installed.find((p) => p.id === id) ?? null
  const isInstalled = installedPlugin !== null

  const visible = usePageVisible()
  const infoQuery = usePluginInfo(id, visible && isInstalled)
  const info = isInstalled ? (infoQuery.data ?? null) : null
  const infoLoading = isInstalled && infoQuery.isFetching

  // Not-installed: the full detail (example prompts / MCP servers / skills / developer) read straight
  // from the cached marketplace repo, so a plugin can be inspected before installing.
  const rawMarketSource = marketView?.entry.source
  const marketSource = rawMarketSource?.startsWith(APP_EXTENSION_SOURCE_PREFIX) ? undefined : rawMarketSource
  const marketInfoQuery = useMarketplacePluginInfo(marketSource, visible && !isInstalled)
  const marketInfo = !isInstalled && marketSource ? (marketInfoQuery.data ?? null) : null
  const marketInfoLoading = !isInstalled && !!marketSource && marketInfoQuery.isPending

  const loadInfo = useCallback(async () => {
    if (isInstalled) await invalidatePluginInfo(id, queryClient)
  }, [id, isInstalled, queryClient])

  const { busy, error: actionError, run: start } = useKeyedAction()
  const run = (
    key: string,
    change: () => Promise<{ error?: string }>,
    opts?: { reloadInfo?: boolean; back?: boolean },
  ) =>
    start(
      key,
      async () => {
        unwrap(await change())
        await onChanged()
        if (opts?.reloadInfo) await loadInfo()
      },
      opts?.back ? onBack : undefined,
    )

  // ── MCP OAuth: open the provider login in the browser, then poll until authorized ──
  const signIn = useRef<AbortController>(null)
  useEffect(() => () => signIn.current?.abort(), [])

  const connection = useMutation({
    mutationFn: async (server: string) => {
      const attempt = new AbortController()
      signIn.current = attempt
      const res = unwrap(await api.pluginsMcpAuthBegin(id, server))
      if (attempt.signal.aborted) return
      if (!res.alreadyAuthorized) {
        if (res.authorizationUrl) openExternalUrl(res.authorizationUrl)
        const result = await waitForSignIn(api, id, server, attempt.signal)
        if (result === 'cancelled') return
        if (result === 'incomplete')
          throw new Error(
            intl.formatMessage({
              id: 'settings.plugins.auth.incomplete',
              defaultMessage: "Sign-in didn't complete. Try Connect again.",
            }),
          )
        if (result === 'timeout')
          throw new Error(
            intl.formatMessage({
              id: 'settings.plugins.auth.timeout',
              defaultMessage: 'Sign-in timed out. Try Connect again.',
            }),
          )
      }
      await loadInfo()
    },
  })
  const connecting = connection.isPending ? connection.variables : null
  const connectError = connection.error?.message
  const connectServer = (server: string) => connection.mutate(server)

  const cancelConnect = (server: string) => {
    signIn.current?.abort()
    // Back to the Connect button now; the attempt itself ends at its next check.
    connection.reset()
    void api.pluginsMcpAuthCancel(id, server)
  }

  const logoUrl = logo?.logoUrl ?? info?.logo ?? installedPlugin?.logo
  const name = marketView?.name ?? info?.displayName ?? installedPlugin?.displayName ?? id
  const tagline = marketView?.description ?? info?.tagline
  const description = info?.description ?? marketInfo?.description
  const version = installedPlugin?.version ?? info?.version ?? marketInfo?.version ?? marketView?.entry.version
  const brand = logo?.brandColor ?? info?.brandColor ?? marketInfo?.brandColor
  const homepage = marketView?.entry.homepage ?? info?.homepage
  const website = info?.website ?? homepage ?? marketInfo?.website
  const privacy = info?.privacyPolicy ?? marketInfo?.privacyPolicy
  const category =
    info?.category ??
    marketInfo?.category ??
    (marketView && marketView.category !== 'Other' ? marketView.category : undefined)
  const developer = info?.developer ?? marketInfo?.developer
  const examplePrompts = info?.examplePrompts ?? marketInfo?.examplePrompts ?? []
  const connectorBlocked =
    marketView?.entry.connectorSupport !== undefined && marketView.entry.connectorSupport !== 'supported'
  // Most plugins bring one MCP server: the plugin's own switch and the sign-in card below stand for
  // it. Only with several does each row get its own switch and Connect.
  const soleServer = info?.mcpServers.length === 1 ? info.mcpServers[0] : undefined
  const serverToConnect =
    installedPlugin?.enabled && soleServer?.requiresAuth && !soleServer.authenticated ? soleServer : undefined
  const blockedInstalledApps = (info?.apps ?? []).filter((app) => app.required && app.support !== 'supported')

  return (
    <div className="space-y-8">
      <button
        type="button"
        data-testid="plugin-detail-back"
        onClick={onBack}
        className="inline-flex items-center gap-1.5 text-sm text-muted-foreground transition-colors hover:text-foreground"
      >
        <ArrowLeft className="h-4 w-4" /> <FormattedMessage id="settings.plugins.back" defaultMessage="Back" />
      </button>

      {/* Header */}
      <div className="flex items-start gap-4">
        <PluginLogo url={logoUrl} name={name} color={brand} size="xl" />
        <div className="min-w-0 flex-1 pt-0.5">
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
            <h2 className="text-xl font-semibold tracking-tight">{name}</h2>
            {installedPlugin?.builtIn && (
              <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
                <FormattedMessage id="plugins.appExtensions.builtIn" defaultMessage="Built-in" />
              </span>
            )}
          </div>
          {tagline && <p className="mt-1 text-sm text-muted-foreground">{tagline}</p>}
        </div>
        {/* Primary action */}
        {isInstalled ? (
          <div className="flex shrink-0 items-center gap-2.5 pt-1">
            {onUpdate && (
              <Button
                size="sm"
                variant="secondary"
                className="h-8 shrink-0 gap-1.5"
                onClick={onUpdate}
                disabled={installing || busy !== null}
              >
                {installing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
                <FormattedMessage id="settings.extensions.action.update" defaultMessage="Update" />
              </Button>
            )}
            {onOpenApp && (installedPlugin?.enabled ?? false) && (
              <Button size="sm" variant="secondary" className="h-8 shrink-0 gap-1.5" onClick={onOpenApp}>
                <FormattedMessage id="settings.plugins.open" defaultMessage="Open" />
              </Button>
            )}
            {!installedPlugin?.builtIn && (
              <>
                <Switch
                  aria-label={name}
                  checked={installedPlugin?.enabled ?? false}
                  disabled={busy !== null}
                  onCheckedChange={(enabled) => run('enabled', () => api.pluginsSetEnabled(id, enabled))}
                />
                <span className="text-xs text-muted-foreground">
                  {installedPlugin?.enabled ? (
                    <FormattedMessage id="settings.plugins.on" defaultMessage="On" />
                  ) : (
                    <FormattedMessage id="settings.plugins.off" defaultMessage="Off" />
                  )}
                </span>
              </>
            )}
          </div>
        ) : onInstall ? (
          <Button
            size="sm"
            variant="secondary"
            className="h-8 shrink-0 gap-1.5"
            onClick={onInstall}
            disabled={installing || connectorBlocked}
            title={connectorBlocked ? marketView?.entry.connectorReason : undefined}
          >
            {installing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
            <FormattedMessage id="settings.plugins.install" defaultMessage="Install" />
          </Button>
        ) : null}
      </div>

      {/* Brand hero with example prompts — the visual focal point */}
      {examplePrompts.length > 0 && (
        <div className="overflow-hidden rounded-xl p-5 sm:p-8" style={heroBackground(brand)}>
          <div className="mx-auto flex max-w-2xl flex-col gap-2.5">
            {examplePrompts.map((p) => (
              <div
                key={p}
                className="flex items-center gap-3 rounded-lg border border-white/50 bg-background/75 px-4 py-3 shadow-card backdrop-blur-sm dark:border-white/10 dark:bg-background/60"
              >
                <PluginLogo url={logoUrl} name={name} color={brand} size="sm" />
                <span className="shrink-0 text-sm font-semibold" style={brand ? { color: brand } : undefined}>
                  {name}
                </span>
                <span className="flex-1 text-sm text-foreground/90">{p}</span>
                <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-muted/70 text-muted-foreground">
                  <ArrowRight className="h-3.5 w-3.5" />
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {isInstalled && <AppSettings pluginId={id} />}
      {description && <p className="text-sm leading-relaxed text-muted-foreground">{description}</p>}

      {!isInstalled && connectorBlocked && marketView?.entry.connectorReason && (
        <div className="flex items-start gap-3 rounded-xl border border-status-warn/20 bg-status-warn/5 p-4">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-status-warn" />
          <div>
            <div className="text-sm font-medium">
              <FormattedMessage id="settings.plugins.connectorUnavailable" defaultMessage="Connector unavailable" />
            </div>
            <div className="mt-0.5 text-xs text-muted-foreground">{marketView.entry.connectorReason}</div>
          </div>
        </div>
      )}

      {isInstalled &&
        blockedInstalledApps.map((app) => (
          <div
            key={app.alias}
            className="flex items-start gap-3 rounded-xl border border-status-warn/20 bg-status-warn/5 p-4"
          >
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-status-warn" />
            <div>
              <div className="text-sm font-medium">
                <FormattedMessage id="settings.plugins.connectorUnavailable" defaultMessage="Connector unavailable" />
              </div>
              <div className="mt-0.5 text-xs text-muted-foreground">
                {app.reason ??
                  intl.formatMessage({
                    id: 'settings.plugins.connectorUnsupported',
                    defaultMessage: 'This required connector is not supported.',
                  })}
              </div>
            </div>
          </div>
        ))}

      {/* Connect CTA — the plugin's only server needs a sign-in (signing in requires the plugin to be on) */}
      {serverToConnect && (
        <div className="flex items-center gap-3 rounded-xl border border-border/50 bg-muted/20 p-4">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-background text-muted-foreground">
            <KeyRound className="h-4 w-4" />
          </span>
          <div className="min-w-0 flex-1">
            <div className="text-sm font-medium">
              <FormattedMessage id="settings.plugins.connectAccount" defaultMessage="Connect your account" />
            </div>
            <div className="text-xs text-muted-foreground">
              <FormattedMessage
                id="settings.plugins.connectAccountDesc"
                defaultMessage="Sign in to {name} once so every agent can use this plugin."
                values={{ name }}
              />
            </div>
          </div>
          {connecting ? (
            <div className="flex shrink-0 items-center gap-2">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" />
              <span className="text-xs text-muted-foreground">
                <FormattedMessage id="settings.plugins.waiting" defaultMessage="Waiting…" />
              </span>
              <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => cancelConnect(connecting)}>
                <FormattedMessage id="settings.plugins.cancel" defaultMessage="Cancel" />
              </Button>
            </div>
          ) : (
            <Button
              size="sm"
              variant="secondary"
              className="h-8 shrink-0 gap-1.5"
              onClick={() => connectServer(serverToConnect.name)}
            >
              <KeyRound className="h-3.5 w-3.5" />{' '}
              <FormattedMessage id="settings.plugins.connect" defaultMessage="Connect" />
            </Button>
          )}
        </div>
      )}
      {connectError && (
        <div className="flex items-start gap-2 text-xs text-destructive">
          <AlertTriangle className="h-3.5 w-3.5 mt-0.5 shrink-0" /> {connectError}
        </div>
      )}

      {/* Installed-only: MCP servers + skills + info + remove */}
      {isInstalled && (
        <>
          <DetailSection
            title={<FormattedMessage id="settings.plugins.section.mcpServers" defaultMessage="MCP servers" />}
            count={info?.mcpServers.length}
            loading={infoLoading}
          >
            {info && info.mcpServers.length > 0 ? (
              <div className="divide-y divide-border/30">
                {info.mcpServers.map((s) => (
                  <McpServerRow
                    key={s.name}
                    pluginId={id}
                    server={s}
                    logoUrl={logoUrl}
                    brand={brand}
                    pluginEnabled={installedPlugin?.enabled ?? false}
                    ownControls={soleServer === undefined}
                    busy={busy}
                    connecting={connecting}
                    onConnect={() => connectServer(s.name)}
                    onCancelConnect={() => cancelConnect(s.name)}
                    onDisconnect={() =>
                      run(`disconnect:${s.name}`, () => api.pluginsMcpAuthDisconnect(id, s.name), { reloadInfo: true })
                    }
                    onToggleEnabled={(enabled) =>
                      run(`mcp:${s.name}`, () => api.pluginsSetMcpEnabled(id, s.name, enabled), { reloadInfo: true })
                    }
                  />
                ))}
              </div>
            ) : (
              <EmptyLine>
                <FormattedMessage id="settings.plugins.noMcpServers" defaultMessage="No MCP servers." />
              </EmptyLine>
            )}
          </DetailSection>

          <DetailSection
            title={<FormattedMessage id="settings.plugins.section.skills" defaultMessage="Skills" />}
            count={info?.skills.length}
            loading={infoLoading}
          >
            {info && info.skills.length > 0 ? (
              <div className="divide-y divide-border/30">
                {info.skills.map((s) => (
                  <SkillRow
                    key={s}
                    skill={s}
                    logoUrl={logoUrl}
                    brand={brand}
                    conflict={info.skillConflicts?.includes(s) ?? false}
                    origin={{ kind: 'installed', pluginId: id }}
                  />
                ))}
              </div>
            ) : (
              <EmptyLine>
                <FormattedMessage id="settings.plugins.noSkills" defaultMessage="No skills." />
              </EmptyLine>
            )}
          </DetailSection>

          <DetailSection title={<FormattedMessage id="settings.plugins.section.info" defaultMessage="Info" />}>
            <InfoList
              developer={developer}
              category={category}
              version={version}
              website={website}
              privacy={privacy}
              installedAt={info?.installedAt}
            />
          </DetailSection>

          {!installedPlugin?.builtIn && (
            <div className="flex items-center justify-between border-t border-border/40 pt-5">
              <span className="text-xs text-muted-foreground">
                <FormattedMessage
                  id="settings.plugins.removeHint"
                  defaultMessage="Removing uninstalls the plugin for new chat sessions."
                />
              </span>
              <Button
                size="sm"
                variant="ghost"
                className="h-8 gap-1.5 text-xs text-destructive hover:bg-destructive/10 hover:text-destructive"
                disabled={busy !== null}
                onClick={() => run('remove', () => api.pluginsRemove(id), { back: true })}
              >
                {busy === 'remove' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Trash2 className="h-3.5 w-3.5" />
                )}
                <FormattedMessage id="settings.plugins.remove" defaultMessage="Remove" />
              </Button>
            </div>
          )}
        </>
      )}

      {/* Not-installed: preview the plugin's capabilities (read from the cached repo) before installing. */}
      {!isInstalled && (
        <>
          {marketInfoLoading && (
            <div className="flex items-center gap-2 text-muted-foreground text-sm">
              <Loader2 className="h-4 w-4 animate-spin" />{' '}
              <FormattedMessage id="settings.plugins.loading" defaultMessage="Loading…" />
            </div>
          )}

          {marketInfo && marketInfo.mcpServers.length > 0 && (
            <DetailSection
              title={<FormattedMessage id="settings.plugins.section.mcpServers" defaultMessage="MCP servers" />}
              count={marketInfo.mcpServers.length}
            >
              <div className="divide-y divide-border/30">
                {marketInfo.mcpServers.map((s) => (
                  <MarketMcpRow key={s.name} server={s} logoUrl={logo?.logoUrl} brand={brand} />
                ))}
              </div>
            </DetailSection>
          )}

          {marketInfo && marketInfo.skills.length > 0 && marketSource && (
            <DetailSection
              title={<FormattedMessage id="settings.plugins.section.skills" defaultMessage="Skills" />}
              count={marketInfo.skills.length}
            >
              <div className="divide-y divide-border/30">
                {marketInfo.skills.map((s) => (
                  <SkillRow
                    key={s}
                    skill={s}
                    logoUrl={logo?.logoUrl}
                    brand={brand}
                    origin={{ kind: 'marketplace', source: marketSource }}
                  />
                ))}
              </div>
            </DetailSection>
          )}

          {(developer || category || version || website) && (
            <DetailSection title={<FormattedMessage id="settings.plugins.section.info" defaultMessage="Info" />}>
              <InfoList
                developer={developer}
                category={category}
                version={version}
                website={website}
                privacy={privacy}
              />
            </DetailSection>
          )}
        </>
      )}

      {(actionError || installError) && (
        <div className="flex items-start gap-2 text-xs text-destructive">
          <AlertTriangle className="h-3.5 w-3.5 mt-0.5 shrink-0" /> {actionError?.message ?? installError}
        </div>
      )}
    </div>
  )
}

function DetailSection({
  title,
  count,
  loading,
  children,
}: {
  title: ReactNode
  count?: number
  loading?: boolean
  children: ReactNode
}) {
  return (
    <section className="space-y-3">
      <div className="flex items-center gap-2 border-b border-border/40 pb-2">
        <h3 className="text-sm font-semibold">{title}</h3>
        {count !== undefined && <span className="text-sm text-muted-foreground">{count}</span>}
        {loading && <Loader2 className="h-3 w-3 animate-spin text-muted-foreground" />}
      </div>
      {children}
    </section>
  )
}

function InfoList({
  developer,
  category,
  version,
  website,
  privacy,
  installedAt,
}: {
  developer?: string
  category?: string
  version?: string
  website?: string
  privacy?: string
  installedAt?: string
}) {
  const link = (href: string, label: ReactNode) => (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className="inline-flex items-center gap-1 text-foreground hover:text-primary"
    >
      {label} <ExternalLink className="h-3 w-3" />
    </a>
  )
  return (
    <dl className="grid grid-cols-[7rem_1fr] gap-y-2.5 text-sm">
      {developer && (
        <>
          <dt className="text-muted-foreground">
            <FormattedMessage id="settings.plugins.info.developer" defaultMessage="Developer" />
          </dt>
          <dd>{developer}</dd>
        </>
      )}
      {category && (
        <>
          <dt className="text-muted-foreground">
            <FormattedMessage id="settings.plugins.info.category" defaultMessage="Category" />
          </dt>
          <dd>{category}</dd>
        </>
      )}
      {version && (
        <>
          <dt className="text-muted-foreground">
            <FormattedMessage id="settings.plugins.info.version" defaultMessage="Version" />
          </dt>
          <dd>v{version}</dd>
        </>
      )}
      <dt className="text-muted-foreground">
        <FormattedMessage id="settings.plugins.info.scope" defaultMessage="Scope" />
      </dt>
      <dd className="text-muted-foreground">
        <FormattedMessage id="settings.plugins.info.scopeValue" defaultMessage="All agents" />
      </dd>
      {website && (
        <>
          <dt className="text-muted-foreground">
            <FormattedMessage id="settings.plugins.info.website" defaultMessage="Website" />
          </dt>
          <dd>{link(website, prettyHost(website))}</dd>
        </>
      )}
      {privacy && (
        <>
          <dt className="text-muted-foreground">
            <FormattedMessage id="settings.plugins.info.privacy" defaultMessage="Privacy" />
          </dt>
          <dd>
            {link(
              privacy,
              <FormattedMessage id="settings.plugins.info.privacyPolicy" defaultMessage="Privacy policy" />,
            )}
          </dd>
        </>
      )}
      {installedAt && (
        <>
          <dt className="text-muted-foreground">
            <FormattedMessage id="settings.plugins.info.installed" defaultMessage="Installed" />
          </dt>
          <dd>{formatDate(installedAt)}</dd>
        </>
      )}
    </dl>
  )
}

export function EmptyLine({ children }: { children: ReactNode }) {
  return <div className="text-xs text-muted-foreground">{children}</div>
}

// A soft, brand-tinted diagonal wash for the detail hero. Falls back to indigo for a missing/odd color.
function heroBackground(brand?: string): CSSProperties {
  const c = brand && /^#[0-9a-fA-F]{6}$/.test(brand) ? brand : '#6366f1'
  return { backgroundImage: `linear-gradient(120deg, ${c}40 0%, ${c}1f 42%, ${c}0a 100%)` }
}

function prettyHost(url: string): string {
  try {
    return new URL(url).host.replace(/^www\./, '')
  } catch {
    return url
  }
}

function formatDate(iso: string): string {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString()
}
