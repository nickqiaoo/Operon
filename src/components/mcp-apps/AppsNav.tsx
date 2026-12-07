import { useQuery } from '@tanstack/react-query'
import { Shapes } from 'lucide-react'
import { useIntl } from 'react-intl'
import { PanelList, panelIcon, panelRow, type PanelListProps } from '@/components/project/PanelList'
import { useNavigationStore } from '@/stores/navigation-store'
import { appCatalog } from '@/lib/mcp-app-queries'
import type { AppSelection } from '@/lib/mcp-app-navigation'
import type { McpAppInfo } from '@shared/mcp-apps'
import { TraceLine } from '@/components/ui/trace'
import { AppEntry } from './AppEntry'
import { AppIcon } from './AppIcon'

/** One row per app's global entry point: what the Apps page can open. */
function globalApps(catalog: McpAppInfo[] | undefined) {
  return (catalog ?? []).flatMap((app) =>
    app.entrypoints
      .filter((entry) => entry.type === 'global')
      .map((entry) => ({ app, selection: { ...entry, title: app.title ?? app.id, id: app.id } as AppSelection })),
  )
}

function open(selection: AppSelection) {
  useNavigationStore.getState().showMain({ kind: 'apps', selection })
}

export function AppsNav({ shown, onNavigate }: PanelListProps) {
  const intl = useIntl()
  const catalog = useQuery({ ...appCatalog(), enabled: shown })
  const current = useNavigationStore((s) => (s.main.kind === 'apps' ? s.main.selection : undefined))
  return (
    <PanelList title={intl.formatMessage({ id: 'sidebar.apps', defaultMessage: 'Apps' })}>
      {(filter) => (
        <>
          {catalog.error && <TraceLine status="error">{catalog.error.message}</TraceLine>}
          {globalApps(catalog.data)
            .filter(({ selection }) => selection.title.toLowerCase().includes(filter))
            .map(({ app, selection }) => (
              <button
                key={app.id + ':' + selection.tool}
                type="button"
                className={panelRow}
                aria-current={current?.id === app.id && current.tool === selection.tool ? 'page' : undefined}
                onClick={() => {
                  open(selection)
                  onNavigate()
                }}
              >
                <AppIcon src={app.icon} className={panelIcon} />
                <span className="truncate">{selection.title}</span>
              </button>
            ))}
          {catalog.isSuccess && !globalApps(catalog.data).length && (
            <p className="px-2 text-xs text-muted-foreground">No apps installed.</p>
          )}
        </>
      )}
    </PanelList>
  )
}

export function AppsPage({ selection }: { selection?: AppSelection }) {
  const intl = useIntl()
  const catalog = useQuery(appCatalog())
  if (selection) return <AppEntry key={selection.id + ':' + selection.tool} location="global" selection={selection} />
  const apps = globalApps(catalog.data)
  return (
    <div className="flex h-full overflow-y-auto">
      <div className="m-auto w-full max-w-3xl px-8 py-10">
        <div className="mb-8 flex flex-col items-center gap-2 text-center">
          <Shapes className="size-9 text-muted-foreground" />
          <h1 className="text-xl font-semibold">{intl.formatMessage({ id: 'sidebar.apps', defaultMessage: 'Apps' })}</h1>
          <p className="text-sm text-muted-foreground">Apps from your plugins and extensions open here.</p>
        </div>
        {catalog.isPending && <TraceLine status="running">Loading apps…</TraceLine>}
        {catalog.error && <TraceLine status="error">{catalog.error.message}</TraceLine>}
        <div className="grid grid-cols-[repeat(auto-fill,minmax(180px,1fr))] gap-3">
          {apps.map(({ app, selection }) => (
            <button
              key={app.id + ':' + selection.tool}
              type="button"
              onClick={() => open(selection)}
              className="flex items-center gap-3 rounded-xl border border-border/60 bg-popover/95 px-4 py-3 text-left shadow-card transition-colors hover:bg-row-hover dark:border-border/35"
            >
              <AppIcon src={app.icon} className="size-9" />
              <span className="truncate text-sm font-medium">{selection.title}</span>
            </button>
          ))}
        </div>
        {catalog.isSuccess && !apps.length && (
          <p className="rounded-xl border border-dashed border-border/60 px-4 py-8 text-center text-sm text-muted-foreground dark:border-border/35">
            Install an extension from Plugins → Extensions to add an app.
          </p>
        )}
      </div>
    </div>
  )
}
