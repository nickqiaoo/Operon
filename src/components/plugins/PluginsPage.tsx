import { FormattedMessage } from "react-intl"
import { AppExtensionsPage } from "./AppExtensionsPage"
import { SkillsSettings } from "@/components/skill/SkillsSettings"
import { PluginsSettings } from "@/components/settings/PluginsSettings"
import { TitlebarRow } from "@/components/app-shell/TitlebarRow"
import { useNavigationStore, type PluginsView } from "@/stores/navigation-store"
import { usePageVisible } from "@/lib/page-visibility"

export function PluginsPage() {
  const view = useNavigationStore((s) => s.pluginsView)
  function select(next: PluginsView) {
    const nav = useNavigationStore.getState()
    if (nav.pluginsView !== view) return
    if (nav.main.kind === "plugins") nav.selectPlugins(next)
    else useNavigationStore.setState({ pluginsView: next })
  }
  const visible = usePageVisible()
  return (
    <div className="flex h-full min-h-0 flex-col">
      <TitlebarRow className="drag-region flex h-10 shrink-0 items-center text-xs text-muted-foreground">
        <FormattedMessage id="plugins.title" defaultMessage="Plugins" />
      </TitlebarRow>
      <div className="min-h-0 flex-1 overflow-auto scroll-fade-y">
        <div className="mx-auto max-w-4xl px-8 py-7">
          {view.section === "plugins" ? (
            <PluginsSettings
              selectedId={view.pluginId}
              setSelectedId={(pluginId) => select({ section: "plugins", pluginId })}
              visible={visible}
            />
          ) : view.section === "extensions" ? (
            <AppExtensionsPage
              selected={view.extensionId}
              onSelect={(extensionId) => select({ section: "extensions", extensionId })}
            />
          ) : (
            <SkillsSettings selection={view.skill} onSelect={(skill) => select({ section: "skills", skill })} />
          )}
        </div>
      </div>
    </div>
  )
}
