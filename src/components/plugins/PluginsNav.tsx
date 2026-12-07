import { useQuery } from "@tanstack/react-query"
import { installedExtensions } from "@/lib/app-extension-queries"
import { appCatalog } from "@/lib/mcp-app-queries"
import { AppIcon } from "@/components/mcp-apps/AppIcon"
import { builtInAppExtensions } from "./AppExtensionsPage"
import { useIntl } from "react-intl"
import { AlertTriangle, FileText, Loader2, Blocks, PanelsTopLeft, Package } from "lucide-react"
import {
  NoPanelMatches,
  PanelList,
  panelEntry,
  panelIcon,
  panelRow,
  type PanelListProps,
} from "@/components/project/PanelList"
import { PluginLogo, usePluginCatalog } from "@/components/settings/PluginsSettings"
import { useNavigationStore, type PluginsView } from "@/stores/navigation-store"
import { useInstalledSkills } from "@/lib/skill-queries"

export function PluginsNav({ shown, onNavigate }: PanelListProps) {
  const intl = useIntl()
  const view = useNavigationStore((s) => s.pluginsView)
  const select = (next: PluginsView) => {
    useNavigationStore.getState().selectPlugins(next)
    onNavigate()
  }
  const plugins = view.section === "plugins"
  const { installedQuery, entries, details } = usePluginCatalog(shown && plugins)
  const skills = useInstalledSkills("global", undefined, shown && view.section === "skills")
  const extensions = useQuery({ ...installedExtensions, enabled: shown && view.section === "extensions" })
  const catalog = useQuery({ ...appCatalog(), enabled: shown && view.section === "extensions" })
  const extensionItems = [
    ...new Map(
      [...builtInAppExtensions(catalog.data), ...(extensions.data ?? [])].map((item) => [item.id, item]),
    ).values(),
  ]
  const query = plugins ? installedQuery : view.section === "extensions" ? extensions : skills
  return (
    <PanelList title={intl.formatMessage({ id: "plugins.title", defaultMessage: "Plugins" })}>
      {(filter) => (
        <>
          <button
            type="button"
            className={panelEntry}
            aria-current={plugins && !view.pluginId ? "page" : undefined}
            onClick={() => select({ section: "plugins", pluginId: null })}
          >
            <Package className={panelIcon} />
            {intl.formatMessage({ id: "plugins.title", defaultMessage: "Plugins" })}
          </button>
          <button
            type="button"
            className={panelEntry}
            aria-current={view.section === "skills" && !view.skill ? "page" : undefined}
            onClick={() => select({ section: "skills", skill: null })}
          >
            <Blocks className={panelIcon} />
            {intl.formatMessage({ id: "settings.tab.skills", defaultMessage: "Skills" })}
          </button>
          <button
            type="button"
            className={panelEntry}
            aria-current={view.section === "extensions" && !view.extensionId ? "page" : undefined}
            onClick={() => select({ section: "extensions", extensionId: null })}
          >
            <PanelsTopLeft className={panelIcon} />
            {intl.formatMessage({ id: "settings.tab.extensions", defaultMessage: "Extensions" })}
          </button>
          <h3 className="heading-section px-2 pb-1 pt-4">
            {intl.formatMessage({ id: "settings.plugins.installed", defaultMessage: "Installed" })}
          </h3>
          {query.isPending && (
            <div className="flex items-center gap-2 px-2 text-sm text-muted-foreground">
              <Loader2 className="size-4 animate-spin" />
              {intl.formatMessage({ id: "common.loading", defaultMessage: "Loading…" })}
            </div>
          )}
          {filter &&
            query.isSuccess &&
            !(plugins
              ? installedQuery.data?.some((p) => p.displayName.toLowerCase().includes(filter))
              : view.section === "extensions"
                ? extensionItems.some((e) => e.name.toLowerCase().includes(filter))
                : skills.data?.some((s) => s.name.toLowerCase().includes(filter))) && <NoPanelMatches />}
          {query.error && <p className="px-2 text-xs text-status-error">{query.error.message}</p>}
          {!filter &&
            (view.section === "extensions"
              ? extensions.isSuccess && catalog.isSuccess && extensionItems.length === 0
              : query.data?.length === 0) && (
            <p className="px-2 text-xs text-muted-foreground">
              {intl.formatMessage({ id: "plugins.none", defaultMessage: "Nothing installed yet." })}
            </p>
          )}
          {plugins
            ? installedQuery.data
                ?.filter((p) => p.displayName.toLowerCase().includes(filter))
                .map((p) => {
                  const entry = entries?.find((e) => e.id === p.id)
                  const detail = entry && details[entry.source]
                  return (
                    <button
                      type="button"
                      key={p.id}
                      className={panelRow}
                      aria-current={view.pluginId === p.id ? "page" : undefined}
                      onClick={() => select({ section: "plugins", pluginId: p.id })}
                    >
                      <PluginLogo name={p.displayName} url={detail?.logoUrl} color={detail?.brandColor} size="sm" />
                      <span className="truncate">{p.displayName}</span>
                      {!p.enabled && (
                        <span className="ml-auto text-[10px] text-muted-foreground">
                          {intl.formatMessage({ id: "settings.plugins.badgeOff", defaultMessage: "off" })}
                        </span>
                      )}
                      {p.hasErrors && <AlertTriangle className="size-3 shrink-0 text-status-warn" />}
                    </button>
                  )
                })
            : view.section === "extensions"
              ? extensionItems
                  .filter((e) => e.name.toLowerCase().includes(filter))
                  .map((e) => (
                    <button
                      type="button"
                      key={e.id}
                      className={panelRow}
                      aria-current={view.extensionId === e.id ? "page" : undefined}
                      onClick={() => select({ section: "extensions", extensionId: e.id })}
                    >
                      <AppIcon src={e.icon} className={panelIcon} />
                      <span className="truncate">{e.name}</span>
                    </button>
                  ))
              : skills.data
                  ?.filter((s) => s.name.toLowerCase().includes(filter))
                  .map((s) => (
                    <button
                      type="button"
                      key={s.name}
                      className={panelRow}
                      aria-current={view.skill?.scope === "global" && view.skill.name === s.name ? "page" : undefined}
                      onClick={() => select({ section: "skills", skill: { name: s.name, scope: "global" } })}
                    >
                      <FileText className={panelIcon} />
                      <span className="truncate">{s.name}</span>
                    </button>
                  ))}
        </>
      )}
    </PanelList>
  )
}
