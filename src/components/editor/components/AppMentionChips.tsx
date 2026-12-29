import { FormattedMessage, useIntl } from 'react-intl'
import { Package, X } from 'lucide-react'
import { AppIcon } from '@/components/mcp-apps/AppIcon'
import { cn } from '@/lib/utils'

export interface AppMentionItem {
  kind?: 'plugin' | 'resource'
  /** Unique key: `plugin:<id>` for plugins, or resource URI returned by the app's search tool. */
  path: string
  /** Display title of the referenced plugin or resource. */
  name: string
  /** Human-readable app/plugin name (e.g. `Canvas Workflows`, `Notion`). */
  app: string
  pluginId?: string
  appId?: string
  appIcon?: string
  description?: string
}

export function formatAppMentionLine(item: AppMentionItem): string {
  const detail = item.description ? ` — ${item.description}` : ''
  if (item.kind === 'plugin') {
    return `Plugin: ${item.name} (${item.pluginId ?? item.app})${detail}`
  }
  return `${item.name} (${item.path})${detail}`
}

export function appMentionToFile(item: AppMentionItem) {
  if (item.kind === 'plugin') {
    const detail = item.description ? ` — ${item.description}` : ''
    const content = `Use the "${item.name}" plugin (${item.pluginId ?? item.app})${detail}.`
    return {
      type: 'file' as const,
      id: `app-mention:${item.path}`,
      filename: `Plugin · ${item.name}`,
      mediaType: 'text/markdown',
      url: 'data:text/markdown;charset=utf-8,' + encodeURIComponent(content),
      content,
      asText: true,
    }
  }
  const content = formatAppMentionLine(item)
  return {
    type: 'file' as const,
    id: `app-mention:${item.path}`,
    filename: `${item.app} · ${item.name}`,
    mediaType: 'text/markdown',
    url: 'data:text/markdown;charset=utf-8,' + encodeURIComponent(content),
    content,
    asText: true,
  }
}

interface AppMentionChipsProps {
  items: AppMentionItem[]
  activeScopePath?: string | null
  pendingTabScope?: { chipPath: string; searchHint?: string } | null
  onActivatePendingScope?: () => void
  onRemove: (path: string) => void
}

export function AppMentionChips({
  items,
  activeScopePath = null,
  pendingTabScope = null,
  onActivatePendingScope,
  onRemove,
}: AppMentionChipsProps) {
  const intl = useIntl()
  if (items.length === 0) return null

  return (
    <>
      {items.map((item) => {
        const isActiveScope = activeScopePath === item.path
        const showTabHint = pendingTabScope?.chipPath === item.path && !isActiveScope
        return (
          <span key={item.path} className="inline-flex max-w-full items-center gap-1.5">
            <span
              title={item.kind === 'plugin' ? item.name : `${item.app}: ${item.name}`}
              data-testid={item.kind === 'plugin' ? 'plugin-mention-chip' : 'app-mention-chip'}
              className={cn(
                'inline-flex h-6 max-w-full items-center gap-1 rounded-md px-0.5 text-base font-medium leading-6 text-status-info transition-colors md:text-sm',
                isActiveScope ? 'bg-status-info/12 px-1.5' : 'hover:bg-status-info/10',
              )}
            >
              {item.appIcon ? (
                <AppIcon src={item.appIcon} className="size-4" />
              ) : item.kind === 'plugin' ? (
                <Package className="size-3.5 shrink-0" />
              ) : (
                <AppIcon src={undefined} className="size-3.5 text-status-info" />
              )}
              <span className="min-w-0 max-w-[200px] truncate">{item.name}</span>
              <button
                type="button"
                onClick={() => onRemove(item.path)}
                aria-label={intl.formatMessage({ id: 'common.removeNamed', defaultMessage: 'Remove {name}' }, { name: item.name })}
                className="flex size-4 shrink-0 items-center justify-center rounded text-status-info/55 transition-colors hover:bg-status-info/15 hover:text-status-info"
              >
                <X className="size-3" />
              </button>
            </span>
            {showTabHint && (
              <button
                type="button"
                data-testid="mention-tab-hint"
                onMouseDown={(e) => e.preventDefault()}
                onClick={onActivatePendingScope}
                className="inline-flex items-center rounded-md bg-muted/50 px-1.5 py-0.5 text-[11px] font-normal text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              >
                {pendingTabScope.searchHint ? (
                  <FormattedMessage
                    id="editor.mention.tabHintWithSearchHint"
                    defaultMessage="Press Tab to search {searchHint}"
                    values={{ searchHint: pendingTabScope.searchHint }}
                  />
                ) : (
                  <FormattedMessage
                    id="editor.mention.tabHint"
                    defaultMessage="Press Tab to search"
                  />
                )}
              </button>
            )}
          </span>
        )
      })}
    </>
  )
}
