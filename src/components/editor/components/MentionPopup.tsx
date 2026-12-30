import { createPortal } from 'react-dom'
import { FormattedMessage } from 'react-intl'
import { VscFolder } from 'react-icons/vsc'
import { Lightbulb, Package, Target } from 'lucide-react'
import { SkillIcon } from '@/components/icons/SkillIcon'
import { cn } from '@/lib/utils'
import { getFileIcon } from '@/components/FileIcon'
import { AppIcon } from '@/components/mcp-apps/AppIcon'
import type { FileEntry, MentionEntryKind, MentionSearchScope } from '../hooks/useMentionSuggestions'
import { useEffect, useRef } from 'react'

interface MentionPopupProps {
  isOpen: boolean
  suggestions: FileEntry[]
  selectedIndex: number
  loading: boolean
  activeScope?: MentionSearchScope | null
  anchorRef: React.RefObject<HTMLElement | null>
  getDisplayPath?: (entry: FileEntry) => string
  onSelect: (entry: FileEntry) => void
  onHover: (index: number) => void
  onDismiss?: () => void
}

const getRightPathLabel = (displayPath: string, entryName: string) => {
  const normalizedPath = displayPath.replace(/\\/g, '/')
  const normalizedName = entryName.replace(/\\/g, '/')

  if (normalizedPath === normalizedName) return './'

  const suffix = `/${normalizedName}`
  if (normalizedPath.endsWith(suffix)) {
    const parentPath = normalizedPath.slice(0, -suffix.length)
    return parentPath.length > 0 ? parentPath : './'
  }

  return normalizedPath
}

export function entryKind(entry: FileEntry): MentionEntryKind {
  return entry.kind ?? (entry.app ? 'app-resource' : 'file')
}

export function mentionDescription(entry: FileEntry, displayPath: string) {
  return entryKind(entry) === 'file' ? getRightPathLabel(displayPath, entry.name) : (entry.description ?? '')
}

/** The same artwork is used in the desktop popup and the iOS composer. */
export function mentionIcon(entry: FileEntry) {
  if (entry.action) return entry.action.id === 'goal' ? <Target className="size-4" /> : <Lightbulb className="size-4" />
  switch (entryKind(entry)) {
    case 'plugin':
      return entry.appIcon ? <AppIcon src={entry.appIcon} className="size-4" /> : <Package className="size-3.5" />
    case 'skill':
      return <SkillIcon className="size-3.5" />
    case 'app-resource':
      return <AppIcon src={entry.appIcon} className="size-4" />
    default:
      return entry.isDirectory ? <VscFolder className="size-4" /> : getFileIcon(entry.name, 'size-4')
  }
}

