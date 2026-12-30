import { useQuery } from '@tanstack/react-query'
import { Shapes, Plug } from 'lucide-react'
import { useIntl } from 'react-intl'
import { PanelList, panelIcon, panelRow, type PanelListProps } from '@/components/project/PanelList'
import { useNavigationStore } from '@/stores/navigation-store'
import { appCatalog } from '@/lib/mcp-app-queries'
import type { AppSelection } from '@/lib/mcp-app-navigation'
import type { McpAppInfo } from '@shared/mcp-apps'
import { TraceLine } from '@/components/ui/trace'
import { TitlebarCrumb, TitlebarCurrent, TitlebarTitle } from '@/components/app-shell/TitlebarCrumbs'
import { TitlebarRow } from '@/components/app-shell/TitlebarRow'
import { AppEntry } from './AppEntry'
import { AppIcon } from './AppIcon'
import { CreatedAppActions } from './CreatorPanel'
import { EmptyState } from '@/components/ui/empty-state'
import { Loading } from '@/components/ui/load-state'
import { LaunchTile } from '@/components/ui/launch-tile'
import { Button } from '@/components/ui/button'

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
            <p className="px-2 text-xs text-muted-foreground">
              {intl.formatMessage({ id: 'apps.none', defaultMessage: 'No apps installed.' })}
            </p>
          )}
        </>
      )}
    </PanelList>
  )
}

export function AppsPage() {
  const intl = useIntl()
  const catalog = useQuery(appCatalog())
  const apps = globalApps(catalog.data)
  if (catalog.isPending) return <Loading className="h-full" />
  if (catalog.isSuccess && !apps.length) {
    return (
      <EmptyState
        className="h-full"
        icon={Shapes}
        title={intl.formatMessage({ id: 'apps.empty.title', defaultMessage: 'Apps from your plugins open here' })}
        action={<BrowsePlugins variant="secondary" />}
      />
    )
  }
  return (
    <div className="flex h-full overflow-y-auto scroll-fade-y">
      {/* In the middle while there are few; a list taller than the page starts at its top. */}
      <div className="@container m-auto w-full max-w-3xl px-8 py-7">
        {catalog.error && <TraceLine status="error">{catalog.error.message}</TraceLine>}
        <div className="grid auto-rows-fr grid-cols-1 gap-3 @lg:grid-cols-2">
          {apps.map(({ app, selection }) => (
            <LaunchTile
              key={app.id + ':' + selection.tool}
              className="items-center"
              icon={<AppIcon src={app.icon} className="size-10" />}
              title={selection.title}
              description={app.description && <span className="line-clamp-2">{app.description}</span>}
              onClick={() => open(selection)}
            />
          ))}
        </div>
        <div className="mt-5 flex justify-center">
          <BrowsePlugins variant="ghost" />
        </div>
      </div>
    </div>
  )
}

/** More apps come with plugins. */
function BrowsePlugins({ variant }: { variant: 'secondary' | 'ghost' }) {
  const intl = useIntl()
  return (
    <Button
      size="sm"
      variant={variant}
      className="h-8 gap-1.5"
      onClick={() => useNavigationStore.getState().selectPlugins({ section: 'plugins', pluginId: null })}
    >
      <Plug className="size-3.5" />
      {intl.formatMessage({ id: 'apps.empty.browse', defaultMessage: 'Browse plugins' })}
    </Button>
  )
}

/**
 * The desktop Apps page: the grid, or one app with the way back to it in the
 * titlebar (the sidebar keeps a single Apps entry, no list).
 */
export function AppsView({ selection: requested }: { selection?: AppSelection }) {
  const intl = useIntl()
  // A history entry from before Apps became local-only must not open a same-ID local app.
  const selection = requested?.nodeId ? undefined : requested
  const catalog = useQuery({ ...appCatalog(), enabled: !!selection })
  const app = catalog.data?.find((app) => app.id === selection?.id)
  const created = app?.created
  const title = intl.formatMessage({ id: 'sidebar.apps', defaultMessage: 'Apps' })
  return (
    <div className="flex h-full min-h-0 flex-col">
      <TitlebarRow className="drag-region flex h-10 shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
        {selection ? (
          <>
            <TitlebarCrumb
              data-testid="apps-back"
              onClick={() => useNavigationStore.getState().showMain({ kind: 'apps' })}
            >
              {title}
            </TitlebarCrumb>
            <TitlebarCurrent>{app?.title ?? selection.title}</TitlebarCurrent>
            {created && <CreatedAppActions app={created} />}
          </>
        ) : (
          <TitlebarTitle>{title}</TitlebarTitle>
        )}
      </TitlebarRow>
      <div className="min-h-0 flex-1">
        {selection ? (
          <AppEntry
            key={selection.id + ':' + selection.tool + ':' + (created?.revision ?? '')}
            location="global"
            selection={selection}
          />
        ) : (
          <AppsPage />
        )}
      </div>
    </div>
  )
}
