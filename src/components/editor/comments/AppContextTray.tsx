import { useMemo } from 'react'
import { useIntl } from 'react-intl'
import { X } from 'lucide-react'
import { AppIcon, useAppInfo } from '@/components/mcp-apps/AppIcon'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { attachedGroups, removeAppGroup, useAppComposer, type ContextGroup } from '@/stores/mcp-app-context'

/**
 * What an open app has put into the conversation's context (a draw.io
 * selection, the slide on screen…), as removable chips above the composer.
 *
 * Same strip and chip shape as {@link SelectedTextTray}: the app's logo says
 * where it came from, the label says what it is. The app keeps it up to date
 * and the next message carries it (see `useComposerSubmit` →
 * `contextFiles`); clicking a chip shows exactly the text that will be sent.
 */
export function AppContextTray({ tabId }: { tabId: string }) {
  const all = useAppComposer((s) => s.groups)
  const details = useAppComposer((s) => s.details)
  const dismissed = useAppComposer((s) => s.dismissed)
  const groups = useMemo(
    () => attachedGroups({ groups: all, details, dismissed }, tabId),
    [all, details, dismissed, tabId],
  )
  if (!groups.length) return null
  return (
    <div className="flex flex-wrap gap-1.5 px-1 pb-1.5">
      {groups.map((g) => (
        <AppContextChip key={g.key} tabId={tabId} group={g} />
      ))}
    </div>
  )
}

function AppContextChip({ tabId, group }: { tabId: string; group: ContextGroup }) {
  const intl = useIntl()
  const app = useAppInfo(group.appId, group.nodeId)
  const appName = app.title ?? group.appTitle
  const label = group.hidden
    ? intl.formatMessage({ id: 'appContext.attached', defaultMessage: 'Context attached' })
    : group.title
  return (
    <div className="group flex min-w-0 max-w-full items-center rounded-lg border border-border/50 bg-muted/20 pr-1 text-xs dark:border-border/35">
      <Popover>
        <PopoverTrigger asChild>
          <button
            type="button"
            title={intl.formatMessage({ id: 'appContext.show', defaultMessage: 'Show what will be sent' })}
            className="flex min-w-0 items-center gap-1.5 rounded-lg py-1 pl-1.5 pr-1.5 transition-colors hover:bg-row-hover data-[state=open]:bg-row-selected"
          >
            <AppIcon src={app.icon} className="size-4" />
            {/* A label that follows the app already says what it is about. */}
            {appName && !group.contextKey && <span className="shrink-0 text-muted-foreground">{appName}</span>}
            {group.thumbnail && <img src={group.thumbnail} alt="" className="size-4 shrink-0 rounded object-cover" />}
            <span className="min-w-0 max-w-[360px] truncate text-foreground">{label}</span>
          </button>
        </PopoverTrigger>
        <PopoverContent side="top" align="start" className="w-96 max-w-[calc(100vw-2rem)] p-0 text-xs">
          <div className="border-b border-border/40 px-3 py-2 text-muted-foreground">
            {appName
              ? intl.formatMessage(
                  { id: 'appContext.sentFrom', defaultMessage: 'Sent with your next message, from {app}' },
                  { app: appName },
                )
              : intl.formatMessage({ id: 'appContext.sent', defaultMessage: 'Sent with your next message' })}
          </div>
          <pre className="max-h-72 overflow-y-auto whitespace-pre-wrap break-words px-3 py-2 font-mono text-xs leading-relaxed text-foreground code-scrollbar">
            {group.text}
          </pre>
        </PopoverContent>
      </Popover>
      <button
        type="button"
        onClick={() => removeAppGroup(tabId, group.key)}
        aria-label={intl.formatMessage({ id: 'appContext.remove', defaultMessage: 'Remove {label}' }, { label })}
        title={intl.formatMessage({ id: 'appContext.removeHint', defaultMessage: 'Remove from message' })}
        className="ml-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-row-hover hover:text-foreground"
      >
        <X className="h-3 w-3" />
      </button>
    </div>
  )
}
