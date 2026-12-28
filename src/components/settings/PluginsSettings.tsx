import { useChatApi, useChatNodeId } from '@/lib/chat-api-context'
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { FormattedMessage, useIntl } from "react-intl"
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronRight,
  Download,
  ExternalLink,
  KeyRound,
  Loader2,
  RefreshCw,
  Plus,
  Trash2,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { AppSettings } from "@/components/mcp-apps/AppSettings"
import { Switch } from "@/components/ui/switch"
import { Dialog, DialogContent, DialogFooter, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { MarkdownRenderer } from "@/components/ui/markdown-renderer"
import { usePageVisible } from "@/lib/page-visibility"
import {
  appExtensionKeys,
  appExtensionMarket,
  changeAppExtension,
  installedExtensions,
  type AppExtension,
} from "@/lib/app-extension-queries"
import { useLocalAppCatalog } from "@/lib/mcp-app-queries"
import { useNavigationStore } from "@/stores/navigation-store"
import {
  invalidateAfterPluginChange,
  invalidatePluginInfo,
  refreshMarketplace,
  useInstalledPlugins,
  useMarketplace,
  useMarketplaceDetails,
  useMarketplacePluginInfo,
  usePluginInfo,
  usePluginMcpTools,
  usePluginSkillContent,
  type SkillOrigin,
} from "@/lib/plugin-queries"
import { cn } from "@/lib/utils"
import { useAuthedObjectUrl } from "@/hooks/useAuthedObjectUrl"
import { openExternalUrl } from "@/lib/open-external"
import type {
  OperonMarketplaceDetailsDTO,
  OperonMarketplaceEntryDTO,
  OperonMarketplaceMcpServerDTO,
  OperonMcpToolDTO,
  OperonPluginDTO,
  OperonPluginMcpServerDTO,
} from "@/types/plugin"
import { SearchInput } from "@/components/ui/search-input"

/**
 * Session-independent plugin management, styled as an app marketplace (à la the ChatGPT apps
 * gallery). Operon's built-in registries are browsed automatically
 * on open; entries are grouped into Featured + category shelves. Both installed apps and marketplace
 * entries open the SAME detail view — enable/disable, per-MCP toggles, and install all live there.
 * The Add dialog accepts a github / zip / local path source.
 */
const NO_PLUGINS: OperonPluginDTO[] = []
const NO_BROWSE_ERRORS: Array<{ source: string; message: string }> = []

const errorMessage = (e: unknown): string | null => (e == null ? null : e instanceof Error ? e.message : String(e))

export function usePluginCatalog(enabled: boolean) {
  const installedQuery = useInstalledPlugins({ enabled })
  const marketplaceQuery = useMarketplace(enabled)
  const entries = marketplaceQuery.data?.entries ?? null
  const details = useMarketplaceDetails(enabled ? entries : null)
  return { installedQuery, marketplaceQuery, entries, details }
}

export function PluginsSettings({
  selectedId,
  setSelectedId,
  visible,
}: {
  selectedId: string | null
  setSelectedId: (id: string | null) => void
  visible: boolean
}) {
  const api = useChatApi()
  const queryClient = useQueryClient()
  const { installedQuery, marketplaceQuery, entries, details } = usePluginCatalog(visible)
  const nodeId = useChatNodeId()
  const appExtMarketQuery = useQuery({ ...appExtensionMarket(nodeId), enabled: visible, retry: false })
  const installedExtQuery = useQuery({ ...installedExtensions(nodeId), enabled: visible, retry: false })
  const catalog = useLocalAppCatalog(nodeId, visible)
  const installed = installedQuery.data ?? NO_PLUGINS
  const browseErrors = marketplaceQuery.data?.errors ?? NO_BROWSE_ERRORS
  const browsing = marketplaceQuery.isFetching || appExtMarketQuery.isFetching
  const browseError = [
    errorMessage(marketplaceQuery.error),
    appExtMarketQuery.error ? `App marketplace: ${errorMessage(appExtMarketQuery.error)}` : null,
    installedExtQuery.error ? `Installed apps: ${errorMessage(installedExtQuery.error)}` : null,
  ].filter(Boolean).join(" · ") || null
  const [adding, setAdding] = useState(false)
  const [query, setQuery] = useState("")

  // Install / navigation state.
  const [installing, setInstalling] = useState<string | null>(null)
  const [installError, setInstallError] = useState<string | null>(null)
  const sourceSession = useRef(0)
  function changeAdding(open: boolean) {
    sourceSession.current++
    setInstallError(null)
    setAdding(open)
  }

  // Plugins feed skills and MCP servers to every agent: refresh those along with the list.
  const reloadInstalled = useCallback(async () => {
    await Promise.all([
      invalidateAfterPluginChange(queryClient),
      queryClient.invalidateQueries({ queryKey: appExtensionKeys.all }),
    ])
  }, [queryClient])

  const browse = useCallback(() => {
    void Promise.all([
      refreshMarketplace(queryClient),
      queryClient.invalidateQueries({ queryKey: appExtensionKeys.all }),
    ])
  }, [queryClient])

  const install = useCallback(
    async (src: string, key: string, onDone?: () => void) => {
      if (!src) return
      const session = sourceSession.current
      const current = () => key !== "__source__" || session === sourceSession.current
      setInstalling(key)
      setInstallError(null)
      try {
        if (src.startsWith(APP_EXTENSION_SOURCE_PREFIX)) {
          await changeAppExtension(src.slice(APP_EXTENSION_SOURCE_PREFIX.length), "install", nodeId)
        } else {
          const res = await api.pluginsInstall(src)
          if (res.error) throw new Error(res.error)
        }
        if (current()) onDone?.()
        await reloadInstalled()
      } catch (e) {
        if (current()) setInstallError(e instanceof Error ? e.message : String(e))
      } finally {
        setInstalling(null)
      }
    },
    [reloadInstalled, api, nodeId],
  )

  // A marketplace entry is installed when an installed plugin shares its id (install rewrites the
  // source path into the local store, so ids — not sources — are the reliable join key).
  const installedIds = useMemo(() => new Set(installed.map((p) => p.id)), [installed])

  const previousInstalled = useRef(installedIds)
  useEffect(() => {
    if (selectedId && previousInstalled.current.has(selectedId) && !installedIds.has(selectedId)) setSelectedId(null)
    previousInstalled.current = installedIds
  }, [installedIds, selectedId, setSelectedId])

  const views = useMemo<MarketEntryView[]>(() => {
    const marketViews = (entries ?? []).map((e) => toView(e, details[e.source], installedIds.has(e.id)))
    const seen = new Set(marketViews.map((v) => v.entry.id))
    const localExtById = new Map((installedExtQuery.data ?? []).map((ext) => [ext.id, ext]))
    const extViews: MarketEntryView[] = []
    // Installed apps remain discoverable while the remote catalog loads or is unavailable.
    // Prefer the market record when available so version and update detection stay current.
    const appEntries = new Map<string, AppExtension>(localExtById)
    for (const ext of appExtMarketQuery.data ?? []) appEntries.set(ext.id, ext)
    for (const ext of appEntries.values()) {
      if (seen.has(ext.id)) continue
      seen.add(ext.id)
      const localExt = localExtById.get(ext.id)
      const isInstalled = !!localExt || installedIds.has(ext.id)
      extViews.push({
        entry: {
          id: ext.id,
          displayName: ext.name,
          source: `${APP_EXTENSION_SOURCE_PREFIX}${ext.id}`,
          tier: "featured",
          version: ext.version,
          description: ext.description,
        },
        name: ext.name,
        description: ext.description,
        logoUrl: ext.icon,
        category: "Apps",
        requiresAuth: false,
        installed: isInstalled,
        appExtension: ext,
        outdated: isInstalled && !!localExt && localExt.sha256 !== ext.sha256,
      })
    }
    return [...extViews, ...marketViews]
  }, [entries, details, installedIds, appExtMarketQuery.data, installedExtQuery.data])

  const shownViews = useMemo(() => filterViews(views, query), [views, query])

  // Logo/brand by plugin id — installed apps reuse their marketplace logo (or own manifest logo).
  const logoById = useMemo(() => {
    const m = new Map<string, { logoUrl?: string; brandColor?: string }>()
    for (const p of installed) {
      if (p.logo) m.set(p.id, { logoUrl: p.logo })
    }
    for (const v of views) m.set(v.entry.id, { logoUrl: v.logoUrl ?? m.get(v.entry.id)?.logoUrl, brandColor: v.brandColor })
    return m
  }, [installed, views])

  const selectedView = useMemo(
    () => views.find((v) => v.entry.id === selectedId) ?? null,
    [views, selectedId],
  )

  const selectedApp = useMemo(
    () => (selectedId ? catalog?.find((a) => a.pluginId === selectedId) ?? null : null),
    [catalog, selectedId],
  )
  const selectedGlobalEntry = selectedApp?.entrypoints.find((e) => e.type === "global")
  const handleOpenSelectedApp = useMemo(() => {
    if (!selectedApp || !selectedGlobalEntry) return undefined
    return () =>
      useNavigationStore.getState().showMain({
        kind: "apps",
        selection: {
          id: selectedApp.id,
          tool: selectedGlobalEntry.tool,
          uri: selectedGlobalEntry.uri,
          title: selectedApp.title ?? selectedApp.id,
        },
      })
  }, [selectedApp, selectedGlobalEntry])

  // Detail view: replaces the gallery in place (in-panel drill-down), shared by installed + market.
  if (selectedId) {
    return (
      <PluginDetail
        key={selectedId}
        id={selectedId}
        marketView={selectedView}
        installed={installed}
        logo={logoById.get(selectedId)}
        installing={installing === selectedId}
        installError={installError}
        onInstall={selectedView ? () => install(selectedView.entry.source, selectedId) : undefined}
        onUpdate={selectedView?.outdated ? () => install(selectedView.entry.source, selectedId) : undefined}
        onOpenApp={handleOpenSelectedApp}
        onChanged={reloadInstalled}
        onBack={() => setSelectedId(null)}
      />
    )
  }

  return (
    <div className="space-y-8">
      <MarketplaceGallery
        onAdd={() => changeAdding(true)}
        views={shownViews}
        query={query}
        onQueryChange={setQuery}
        browsing={browsing}
        browseError={browseError}
        browseErrors={browseErrors}
        installing={installing}
        onRefresh={browse}
        onOpen={setSelectedId}
        onInstall={install}
      />

      {installError && !adding && <p className="text-sm text-status-error">{installError}</p>}
      <Dialog open={visible && adding} onOpenChange={changeAdding}>
        <DialogContent>
          <InstallFromSource
            installing={installing}
            installError={installError}
            onInstall={(source) => install(source, "__source__", () => changeAdding(false))}
          />
        </DialogContent>
      </Dialog>
    </div>
  )
}

function MarketplaceGallery({
  onAdd,
  views,
  query,
  onQueryChange,
  browsing,
  browseError,
  browseErrors,
  installing,
  onRefresh,
  onOpen,
  onInstall,
}: {
  onAdd: () => void
  views: MarketEntryView[]
  query: string
  onQueryChange: (query: string) => void
  browsing: boolean
  browseError: string | null
  browseErrors: Array<{ source: string; message: string }>
  installing: string | null
  onRefresh: () => void
  onOpen: (id: string) => void
  onInstall: (source: string, key: string) => void
}) {
  const intl = useIntl()
  const searching = query.trim().length > 0
  // A search shows one flat list of matches — Featured/category shelves would scatter them.
  const shelves = useMemo<Shelf[]>(
    () => (searching ? (views.length > 0 ? [{ title: "Results", kind: "results", items: views }] : []) : groupIntoShelves(views)),
    [searching, views],
  )

  return (
    <section className="space-y-4">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-48 flex-1 space-y-2">
          <h1 className="text-xl font-semibold">
            <FormattedMessage id="plugins.title" defaultMessage="Plugins" />
          </h1>
          <p className="text-sm text-muted-foreground">
            <FormattedMessage
              id="settings.plugins.scopeNote"
              defaultMessage="Plugins add skills and MCP servers to <b>every agent</b> — Operon, Claude Code, Codex, OpenCode and the rest. Sign in to a plugin once here and all of them can use it."
              values={{
                b: (chunks: ReactNode) => <span className="font-medium text-foreground/80">{chunks}</span>,
              }}
            />
          </p>
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2">
          <SearchInput
            value={query}
            onChange={(e) => onQueryChange(e.target.value)}
            placeholder={intl.formatMessage({
              id: "settings.plugins.search.placeholder",
              defaultMessage: "Search plugins…",
            })}
          />

          <Button
            type="button"
            size="icon"
            variant="ghost"
            className="size-8"
            onClick={onRefresh}
            disabled={browsing}
            aria-label={intl.formatMessage({ id: "common.refresh", defaultMessage: "Refresh" })}
          >
            {browsing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
          </Button>
          <Button type="button" size="sm" variant="secondary" className="h-8 gap-1.5" onClick={onAdd}>
            <Plus className="h-3.5 w-3.5" />
            <FormattedMessage id="plugins.add" defaultMessage="Add" />
          </Button>
        </div>
      </header>
      {browseError && (
        <div className="flex items-start gap-2 text-xs text-destructive">
          <AlertTriangle className="h-3.5 w-3.5 mt-0.5 shrink-0" /> {browseError}
        </div>
      )}
      {browseErrors.map((e) => (
        <div key={e.source} className="flex items-start gap-2 text-xs text-status-warn">
          <AlertTriangle className="h-3.5 w-3.5 mt-0.5 shrink-0" /> {e.source}: {e.message}
        </div>
      ))}

      {browsing && views.length === 0 && <GallerySkeleton />}

      {!browsing && views.length === 0 && !browseError && (
        <div className="rounded-lg border border-dashed border-border/50 p-6 text-center text-xs text-muted-foreground">
          {searching ? (
            <FormattedMessage
              id="settings.plugins.search.empty"
              defaultMessage="No plugins match “{query}”."
              values={{ query: query.trim() }}
            />
          ) : (
            <FormattedMessage
              id="settings.plugins.emptyMarketplace"
              defaultMessage="No plugins found in the marketplaces."
            />
          )}
        </div>
      )}

      {shelves.map((shelf) => (
        <div key={shelf.title} className="space-y-2">
          <h3 className="border-b border-border/40 pb-1.5 text-xs font-semibold text-muted-foreground">
            {shelf.kind === "featured" ? (
              <FormattedMessage id="settings.plugins.shelf.featured" defaultMessage="Featured" />
            ) : shelf.kind === "all" ? (
              <FormattedMessage id="settings.plugins.shelf.all" defaultMessage="All plugins" />
            ) : shelf.kind === "more" ? (
              <FormattedMessage id="settings.plugins.shelf.more" defaultMessage="More" />
            ) : shelf.kind === "results" ? (
              <FormattedMessage
                id="settings.plugins.shelf.results"
                defaultMessage="{count, plural, one {# result} other {# results}}"
                values={{ count: shelf.items.length }}
              />
            ) : (
              // Category shelves come from marketplace keywords — data, not UI copy.
              shelf.title
            )}
          </h3>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {shelf.items.map((view) => (
              <PluginCard
                key={view.entry.id}
                view={view}
                installing={installing === view.entry.id}
                installDisabled={installing !== null}
                onOpen={() => onOpen(view.entry.id)}
                onInstall={() => onInstall(view.entry.source, view.entry.id)}
              />
            ))}
          </div>
        </div>
      ))}
    </section>
  )
}

function PluginCard({
  view,
  installing,
  installDisabled,
  onOpen,
  onInstall,
}: {
  view: MarketEntryView
  installing: boolean
  installDisabled: boolean
  onOpen: () => void
  onInstall: () => void
}) {
  const connectorBlocked = view.entry.connectorSupport !== undefined && view.entry.connectorSupport !== "supported"
  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={(e) => {
        if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
          e.preventDefault()
          onOpen()
        }
      }}
      className={cn(
        "group flex cursor-pointer items-center gap-3 rounded-lg px-3 py-2.5 text-left",
        "transition-colors hover:bg-row-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/30",
      )}
    >
      <PluginLogo url={view.logoUrl} name={view.name} color={view.brandColor} size="lg" />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <span className="truncate text-sm font-medium">{view.name}</span>
          {view.requiresAuth && <KeyRound className="h-3 w-3 shrink-0 text-muted-foreground" />}
          {view.entry.connectorSupport && (
            <ConnectorSupportBadge support={view.entry.connectorSupport} />
          )}
        </div>
        {view.description && <div className="truncate text-xs text-muted-foreground">{view.description}</div>}
      </div>
      {view.installed && !view.outdated ? (
        <span className="flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-status-ok">
          <Check className="h-3.5 w-3.5" />{" "}
          <span className="sr-only"><FormattedMessage id="settings.plugins.installedBadge" defaultMessage="Installed" /></span>
        </span>
      ) : (
        <Button
          size="sm"
          variant="ghost"
          className="h-7 shrink-0 gap-1.5 text-xs"
          disabled={installDisabled || connectorBlocked}
          title={connectorBlocked ? view.entry.connectorReason : undefined}
          onClick={(e) => {
            e.stopPropagation()
            onInstall()
          }}
        >
          {installing ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : view.outdated ? (
            <RefreshCw className="h-3.5 w-3.5" />
          ) : (
            <Plus className="h-3.5 w-3.5" />
          )}
          <span className="sr-only">
            {view.outdated ? (
              <FormattedMessage id="settings.extensions.action.update" defaultMessage="Update" />
            ) : (
              <FormattedMessage id="settings.plugins.install" defaultMessage="Install" />
            )}
          </span>
        </Button>
      )}
    </div>
  )
}

