import { useIntl } from 'react-intl'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, Download, Loader2, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  appExtensionMarket,
  appExtensionKeys,
  installedExtensions,
  changeAppExtension,
  type AppExtension,
  type AppExtensionAction,
} from '@/lib/app-extension-queries'
import { appCatalog, mcpAppsKey } from '@/lib/mcp-app-queries'
import { AppIcon } from '@/components/mcp-apps/AppIcon'

/** Apps that ship with Operon: listed for completeness, never installed or removed. */
const BUILT_IN = ['canvas-workflow']

type Row = AppExtension & { builtIn?: boolean }

export function AppExtensionsPage({ selected }: { selected: string | null }) {
  const intl = useIntl()
  const client = useQueryClient()
  const market = useQuery(appExtensionMarket)
  const local = useQuery(installedExtensions)
  const catalog = useQuery(appCatalog())
  const change = useMutation({
    mutationFn: ({ id, action }: { id: string; action: AppExtensionAction }) => changeAppExtension(id, action),
    onSettled: () =>
      Promise.all([
        client.invalidateQueries({ queryKey: appExtensionKeys.all }),
        client.invalidateQueries({ queryKey: mcpAppsKey }),
      ]),
  })
  const builtIn: Row[] = (catalog.data ?? [])
    .filter((app) => app.pluginId && BUILT_IN.includes(app.pluginId))
    .map((app) => ({
      id: app.pluginId!,
      name: app.title ?? app.id,
      description: 'Design, run and inspect canvas workflows.',
      version: '',
      sha256: '',
      icon: app.icon,
      builtIn: true,
    }))
  const rows = new Map<string, Row>(
    [...builtIn, ...(market.data ?? []), ...(local.data ?? [])].map((entry) => [entry.id, entry]),
  )
  const visible = [...rows.values()].filter((row) => !selected || row.id === selected)
  const busy = (id: string) => change.isPending && change.variables?.id === id
  const t = {
    install: intl.formatMessage({ id: 'settings.extensions.action.install', defaultMessage: 'Install' }),
    update: intl.formatMessage({ id: 'settings.extensions.action.update', defaultMessage: 'Update' }),
    uninstall: intl.formatMessage({ id: 'plugins.appExtensions.uninstall', defaultMessage: 'Uninstall' }),
    installed: intl.formatMessage({ id: 'settings.plugins.installedBadge', defaultMessage: 'Installed' }),
    builtIn: intl.formatMessage({ id: 'plugins.appExtensions.builtIn', defaultMessage: 'Built-in' }),
  }
  return (
    <section className="settings-section">
      <div className="mb-4">
        <h2 className="text-sm font-semibold">
          {intl.formatMessage({ id: 'plugins.appExtensions.title', defaultMessage: 'Extensions' })}
        </h2>
        <p className="mt-0.5 text-xs text-muted-foreground">
          {intl.formatMessage({
            id: 'plugins.appExtensions.subtitle',
            defaultMessage: 'Apps that add their own views and tools to Operon. Open them from Apps in the sidebar.',
          })}
        </p>
      </div>
      {market.error && (
        <div className="mb-3 flex items-center gap-2 text-xs text-muted-foreground">
          {intl.formatMessage({ id: 'plugins.appExtensions.unavailable', defaultMessage: 'Marketplace unavailable.' })}
          <Button size="sm" variant="ghost" className="h-7 gap-1.5 text-xs" onClick={() => void market.refetch()}>
            <RefreshCw className="h-3.5 w-3.5" />
            {intl.formatMessage({ id: 'common.retry', defaultMessage: 'Retry' })}
          </Button>
        </div>
      )}
      {local.error && <div className="mb-3 flex items-center gap-2 text-xs text-destructive">{local.error.message}</div>}
      {(local.isPending || (market.isPending && !rows.size)) && (
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" />
          {intl.formatMessage({ id: 'common.loading', defaultMessage: 'Loading…' })}
        </div>
      )}
      {market.isSuccess && local.isSuccess && !visible.length && (
        <p className="text-sm text-muted-foreground">
          {intl.formatMessage({
            id: 'settings.extensions.marketplaceEmpty',
            defaultMessage: 'No extensions are available right now.',
          })}
        </p>
      )}
      <div className="divide-y divide-border/40 dark:divide-border/35">
        {visible.map((row) => {
          const installed = local.data?.find((x) => x.id === row.id)
          const available = market.data?.find((x) => x.id === row.id)
          const outdated = !!installed && !!available && available.sha256 !== installed.sha256
          const running = !!installed?.loaded
          const pending = busy(row.id)
          const failed = change.error && change.variables?.id === row.id ? change.error.message : undefined
          const act = (action: AppExtensionAction) => change.mutate({ id: row.id, action })
          return (
            <div key={row.id} className="py-3">
              <div className="flex items-center gap-3">
                <AppIcon src={row.icon} className="size-10" />
                <div className="min-w-0 flex-1">
                  <div className="flex items-baseline gap-2">
                    <span className="truncate text-sm font-medium">{row.name}</span>
                    {(installed?.version ?? row.version) && (
                      <span className="text-xs text-muted-foreground">{installed?.version ?? row.version}</span>
                    )}
                  </div>
                  <p className="truncate text-xs text-muted-foreground">{row.description}</p>
                </div>
                {row.builtIn ? (
                  <span className="text-xs text-muted-foreground">{t.builtIn}</span>
                ) : (
                  <div className="flex shrink-0 items-center gap-1">
                    {running && !outdated && (
                      <span className="flex items-center gap-1 px-2 text-xs font-medium text-status-ok">
                        <Check className="h-3.5 w-3.5" />
                        {t.installed}
                      </span>
                    )}
                    {installed && (
                      <Button
                        size="sm"
                        variant="ghost"
                        className="h-8 gap-1.5"
                        disabled={change.isPending}
                        onClick={() => act('uninstall')}
                      >
                        {pending && change.variables?.action === 'uninstall' && (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        )}
                        {t.uninstall}
                      </Button>
                    )}
                    {(!running || outdated) && (available || installed) && (
                      <Button
                        size="sm"
                        variant="secondary"
                        className="h-8 gap-1.5"
                        disabled={change.isPending || !local.isSuccess || (!available && !installed)}
                        onClick={() => act('install')}
                      >
                        {pending && change.variables?.action === 'install' ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : outdated ? (
                          <RefreshCw className="h-3.5 w-3.5" />
                        ) : (
                          <Download className="h-3.5 w-3.5" />
                        )}
                        {outdated ? t.update : t.install}
                      </Button>
                    )}
                  </div>
                )}
              </div>
              {failed && <div className="mt-2 flex items-center gap-2 pl-[52px] text-xs text-destructive">{failed}</div>}
            </div>
          )
        })}
      </div>
    </section>
  )
}
