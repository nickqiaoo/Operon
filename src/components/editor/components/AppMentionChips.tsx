import { X } from 'lucide-react'
import { AppIcon } from '@/components/mcp-apps/AppIcon'

export interface AppMentionItem {
  /** Resource URI returned by the app's search tool (e.g. `workflow://workflows/8`). */
  path: string
  /** Display title of the referenced resource. */
  name: string
  /** Human-readable app name (e.g. `Canvas Workflows`). */
  app: string
  appId?: string
  appIcon?: string
  description?: string
}

export function formatAppMentionLine(item: AppMentionItem): string {
  const detail = item.description ? ` — ${item.description}` : ''
  return `${item.name} (${item.path})${detail}`
}

export function appMentionToFile(item: AppMentionItem) {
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
  onRemove: (path: string) => void
}

export function AppMentionChips({ items, onRemove }: AppMentionChipsProps) {
  if (items.length === 0) return null

  return (
    <>
      {items.map((item) => (
        <span
          key={item.path}
          title={`${item.app}: ${item.name}`}
          className="inline-flex max-w-full items-center gap-1.5 rounded-lg border border-border/50 bg-muted/40 py-0.5 pl-1.5 pr-1 text-xs font-medium text-foreground dark:border-border/35"
        >
          <AppIcon src={item.appIcon} className="size-3.5" />
          <span className="min-w-0 max-w-[180px] truncate">{item.name}</span>
          <button
            type="button"
            onClick={() => onRemove(item.path)}
            aria-label={`Remove ${item.name}`}
            className="flex size-4 shrink-0 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-row-hover hover:text-foreground"
          >
            <X className="size-3" />
          </button>
        </span>
      ))}
    </>
  )
}
