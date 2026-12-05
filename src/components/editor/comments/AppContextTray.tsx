import { X } from "lucide-react"
import { AppIcon, useAppInfo } from "@/components/mcp-apps/AppIcon"
import { removeAppGroup, useAppComposer, type ContextGroup } from "@/stores/mcp-app-context"

/**
 * What an open app has put into the conversation's context (a draw.io
 * selection, a workflow node…), as removable chips above the composer.
 *
 * Same strip and chip shape as {@link SelectedTextTray}: the app's logo and
 * name say where it came from, the label says what it is. The app keeps it up
 * to date, so there is nothing to click to "ask about" it — the next message
 * carries it (see `ChatPanel.handleSubmit` → `contextFiles`).
 */
export function AppContextTray({ tabId }: { tabId: string }) {
  const groups = useAppComposer((s) => s.groups[tabId])
  if (!groups?.length) return null
  return (
    <div className="flex flex-wrap gap-1.5 px-1 pb-1.5">
      {groups.map((g) => (
        <AppContextChip key={g.key} tabId={tabId} group={g} />
      ))}
    </div>
  )
}

function AppContextChip({ tabId, group }: { tabId: string; group: ContextGroup }) {
  const app = useAppInfo(group.appId, group.nodeId)
  const appName = app.title ?? group.appTitle
  const label = group.hidden ? "Context attached" : group.title
  return (
    <div
      title={appName ? `${appName}: ${label}` : label}
      className="group flex min-w-0 max-w-full items-center gap-1.5 rounded-lg border border-border/50 bg-muted/20 py-1 pl-1.5 pr-1 text-xs dark:border-border/35"
    >
      <AppIcon src={app.icon} className="size-4" />
      {appName && <span className="shrink-0 text-muted-foreground">{appName}</span>}
      {group.thumbnail && <img src={group.thumbnail} alt="" className="size-4 shrink-0 rounded object-cover" />}
      <span className="min-w-0 max-w-[200px] truncate text-foreground">{label}</span>
      <button
        type="button"
        onClick={() => removeAppGroup(tabId, group.key)}
        aria-label={`Remove ${label}`}
        title="Remove from message"
        className="flex h-4 w-4 shrink-0 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-row-hover hover:text-foreground"
      >
        <X className="h-3 w-3" />
      </button>
    </div>
  )
}
