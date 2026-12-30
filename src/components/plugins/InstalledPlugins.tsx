import { useQueryClient } from '@tanstack/react-query'
import { useChatApi } from '@/lib/chat-api-context'
import { useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { useIntl } from 'react-intl'
import { AlertTriangle, Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { Switch } from '@/components/ui/switch'
import { PluginLogo } from '@/components/settings/PluginLogo'
import { usePluginCatalog } from '@/components/settings/PluginsSettings'
import { invalidateAfterPluginChange } from '@/lib/plugin-queries'
import { cn } from '@/lib/utils'
import type { OperonPluginDTO } from '@/types/plugin'
import { SearchInput } from '@/components/ui/search-input'
import { EmptyState } from '@/components/ui/empty-state'

/**
 * Every installed plugin in one list — the Plugins page's Installed tab, which
 * the sidebar used to keep. It also lists the ones installed from a source of
 * your own (github, zip, a local path), which the marketplace gallery never
 * shows. A row's switch turns the plugin on or off in place; the row opens its
 * page (per-server toggles, sign-in, uninstall).
 */
export function InstalledPlugins({ visible, onOpen }: { visible: boolean; onOpen: (id: string) => void }) {
  const api = useChatApi()
  const queryClient = useQueryClient()
  const intl = useIntl()
  const { installedQuery, entries, details } = usePluginCatalog(visible)
  const [query, setQuery] = useState('')
  const filter = query.trim().toLowerCase()
  const plugins = (installedQuery.data ?? [])
    .filter((p) => p.displayName.toLowerCase().includes(filter))
    // Built-in ones last: they are always there and can't be turned off.
    .sort((a, b) => Number(!!a.builtIn) - Number(!!b.builtIn) || a.displayName.localeCompare(b.displayName))
  const toggle = useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) => api.pluginsSetEnabled(id, enabled),
    onSettled: () => invalidateAfterPluginChange(queryClient),
    onError: (error) => toast.error(error instanceof Error ? error.message : String(error)),
  })
  const searchLabel = intl.formatMessage({ id: 'common.search', defaultMessage: 'Search' })

  return (
    <section className="space-y-4">
      <header className="flex flex-wrap items-center justify-between gap-4">
        <h1 className="flex items-baseline gap-2 text-xl font-semibold">
          {intl.formatMessage({ id: 'settings.plugins.installed', defaultMessage: 'Installed' })}
          {installedQuery.data && (
            <span className="text-sm font-normal tabular-nums text-muted-foreground">{installedQuery.data.length}</span>
          )}
        </h1>
        <SearchInput
          className="w-56"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          aria-label={searchLabel}
          placeholder={searchLabel}
          data-testid="installed-plugins-search"
        />
      </header>

      {installedQuery.isPending && (
        <div role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="size-4 animate-spin" />
          {intl.formatMessage({ id: 'common.loading', defaultMessage: 'Loading…' })}
        </div>
      )}
      {installedQuery.error && <p className="text-sm text-status-error">{installedQuery.error.message}</p>}
      {installedQuery.isSuccess && installedQuery.data.length === 0 && (
        <EmptyState title={intl.formatMessage({ id: 'plugins.none', defaultMessage: 'Nothing installed yet.' })} />
      )}
      {installedQuery.isSuccess && installedQuery.data.length > 0 && plugins.length === 0 && (
        <p className="text-sm text-muted-foreground">
          {intl.formatMessage({ id: 'sidebar.noMatches', defaultMessage: 'No matches.' })}
        </p>
      )}

      {plugins.length > 0 && (
        <ul className="border-t border-border/40" data-testid="installed-plugins">
          {plugins.map((plugin) => {
            const entry = entries?.find((e) => e.id === plugin.id)
            const detail = entry && details[entry.source]
            const pending = toggle.isPending && toggle.variables?.id === plugin.id
            return (
              <li key={plugin.id} className="relative border-b border-border/40">
                {/* The row and its switch are siblings: buttons can't nest. */}
                <button
                  type="button"
                  data-testid={`installed-plugin-${plugin.id}`}
                  onClick={() => onOpen(plugin.id)}
                  className="flex w-full min-w-0 items-center gap-3 py-3 pl-2 pr-24 text-left transition-colors hover:bg-row-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/50"
                >
                  <PluginLogo
                    name={plugin.displayName}
                    url={detail?.logoUrl ?? plugin.logo}
                    color={detail?.brandColor}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="flex min-w-0 items-center gap-2">
                      <span
                        className={cn(
                          'truncate text-sm font-medium',
                          plugin.enabled ? 'text-foreground' : 'text-foreground/60',
                        )}
                      >
                        {plugin.displayName}
                      </span>
                      {plugin.version && (
                        <span className="shrink-0 text-xs tabular-nums text-muted-foreground">v{plugin.version}</span>
                      )}
                      {plugin.hasErrors && (
                        <AlertTriangle
                          className="size-3.5 shrink-0 text-status-warn"
                          aria-label={intl.formatMessage({ id: 'plugins.hasErrors', defaultMessage: 'Has errors' })}
                        />
                      )}
                    </span>
                    <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                      {describe(intl, plugin)}
                    </span>
                  </span>
                </button>
                <div className="absolute inset-y-0 right-2 flex items-center gap-2">
                  {plugin.builtIn ? (
                    <span className="text-xs text-muted-foreground">
                      {intl.formatMessage({ id: 'plugins.appExtensions.builtIn', defaultMessage: 'Built-in' })}
                    </span>
                  ) : (
                    <>
                      {pending && <Loader2 className="size-3.5 animate-spin text-muted-foreground" />}
                      <Switch
                        checked={pending ? toggle.variables.enabled : plugin.enabled}
                        disabled={pending}
                        data-testid={`installed-plugin-switch-${plugin.id}`}
                        aria-label={`${plugin.displayName}: ${
                          plugin.enabled
                            ? intl.formatMessage({ id: 'settings.plugins.on', defaultMessage: 'On' })
                            : intl.formatMessage({ id: 'settings.plugins.off', defaultMessage: 'Off' })
                        }`}
                        onCheckedChange={(enabled) => toggle.mutate({ id: plugin.id, enabled })}
                      />
                    </>
                  )}
                </div>
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}

/** What it brings, and where it came from: "3 skills · 2 MCP servers · owner/repo". */
function describe(intl: ReturnType<typeof useIntl>, plugin: OperonPluginDTO): string {
  const parts = [
    intl.formatMessage(
      { id: 'plugins.installed.skills', defaultMessage: '{count, plural, one {# skill} other {# skills}}' },
      { count: plugin.skillCount },
    ),
    intl.formatMessage(
      {
        id: 'plugins.installed.mcpServers',
        defaultMessage: '{count, plural, one {# MCP server} other {# MCP servers}}',
      },
      { count: plugin.mcpServerCount },
    ),
    plugin.github ? `${plugin.github.owner}/${plugin.github.repo}` : plugin.builtIn ? null : plugin.originalSource,
  ]
  return parts.filter(Boolean).join(' · ')
}
