import {
  MachineScope,
  MachineSelect,
  MachineUnavailable,
  useMachineTarget,
} from '@/components/coordinator/MachineTarget'
import { useIntl } from 'react-intl'
import { SkillsSettings } from '@/components/skill/SkillsSettings'
import { PluginsSettings } from '@/components/settings/PluginsSettings'
import { TitlebarRow } from '@/components/app-shell/TitlebarRow'
import { useNavigationStore, type PluginsView } from '@/stores/navigation-store'
import { usePageVisible } from '@/lib/page-visibility'
import { cn } from '@/lib/utils'
import { InstalledPlugins } from './InstalledPlugins'

/**
 * The marketplace, Skills, and what is installed, switched from the titlebar:
 * the sidebar keeps one Plugins entry and no list of its own.
 */
export function PluginsPage() {
  const intl = useIntl()
  const view = useNavigationStore((s) => s.pluginsView)
  function select(next: PluginsView) {
    const nav = useNavigationStore.getState()
    if (nav.pluginsView !== view) return
    if (nav.main.kind === 'plugins') nav.selectPlugins(next)
    else useNavigationStore.setState({ pluginsView: next })
  }
  const target = useMachineTarget()
  const visible = usePageVisible()
  return (
    <div className="flex h-full min-h-0 flex-col">
      <TitlebarRow className="drag-region flex h-10 shrink-0 items-center gap-1 text-xs">
        <div
          role="tablist"
          aria-label={intl.formatMessage({ id: 'plugins.title', defaultMessage: 'Plugins' })}
          className="no-drag flex items-center gap-1"
        >
          {(
            [
              ['plugins', intl.formatMessage({ id: 'plugins.title', defaultMessage: 'Plugins' })],
              ['skills', intl.formatMessage({ id: 'settings.tab.skills', defaultMessage: 'Skills' })],
              ['installed', intl.formatMessage({ id: 'settings.plugins.installed', defaultMessage: 'Installed' })],
            ] as const
          ).map(([section, label]) => {
            const selected = view.section === section
            return (
              <button
                key={section}
                type="button"
                role="tab"
                aria-selected={selected}
                data-testid={`plugins-tab-${section}`}
                onClick={() =>
                  useNavigationStore
                    .getState()
                    .selectPlugins(section === 'skills' ? { section, skill: null } : { section, pluginId: null })
                }
                className={cn(
                  'h-7 rounded-lg px-2.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50',
                  selected
                    ? 'bg-row-selected font-medium text-foreground'
                    : 'text-muted-foreground hover:bg-row-hover hover:text-foreground',
                )}
              >
                {label}
              </button>
            )
          })}
        </div>
        <div className="ml-auto max-w-60 pr-3">
          <MachineSelect
            target={target}
            onSelect={(key) => {
              select(
                view.section === 'skills'
                  ? { section: 'skills', skill: null }
                  : { section: view.section, pluginId: null },
              )
              target.select(key)
            }}
          />
        </div>
      </TitlebarRow>
      <div className="min-h-0 flex-1 overflow-auto scroll-fade-y">
        {!target.online ? (
          <MachineUnavailable />
        ) : (
          <MachineScope nodeId={target.nodeId}>
            <div className="mx-auto max-w-4xl px-8 py-7">
              {view.section === 'skills' ? (
                <SkillsSettings selection={view.skill} onSelect={(skill) => select({ section: 'skills', skill })} />
              ) : view.section === 'installed' && !view.pluginId ? (
                <InstalledPlugins visible={visible} onOpen={(pluginId) => select({ section: 'installed', pluginId })} />
              ) : (
                // A plugin's page, from either list: back returns to the list it came from.
                <PluginsSettings
                  selectedId={view.pluginId}
                  setSelectedId={(pluginId) => select({ section: view.section, pluginId })}
                  visible={visible}
                />
              )}
            </div>
          </MachineScope>
        )}
      </div>
    </div>
  )
}