export function MentionPopup({
  isOpen,
  suggestions,
  selectedIndex,
  loading,
  activeScope = null,
  anchorRef,
  getDisplayPath,
  onSelect,
  onHover,
  onDismiss,
}: MentionPopupProps) {
  const panelRef = useRef<HTMLDivElement>(null)
  const itemRefs = useRef<Map<number, HTMLButtonElement>>(new Map())

  // Scroll selected item into view
  useEffect(() => {
    const el = itemRefs.current.get(selectedIndex)
    el?.scrollIntoView({ block: 'nearest' })
  }, [selectedIndex])

  // Dismiss when clicking anywhere outside the popup and its composer anchor
  useEffect(() => {
    if (!isOpen || !onDismiss) return
    const handler = (e: MouseEvent) => {
      const target = e.target as Node
      if (panelRef.current?.contains(target)) return
      if (anchorRef.current?.contains(target)) return
      onDismiss()
    }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [isOpen, anchorRef, onDismiss])

  if (!isOpen || (!activeScope && !loading && suggestions.length === 0)) return null

  const anchor = anchorRef.current
  if (!anchor) return null

  const rect = anchor.getBoundingClientRect()
  if (rect.width === 0 && rect.height === 0) return null
  const bottom = window.innerHeight - rect.top + 4
  const left = rect.left

  return createPortal(
    <div
      ref={panelRef}
      data-testid="mention-popup"
      onMouseDown={(e) => e.preventDefault()}
      style={{ left, bottom, maxWidth: Math.min(440, window.innerWidth - left - 16) }}
      className={cn(
        'fixed z-50 origin-bottom transition duration-150 ease-out',
        isOpen ? 'opacity-100 scale-100 translate-y-0' : 'opacity-0 scale-95 translate-y-1 pointer-events-none',
      )}
    >
      <div className="min-w-[280px] rounded-xl border border-border/40 bg-background/95 p-1 shadow-float backdrop-blur-lg">
        {activeScope && (
          <div className="flex items-center justify-between gap-2 border-b border-border/40 px-3 py-1.5 text-[11px] text-muted-foreground">
            <span className="flex min-w-0 items-center gap-1.5 font-medium text-foreground/80">
              {activeScope.icon ? (
                <AppIcon src={activeScope.icon} className="size-3.5" />
              ) : (
                <Package className="size-3.5 shrink-0 text-muted-foreground" />
              )}
              <span className="truncate">{activeScope.title}</span>
            </span>
            <span className="shrink-0 text-[10px] text-muted-foreground">Esc</span>
          </div>
        )}
        <div className="max-h-64 overflow-y-auto scrollbar-none">
          {loading && suggestions.length === 0 && (
            <div className="px-3 py-3 text-center text-xs text-muted-foreground">
              <FormattedMessage id="common.loading" defaultMessage="Loading…" />
            </div>
          )}
          {suggestions.map((entry, index) => {
            const kind = entryKind(entry)
            const prevKind = index > 0 ? entryKind(suggestions[index - 1]) : null
            const showGroupHeader = !activeScope && kind !== prevKind
            const displayPath = getDisplayPath ? getDisplayPath(entry) : entry.path
            const rightLabel = mentionDescription(entry, displayPath)
            return (
              <div key={`${kind}:${entry.path}`}>
                {showGroupHeader && (
                  <div className="px-3 py-1.5 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                    {kind === 'action' ? (
                      <FormattedMessage id="editor.mention.actions" defaultMessage="Actions" />
                    ) : kind === 'plugin' ? (
                      <FormattedMessage id="editor.mention.plugins" defaultMessage="Plugins" />
                    ) : kind === 'skill' ? (
                      <FormattedMessage id="editor.mention.skills" defaultMessage="Skills" />
                    ) : kind === 'app-resource' ? (
                      entry.app
                    ) : (
                      <FormattedMessage id="editor.mention.paths" defaultMessage="Paths" />
                    )}
                  </div>
                )}
                <button
                  ref={(el) => {
                    if (el) itemRefs.current.set(index, el)
                    else itemRefs.current.delete(index)
                  }}
                  type="button"
                  data-testid="mention-option"
                  data-mention-kind={kind}
                  data-mention-path={entry.path}
                  aria-pressed={entry.action?.active}
                  disabled={entry.action?.disabled}
                  onClick={() => onSelect(entry)}
                  onMouseEnter={() => onHover(index)}
                  className={cn(
                    'grid w-full items-center gap-2 rounded-lg px-3 py-1.5 text-left text-sm transition-colors disabled:opacity-50',
                    entry.action
                      ? 'grid-cols-[1rem_auto_minmax(0,1fr)]'
                      : rightLabel
                        ? 'grid-cols-[1rem_minmax(0,auto)_minmax(0,1fr)]'
                        : 'grid-cols-[1rem_minmax(0,1fr)]',
                    index === selectedIndex ? 'bg-muted/80 text-foreground' : 'hover:bg-row-hover text-foreground/80',
                  )}
                >
                  <span className="flex size-4 shrink-0 items-center justify-center text-muted-foreground">
                    {mentionIcon(entry)}
                  </span>
                  <span className="min-w-0 truncate leading-5 font-medium">{entry.name}</span>
                  {rightLabel && (
                    <span
                      className={cn(
                        'min-w-0 truncate leading-5 text-muted-foreground',
                        entry.action ? 'text-xs' : 'text-right text-[11px]',
                      )}
                    >
                      {rightLabel}
                    </span>
                  )}
                </button>
              </div>
            )
          })}
          {!loading && suggestions.length === 0 && (
            <div className="px-3 py-3 text-center text-xs text-muted-foreground">
              <FormattedMessage id="editor.mention.noMatches" defaultMessage="No results found" />
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body,
  )
}