// ── Plugin detail (unified: installed + marketplace) ─────────────────────────
function PluginDetail({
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
  const info = isInstalled ? infoQuery.data ?? null : null
  const infoLoading = isInstalled && infoQuery.isFetching
  const [busy, setBusy] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)

  // Not-installed: the full detail (example prompts / MCP servers / skills / developer) read straight
  // from the cached marketplace repo, so a plugin can be inspected before installing.
  const rawMarketSource = marketView?.entry.source
  const marketSource = rawMarketSource?.startsWith(APP_EXTENSION_SOURCE_PREFIX) ? undefined : rawMarketSource
  const marketInfoQuery = useMarketplacePluginInfo(marketSource, visible && !isInstalled)
  const marketInfo = !isInstalled && marketSource ? marketInfoQuery.data ?? null : null
  const marketInfoLoading = !isInstalled && !!marketSource && marketInfoQuery.isPending

  const loadInfo = useCallback(async () => {
    if (isInstalled) await invalidatePluginInfo(id, queryClient)
  }, [id, isInstalled])

  const run = async (key: string, fn: () => Promise<{ error?: string }>, opts?: { reloadInfo?: boolean; back?: boolean }) => {
    setBusy(key)
    setActionError(null)
    try {
      const res = await fn()
      if (res.error) throw new Error(res.error)
      await onChanged()
      if (opts?.reloadInfo) await loadInfo()
      if (opts?.back && !connectCancelled.current) onBack()
    } catch (e) {
      setActionError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(null)
    }
  }

  // ── MCP OAuth: open the provider login in the browser, then poll until authorized ──
  const [connecting, setConnecting] = useState<string | null>(null)
  const [connectError, setConnectError] = useState<string | null>(null)
  const connectCancelled = useRef(false)
  useEffect(() => { connectCancelled.current = false; return () => { connectCancelled.current = true } }, [])

  const connectServer = async (server: string) => {
    setConnectError(null)
    setConnecting(server)
    connectCancelled.current = false
    try {
      const res = await api.pluginsMcpAuthBegin(id, server)
      if (res.error) throw new Error(res.error)
      if (res.alreadyAuthorized) {
        await loadInfo()
        return
      }
      if (res.authorizationUrl) openExternalUrl(res.authorizationUrl)
      // The framework's local callback server catches the redirect; poll status until tokens land.
      const deadline = Date.now() + 3 * 60 * 1000
      while (!connectCancelled.current && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 2000))
        if (connectCancelled.current) return
        const st = await api.pluginsMcpAuthStatus(id)
        const s = st.servers?.find((x) => x.server === server)
        if (s?.authenticated) {
          await loadInfo()
          return
        }
        if (s && !s.pending) {
          // Flow ended without success (browser closed / denied / errored).
          setConnectError(
            intl.formatMessage({
              id: "settings.plugins.auth.incomplete",
              defaultMessage: "Sign-in didn't complete. Try Connect again.",
            }),
          )
          return
        }
      }
      if (!connectCancelled.current) {
        setConnectError(
          intl.formatMessage({
            id: "settings.plugins.auth.timeout",
            defaultMessage: "Sign-in timed out. Try Connect again.",
          }),
        )
      }
    } catch (e) {
      setConnectError(e instanceof Error ? e.message : String(e))
    } finally {
      if (!connectCancelled.current) setConnecting(null)
    }
  }

  const cancelConnect = (server: string) => {
    connectCancelled.current = true
    setConnecting(null)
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
    info?.category ?? marketInfo?.category ?? (marketView && marketView.category !== "Other" ? marketView.category : undefined)
  const developer = info?.developer ?? marketInfo?.developer
  const examplePrompts = info?.examplePrompts ?? marketInfo?.examplePrompts ?? []
  const connectorBlocked =
    marketView?.entry.connectorSupport !== undefined && marketView.entry.connectorSupport !== "supported"
  // Most plugins bring one MCP server: the plugin's own switch and the sign-in card below stand for
  // it. Only with several does each row get its own switch and Connect.
  const soleServer = info?.mcpServers.length === 1 ? info.mcpServers[0] : undefined
  const serverToConnect =
    installedPlugin?.enabled && soleServer?.requiresAuth && !soleServer.authenticated ? soleServer : undefined
  const blockedInstalledApps = (info?.apps ?? []).filter((app) => app.required && app.support !== "supported")

  return (
    <div className="space-y-8">
      <button
        type="button"
        data-testid="plugin-detail-back"
        onClick={onBack}
        className="inline-flex items-center gap-1.5 text-sm text-muted-foreground transition-colors hover:text-foreground"
      >
        <ArrowLeft className="h-4 w-4" />{" "}
        <FormattedMessage id="settings.plugins.back" defaultMessage="Back" />
      </button>

      {/* Header */}
      <div className="flex items-start gap-4">
        <PluginLogo url={logoUrl} name={name} color={brand} size="xl" />
        <div className="min-w-0 flex-1 pt-0.5">
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
            <h2 className="text-2xl font-semibold tracking-tight">{name}</h2>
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
                className="h-8 shrink-0 gap-1.5 rounded-full px-3.5"
                onClick={onUpdate}
                disabled={installing || busy !== null}
              >
                {installing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
                <FormattedMessage id="settings.extensions.action.update" defaultMessage="Update" />
              </Button>
            )}
            {onOpenApp && (installedPlugin?.enabled ?? false) && (
              <Button
                size="sm"
                className="h-8 shrink-0 gap-1.5 rounded-full px-3.5"
                onClick={onOpenApp}
              >
                <FormattedMessage id="settings.plugins.open" defaultMessage="Open" />
              </Button>
            )}
            {!installedPlugin?.builtIn && (
              <>
                <Switch
                  checked={installedPlugin?.enabled ?? false}
                  disabled={busy !== null}
                  onCheckedChange={(enabled) => run("enabled", () => api.pluginsSetEnabled(id, enabled))}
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
            className="h-9 shrink-0 gap-1.5 rounded-full px-4"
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
      {description && <p className="text-[15px] leading-relaxed text-muted-foreground">{description}</p>}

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

      {isInstalled && blockedInstalledApps.map((app) => (
        <div key={app.alias} className="flex items-start gap-3 rounded-xl border border-status-warn/20 bg-status-warn/5 p-4">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-status-warn" />
          <div>
            <div className="text-sm font-medium">
              <FormattedMessage id="settings.plugins.connectorUnavailable" defaultMessage="Connector unavailable" />
            </div>
            <div className="mt-0.5 text-xs text-muted-foreground">
              {app.reason ?? "This required connector is not supported."}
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
            <Button size="sm" className="h-8 shrink-0 gap-1.5 rounded-full px-4" onClick={() => connectServer(serverToConnect.name)}>
              <KeyRound className="h-3.5 w-3.5" />{" "}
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
                    onDisconnect={() => run(`disconnect:${s.name}`, () => api.pluginsMcpAuthDisconnect(id, s.name), { reloadInfo: true })}
                    onToggleEnabled={(enabled) => run(`mcp:${s.name}`, () => api.pluginsSetMcpEnabled(id, s.name, enabled), { reloadInfo: true })}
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
            <InfoList developer={developer} category={category} version={version} website={website} privacy={privacy} installedAt={info?.installedAt} />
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
                onClick={() => run("remove", () => api.pluginsRemove(id), { back: true })}
              >
                {busy === "remove" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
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
              <Loader2 className="h-4 w-4 animate-spin" />{" "}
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
                  <SkillRow key={s} skill={s} logoUrl={logo?.logoUrl} brand={brand} origin={{ kind: 'marketplace', source: marketSource }} />
                ))}
              </div>
            </DetailSection>
          )}

          {(developer || category || version || website) && (
            <DetailSection title={<FormattedMessage id="settings.plugins.section.info" defaultMessage="Info" />}>
              <InfoList developer={developer} category={category} version={version} website={website} privacy={privacy} />
            </DetailSection>
          )}
        </>
      )}

      {(actionError || installError) && (
        <div className="flex items-start gap-2 text-xs text-destructive">
          <AlertTriangle className="h-3.5 w-3.5 mt-0.5 shrink-0" /> {actionError ?? installError}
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
    <a href={href} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-foreground hover:text-primary">
      {label} <ExternalLink className="h-3 w-3" />
    </a>
  )
  return (
    <dl className="grid grid-cols-[7rem_1fr] gap-y-2.5 text-sm">
      {developer && (<><dt className="text-muted-foreground"><FormattedMessage id="settings.plugins.info.developer" defaultMessage="Developer" /></dt><dd>{developer}</dd></>)}
      {category && (<><dt className="text-muted-foreground"><FormattedMessage id="settings.plugins.info.category" defaultMessage="Category" /></dt><dd>{category}</dd></>)}
      {version && (<><dt className="text-muted-foreground"><FormattedMessage id="settings.plugins.info.version" defaultMessage="Version" /></dt><dd>v{version}</dd></>)}
      <dt className="text-muted-foreground"><FormattedMessage id="settings.plugins.info.scope" defaultMessage="Scope" /></dt>
      <dd className="text-muted-foreground"><FormattedMessage id="settings.plugins.info.scopeValue" defaultMessage="All agents" /></dd>
      {website && (<><dt className="text-muted-foreground"><FormattedMessage id="settings.plugins.info.website" defaultMessage="Website" /></dt><dd>{link(website, prettyHost(website))}</dd></>)}
      {privacy && (<><dt className="text-muted-foreground"><FormattedMessage id="settings.plugins.info.privacy" defaultMessage="Privacy" /></dt><dd>{link(privacy, <FormattedMessage id="settings.plugins.info.privacyPolicy" defaultMessage="Privacy policy" />)}</dd></>)}
      {installedAt && (<><dt className="text-muted-foreground"><FormattedMessage id="settings.plugins.info.installed" defaultMessage="Installed" /></dt><dd>{formatDate(installedAt)}</dd></>)}
    </dl>
  )
}

