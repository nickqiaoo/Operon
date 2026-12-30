import { useEffect, useMemo, useState } from 'react'
import { MessageCircle } from 'lucide-react'
import { LogoImage } from '@/components/icons/LogoImage'
import { providerLogo } from '@/lib/provider-logos'
import { useIntl } from 'react-intl'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { Command, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { useChatSearch, useRecentChats } from '@/lib/chat-queries'
import { useDirectoryMachines } from '@/components/coordinator/Directory'
import { openFocusChat } from '@/lib/active-focus'
import { chatKey } from '@/lib/chat-ref'
import { toast } from 'sonner'
import { useProjectStore } from '@/stores/project-store'
import { useRelativeTime } from '@/hooks/useRelativeTime'
import { cn } from '@/lib/utils'

function highlighted(text: string) {
  return text.split(/(\u0001[^\u0002]*\u0002)/u).map((piece, index) =>
    piece.startsWith('\u0001') ? (
      <mark key={index} className="bg-transparent font-medium text-foreground">
        {piece.slice(1, -1)}
      </mark>
    ) : (
      piece
    ),
  )
}

export function ChatSearchDialog({
  onOpen,
  onClose,
}: {
  onOpen: (chat: { id: number; tp: string; title: string }, workspaceId?: number) => void
  onClose: () => void
}) {
  const intl = useIntl()
  const relativeTime = useRelativeTime()
  const [input, setInput] = useState('')
  const [q, setQ] = useState('')
  useEffect(() => {
    const timer = setTimeout(() => setQ(input.trim()), 150)
    return () => clearTimeout(timer)
  }, [input])
  const projects = useProjectStore((s) => s.projects)
  const workspaceNames = useMemo(
    () =>
      new Map(
        projects.flatMap((project) => project.workspaces.map((workspace) => [workspace.id, workspace.name] as const)),
      ),
    [projects],
  )
  const recent = useRecentChats()
  const { machines } = useDirectoryMachines()
  const search = useChatSearch(q, machines)
  const searching = Boolean(input.trim())
  const rows = searching
    ? (search.data ?? [])
    : (recent.data ?? []).slice(0, 15).map((chat) => ({
        ...chat,
        nodeId: undefined,
        machine: undefined,
        chatId: chat.id,
        snippet: '',
        workspaceName: chat.workspaceId == null ? '' : workspaceNames.get(chat.workspaceId),
      }))
  const query = searching ? search : recent
  const title = intl.formatMessage({ id: 'chatSearch.title', defaultMessage: 'Search all chats' })
  // Only ever shown in place of the list: a status line above results that are
  // still on screen (kept while the next query loads) would push them down.
  const status = rows.length
    ? ''
    : query.isError
      ? intl.formatMessage({ id: 'chatSearch.error', defaultMessage: 'Could not load conversations' })
      : query.isFetching || input.trim() !== q
        ? intl.formatMessage({ id: 'chatSearch.loading', defaultMessage: 'Loading…' })
        : intl.formatMessage({ id: 'chatSearch.empty', defaultMessage: 'No results' })
  const pattern = searching && q ? new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi') : null
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      {/* Pinned from the top, not centred: the list grows and shrinks as results
        arrive, and a centred dialog would move the search box with it. */}
      <DialogContent
        aria-describedby={undefined}
        showCloseButton={false}
        className="top-[18vh] translate-y-0 gap-0 overflow-hidden rounded-xl border-border/60 p-0 shadow-modal sm:max-w-2xl dark:border-border/35"
      >
        <DialogTitle className="sr-only">{title}</DialogTitle>
        {/* The input row is as tall as a one-line result, and its icon and text
          line up with the rows' (16px icon inset, 40px text inset). */}
        <Command
          shouldFilter={false}
          label={title}
          className="**:data-[slot=command-input-wrapper]:h-11 **:data-[slot=command-input-wrapper]:px-4"
        >
          <CommandInput
            value={input}
            onValueChange={setInput}
            placeholder={title}
            aria-label={title}
            className="h-11"
          />
          <CommandList className="max-h-[min(420px,60vh)] p-2">
            {status && (
              <div role="status" className="flex h-11 items-center px-2 text-sm text-muted-foreground">
                {status}
              </div>
            )}
            {rows.map((row) => {
              const logo = providerLogo(row.providerId)
              const key = chatKey(row)
              return (
                <CommandItem
                  key={key}
                  value={key}
                  className={cn(
                    'items-start gap-2 rounded-lg px-2 hover:bg-row-hover data-[selected=true]:bg-row-selected',
                    row.snippet ? 'py-2' : 'py-3',
                  )}
                  onSelect={() => {
                    onClose()
                    if (!row.nodeId)
                      return onOpen({ id: row.chatId, title: row.title, tp: 'chat' }, row.workspaceId ?? undefined)
                    void openFocusChat(
                      {
                        ...row,
                        key,
                        group: 'recent',
                        providerId: row.providerId ?? undefined,
                        projectId: null,
                        workspaceId: row.workspaceId ?? null,
                        at: row.updatedAt,
                      },
                      () => {},
                    ).catch(() =>
                      toast.error(
                        intl.formatMessage({ id: 'chatSearch.error', defaultMessage: 'Could not load conversations' }),
                      ),
                    )
                  }}
                >
                  {logo ? (
                    <LogoImage logo={logo} alt={row.providerId ?? ''} className="mt-0.5 size-4 shrink-0" />
                  ) : (
                    <MessageCircle className="mt-0.5 size-4" />
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="flex items-baseline gap-3">
                      <span className="min-w-0 flex-1 truncate">
                        {pattern ? highlighted(row.title.replace(pattern, '\u0001$&\u0002')) : row.title}
                      </span>
                      <span className="max-w-48 shrink-0 truncate text-xs text-muted-foreground">
                        {[
                          machines.length > 1 && row.machine,
                          row.workspaceName,
                          relativeTime(row.updatedAt, { compact: true }),
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </span>
                    </div>
                    {row.snippet && (
                      <div className="mt-0.5 truncate text-xs text-muted-foreground">{highlighted(row.snippet)}</div>
                    )}
                  </div>
                </CommandItem>
              )
            })}
          </CommandList>
        </Command>
      </DialogContent>
    </Dialog>
  )
}