function EmptyLine({ children }: { children: ReactNode }) {
  return <div className="text-xs text-muted-foreground">{children}</div>
}

// One MCP server row. `ownControls` (plugins with several servers) adds its own switch and Connect;
// a plugin's only server leaves both to the page header and the sign-in card. Clicking the row opens
// a dialog with the server's tools (lazy-fetched by connecting — only openable once authorized,
// since tools/list needs a session).
function McpServerRow({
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
    server.transport === "http"
      ? intl.formatMessage({ id: "settings.plugins.mcp.remote", defaultMessage: "Remote (HTTP)" })
      : intl.formatMessage({ id: "settings.plugins.mcp.local", defaultMessage: "Local (stdio)" })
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
              <Check className="h-3 w-3" />{" "}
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
          <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground/60 transition-colors group-hover:text-foreground" />
        </button>
      ) : (
        <div className="flex min-w-0 flex-1 items-center gap-3">{identity}</div>
      )}
      <div className="flex shrink-0 items-center gap-2">
        {needsAuth && ownControls && (
          connecting === server.name ? (
            <Button size="sm" variant="ghost" className="h-8 gap-1.5 text-xs" onClick={onCancelConnect}>
              <Loader2 className="h-3.5 w-3.5 animate-spin" />{" "}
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
              <KeyRound className="h-3.5 w-3.5" />{" "}
              <FormattedMessage id="settings.plugins.connect" defaultMessage="Connect" />
            </Button>
          )
        )}
        {server.requiresAuth && server.authenticated && (
          <Button size="sm" variant="ghost" className="h-7 text-xs text-muted-foreground" disabled={busy !== null} onClick={onDisconnect}>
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
                  {server.name}{" "}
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
                    ""
                  )}
                </DialogDescription>
              </div>
            </div>
          </DialogHeader>
          <div className="overflow-auto p-5">
            {loading ? (
              <div className="flex items-center gap-2 text-sm text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin" />{" "}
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
        {title} <span className="text-muted-foreground/60">{tools.length}</span>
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
function MarketMcpRow({ server, logoUrl, brand }: { server: OperonMarketplaceMcpServerDTO; logoUrl?: string; brand?: string }) {
  const intl = useIntl()
  const meta =
    server.transport === "http"
      ? intl.formatMessage({ id: "settings.plugins.mcp.remote", defaultMessage: "Remote (HTTP)" })
      : intl.formatMessage({ id: "settings.plugins.mcp.local", defaultMessage: "Local (stdio)" })
  return (
    <div className="flex items-center gap-3 py-3">
      <PluginLogo url={logoUrl} name={server.name} color={brand} size="md" />
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm font-medium">{server.name}</div>
        <div className="text-xs text-muted-foreground">{meta}</div>
      </div>
      {server.requiresAuth && (
        <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-status-warn/10 px-2 py-0.5 text-[11px] font-medium text-status-warn">
          <KeyRound className="h-3 w-3" />{" "}
          <FormattedMessage id="settings.plugins.requiresSignIn" defaultMessage="Requires sign-in" />
        </span>
      )}
    </div>
  )
}

// One skill row: clicking opens a dialog rendering its SKILL.md, read from an installed plugin's
// store or a marketplace entry's cached repo (`origin`).
function SkillRow({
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
      <button type="button" onClick={openDialog} className="group -mx-2 flex w-full items-center gap-3 rounded-lg px-2 py-2.5 text-left transition-colors hover:bg-row-hover">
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
        <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground/60 transition-colors group-hover:text-foreground" />
      </button>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="flex max-h-[85vh] flex-col gap-0 overflow-hidden p-0 sm:max-w-2xl">
          <DialogHeader className="space-y-0 border-b border-border/40 p-5 text-left">
            <div className="flex items-center gap-3">
              <PluginLogo url={logoUrl} name={skill} color={brand} size="lg" />
              <DialogTitle>
                {skill}{" "}
                <span className="font-normal text-muted-foreground">
                  <FormattedMessage id="settings.plugins.skillLabel" defaultMessage="Skill" />
                </span>
              </DialogTitle>
            </div>
          </DialogHeader>
          <div className="overflow-auto p-5">
            {loading ? (
              <div className="flex items-center gap-2 text-sm text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin" />{" "}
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

// A soft, brand-tinted diagonal wash for the detail hero. Falls back to indigo for a missing/odd color.
function heroBackground(brand?: string): CSSProperties {
  const c = brand && /^#[0-9a-fA-F]{6}$/.test(brand) ? brand : "#6366f1"
  return { backgroundImage: `linear-gradient(120deg, ${c}40 0%, ${c}1f 42%, ${c}0a 100%)` }
}

// ── Install from a raw source ───────────────────────────────────────
function InstallFromSource({
  installing,
  installError,
  onInstall,
}: {
  installing: string | null
  installError: string | null
  onInstall: (source: string) => void
}) {
  const intl = useIntl()
  const [source, setSource] = useState("")
  return (
    <>
      <div className="flex items-start gap-3">
        <Download className="h-5 w-5 mt-0.5 text-muted-foreground shrink-0" />
        <div className="flex-1">
          <DialogTitle>
            <FormattedMessage id="settings.plugins.installFromSource" defaultMessage="Install from a source" />
          </DialogTitle>
          <p className="text-xs text-muted-foreground">
            <FormattedMessage
              id="settings.plugins.installFromSourceDesc"
              defaultMessage="Install a plugin directly from a github repo, a zip URL, or an absolute path — no marketplace required."
            />
          </p>
        </div>
      </div>
      <Input
        value={source}
        onChange={(e) => setSource(e.target.value)}
        placeholder={intl.formatMessage({
          id: "settings.plugins.sourcePlaceholder",
          defaultMessage: "github / zip URL / absolute path",
        })}
        className="h-8"
        onKeyDown={(e) => {
          if (e.key === "Enter" && !installing && source.trim()) onInstall(source.trim())
        }}
      />
      {installError && installing === null && (
        <div className="flex items-start gap-2 text-xs text-destructive">
          <AlertTriangle className="h-3.5 w-3.5 mt-0.5 shrink-0" /> {installError}
        </div>
      )}
      <DialogFooter>
        <Button
          size="sm"
          variant="secondary"
          className="h-8 gap-1.5 shrink-0"
          onClick={() => onInstall(source.trim())}
          disabled={installing !== null || !source.trim()}
        >
          {installing === "__source__" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
          <FormattedMessage id="settings.plugins.install" defaultMessage="Install" />
        </Button>
      </DialogFooter>
    </>
  )
}

function GallerySkeleton() {
  return (
    <div className="space-y-2">
      <div className="h-3 w-20 rounded bg-muted/50" />
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {Array.from({ length: 6 }).map((_, i) => (
          <div key={i} className="flex items-center gap-3 rounded-xl border border-border/50 bg-muted/10 px-3 py-2.5">
            <div className="h-10 w-10 shrink-0 rounded-lg bg-muted/50" />
            <div className="flex-1 space-y-1.5">
              <div className="h-3 w-24 rounded bg-muted/50" />
              <div className="h-2.5 w-36 rounded bg-muted/40" />
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}

// Plugin logo: the manifest image when available, otherwise a brand-coloured initial fallback.
export function PluginLogo({
  url,
  name,
  color,
  size = "md",
}: {
  url?: string
  name: string
  color?: string
  size?: "sm" | "md" | "lg" | "xl"
}) {
  const [failed, setFailed] = useState(false)
  // A cached-repo logo is served by our own backend, which on web means the
  // broker — and the broker wants a bearer header no <img src> can send. Fetch
  // those for a blob: URL; manifest logos are plain external URLs, left alone.
  const viaBroker =
    __APP_TARGET__ === "web" && !!url && url.includes("/api/plugins/asset") ? url : null
  const objectUrl = useAuthedObjectUrl(viaBroker)
  const src = viaBroker ? objectUrl : url
  const dim =
    size === "xl"
      ? "h-16 w-16 rounded-xl text-2xl"
      : size === "lg"
        ? "h-10 w-10 rounded-lg text-sm"
        : size === "sm"
          ? "h-5 w-5 rounded-md text-[9px]"
          : "h-8 w-8 rounded-md text-[11px]"
  if (src && !failed) {
    return (
      <img
        src={src}
        alt=""
        loading="lazy"
        onError={() => setFailed(true)}
        className={cn("shrink-0 border border-border/40 bg-background object-contain", dim)}
      />
    )
  }
  return (
    <div className={cn("flex shrink-0 items-center justify-center font-semibold text-white", dim)} style={{ backgroundColor: color ?? "#94a3b8" }}>
      {name.slice(0, 1).toUpperCase()}
    </div>
  )
}

const APP_EXTENSION_SOURCE_PREFIX = "app-extension:"

// ── View model + grouping helpers ────────────────────────────────────────────
interface MarketEntryView {
  entry: OperonMarketplaceEntryDTO
  name: string
  description?: string
  logoUrl?: string
  brandColor?: string
  category: string
  requiresAuth: boolean
  installed: boolean
  appExtension?: AppExtension
  outdated?: boolean
}

function ConnectorSupportBadge({ support }: { support: NonNullable<OperonMarketplaceEntryDTO["connectorSupport"]> }) {
  if (support === "supported") return null
  const label = support === "setup-required"
    ? <FormattedMessage id="settings.plugins.setupRequired" defaultMessage="Setup required" />
    : support === "adapter-required"
      ? <FormattedMessage id="settings.plugins.adapterRequired" defaultMessage="Adapter required" />
      : <FormattedMessage id="settings.plugins.unsupported" defaultMessage="Unsupported" />
  return (
    <span className="rounded-full bg-status-warn/10 px-1.5 py-0.5 text-[10px] font-medium text-status-warn">
      {label}
    </span>
  )
}

function toView(entry: OperonMarketplaceEntryDTO, details: OperonMarketplaceDetailsDTO | undefined, installed: boolean): MarketEntryView {
  return {
    entry,
    name: details?.displayName ?? entry.displayName,
    description: details?.description ?? entry.description,
    logoUrl: details?.logoUrl,
    brandColor: details?.brandColor,
    category: deriveCategory(entry),
    requiresAuth: requiresAuth(entry),
    installed,
  }
}

// Well-known OAuth/API connectors whose plugins prompt for authorization. This is a client-side
// heuristic until the marketplace surfaces real auth metadata (see planned OAuth MCP support).
const AUTH_CONNECTORS = [
  "linear", "github", "gitlab", "google", "gmail", "gcal", "calendar", "drive", "notion", "slack",
  "atlassian", "jira", "confluence", "figma", "netlify", "vercel", "sentry", "stripe", "hubspot",
  "salesforce", "asana", "trello", "airtable", "dropbox", "box", "zoom", "intercom", "oauth",
]

function requiresAuth(entry: OperonMarketplaceEntryDTO): boolean {
  const haystack = [entry.id, entry.displayName, entry.description ?? "", ...(entry.keywords ?? [])].join(" ").toLowerCase()
  return AUTH_CONNECTORS.some((c) => haystack.includes(c))
}

function deriveCategory(entry: OperonMarketplaceEntryDTO): string {
  const first = entry.keywords?.[0]
  if (!first) return "Other"
  return first.charAt(0).toUpperCase() + first.slice(1)
}

interface Shelf {
  /** Doubles as the React key. For `category` shelves it is also the rendered label. */
  title: string
  /** Fixed shelves are translated at render; `category` titles come from marketplace keywords. */
  kind: "featured" | "all" | "more" | "category" | "results"
  items: MarketEntryView[]
}

/**
 * Group entries into gallery shelves. A "Featured" shelf comes first (tier-flagged entries, else the
 * first few), then category shelves derived from keywords. When categories are too sparse to be
 * useful, everything falls into a single "All plugins" shelf so the gallery never looks fragmented.
 */
/** Case-insensitive match on name, id, description and keywords; every word must appear. */
function filterViews(views: MarketEntryView[], query: string): MarketEntryView[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  if (words.length === 0) return views
  return views.filter((v) => {
    const haystack = [v.name, v.entry.id, v.description ?? "", v.category, ...(v.entry.keywords ?? [])].join(" ").toLowerCase()
    return words.every((w) => haystack.includes(w))
  })
}

function groupIntoShelves(views: MarketEntryView[]): Shelf[] {
  if (views.length === 0) return []

  const FEATURED_TIERS = new Set(["featured", "official", "verified", "recommended"])
  let featured = views.filter((v) => v.entry.tier && FEATURED_TIERS.has(v.entry.tier.toLowerCase()))
  if (featured.length === 0) featured = views.slice(0, Math.min(6, views.length))
  const featuredSet = new Set(featured.map((v) => v.entry.source))
  const rest = views.filter((v) => !featuredSet.has(v.entry.source))

  const byCategory = new Map<string, MarketEntryView[]>()
  for (const v of rest) {
    const list = byCategory.get(v.category) ?? []
    list.push(v)
    byCategory.set(v.category, list)
  }
  const namedCategories = [...byCategory.keys()].filter((c) => c !== "Other")

  const shelves: Shelf[] = []
  if (featured.length > 0) shelves.push({ title: "Featured", kind: "featured", items: featured })

  // Not enough real categories to be worth splitting — keep the tail in one shelf.
  if (namedCategories.length < 2) {
    if (rest.length > 0) shelves.push({ title: "All plugins", kind: "all", items: rest })
    return shelves
  }

  for (const [title, items] of [...byCategory.entries()].sort((a, b) => b[1].length - a[1].length)) {
    const isOther = title === "Other"
    shelves.push({ title: isOther ? "More" : title, kind: isOther ? "more" : "category", items })
  }
  return shelves
}

function prettyHost(url: string): string {
  try {
    return new URL(url).host.replace(/^www\./, "")
  } catch {
    return url
  }
}

function formatDate(iso: string): string {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString()
}
