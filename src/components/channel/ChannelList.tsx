import { Loading, LoadFailed } from '@/components/ui/load-state'
import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { toast } from 'sonner'
import { FormattedMessage, useIntl } from 'react-intl'
import { Archive, ArchiveRestore, ChevronRight, Folder, Hash, Plus } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { ScrollArea } from '@/components/ui/scroll-area'
import { useChannelStore, useScopedChannelStore } from '@/stores/channel-store'
import { useChatNodeId } from '@/lib/chat-api-context'
import { projectsOn, useProjectStore } from '@/stores/project-store'
import { useNavigationStore } from '@/stores/navigation-store'
import { channelProjectFilterKey, useProjectFilter } from '@/components/project/ProjectFilterSelect'
import { attentionOf, hasUnread, useChannelUnreadMap } from '@/lib/channel-queries'
import { UNREAD_CAP } from '@/types/channel'
import { Input } from '@/components/ui/input'
import { SearchInput } from '@/components/ui/search-input'
import { EmptyState } from '@/components/ui/empty-state'

export function useLocalChannelList(enabled: boolean, refresh = false) {
  const loadChannels = useChannelStore((s) => s.loadChannels)
  return useQuery({
    queryKey: ['local-channel-list'],
    enabled,
    staleTime: 10_000,
    refetchInterval: refresh ? 60_000 : false,
    queryFn: async () => {
      await loadChannels(null)
      return true
    },
  })
}

interface ChannelListProps {
  /** On screen: loads the channels the first time. */
  shown: boolean
}

export function ChannelList({ shown }: ChannelListProps) {
  const intl = useIntl()
  const channels = useScopedChannelStore((s) => s.channels)
  const searchLabel = intl.formatMessage({ id: 'channel.search', defaultMessage: 'Search channels' })
  const [search, setSearch] = useState('')
  const query = search.trim().replace(/^#/, '').toLowerCase()
  const archivedChannels = useScopedChannelStore((s) => s.archivedChannels)
  const setChannelArchived = useScopedChannelStore((s) => s.setChannelArchived)
  const [archiveId, setArchiveId] = useState<number | null>(null)
  const [saving, setSaving] = useState(false)
  const target = channels.find((c) => c.id === archiveId)
  const archiveLabel = intl.formatMessage({ id: 'channel.archiveChannel', defaultMessage: 'Archive channel' })
  const nodeId = useChatNodeId()
  const projects = useProjectStore((s) => projectsOn(s, nodeId))
  const showMain = useNavigationStore((s) => s.showMain)
  const [projectFilter] = useProjectFilter(channelProjectFilterKey(nodeId), nodeId)
  const [creatingIn, setCreatingIn] = useState<number | null>()
  const standalone = intl.formatMessage({ id: 'channel.noRepository', defaultMessage: 'No repository' })
  const unreadByChannel = useChannelUnreadMap()

  // Remote lists are already loaded by ChannelScope.
  const localList = useLocalChannelList(!nodeId && shown)
  const projectsLoaded = useProjectStore((s) => s.projectsLoaded)

  // Projects with channels, in the sidebar's order. A project picked in the filter
  // shows even while empty, so its "+" is there to start one.
  const groups = useMemo(() => {
    const visible =
      projectFilter == null
        ? [{ id: null, name: standalone }, ...projects]
        : projects.filter((p) => p.id === projectFilter)
    return visible
      .map((p) => ({
        project: p,
        channels: channels.filter((c) => c.projectId === p.id && c.name.toLowerCase().includes(query)),
      }))
      .filter((g) => g.channels.length > 0 || (!query && projectFilter != null && g.project.id === projectFilter))
  }, [projects, channels, projectFilter, standalone, query])

  const open = (channelId: number) => {
    showMain({ kind: 'board', view: 'channels', nodeId, channelId })
  }

  const archived = archivedChannels.filter(
    (c) => (projectFilter == null || c.projectId === projectFilter) && c.name.toLowerCase().includes(query),
  )
  const changeArchive = async (id: number, archive: boolean) => {
    setSaving(true)
    try {
      await setChannelArchived(id, archive)
      setArchiveId(null)
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Failed to update channel')
    } finally {
      setSaving(false)
    }
  }

  return (
    <>
      <SearchInput
        className="mx-2 mb-2 shrink-0"
        aria-label={searchLabel}
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        placeholder={searchLabel}
      />
      <ScrollArea
        className="min-h-0 flex-1 [&>[data-slot=scroll-area-viewport]>div]:!block [&>[data-slot=scroll-area-viewport]>div]:!min-w-0"
        viewportClassName="scroll-fade-y [--scroll-fade-gutter:0px]"
      >
        <div className="space-y-2 pb-3 pt-2">
          {groups.length === 0 && !nodeId && localList.isLoadingError ? (
            <LoadFailed retry={localList.refetch} />
          ) : groups.length === 0 && !nodeId && (localList.isPending || !projectsLoaded) ? (
            <Loading />
          ) : (
            groups.length === 0 &&
            archived.length === 0 && (
              <EmptyState
                title={
                  query ? (
                    <FormattedMessage id="chatSearch.empty" defaultMessage="No results" />
                  ) : (
                    <FormattedMessage id="channel.noChannels" defaultMessage="No channels yet" />
                  )
                }
              />
            )
          )}
          {groups.map(({ project, channels: list }) => (
            <div key={project.id ?? 'none'} className="group/project px-2">
              <div className="relative mb-0.5 flex items-center gap-1.5 rounded-lg py-1 pl-2 pr-1 text-sm font-medium text-foreground/80 [@media(pointer:coarse)]:py-2">
                <Folder className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.5} aria-hidden />
                <span className="min-w-0 flex-1 truncate" title={project.name}>
                  {project.name}
                </span>
                <button
                  type="button"
                  onClick={() => setCreatingIn(project.id)}
                  className="flex size-5 shrink-0 items-center justify-center rounded-md text-muted-foreground opacity-0 transition-opacity hover:bg-accent-hover hover:text-foreground focus-visible:opacity-100 group-hover/project:opacity-100 [@media(hover:none)]:opacity-100"
                  title={intl.formatMessage(
                    { id: 'channel.newChannelIn', defaultMessage: 'New channel in {project}' },
                    { project: project.name },
                  )}
                  aria-label={intl.formatMessage(
                    { id: 'channel.newChannelIn', defaultMessage: 'New channel in {project}' },
                    { project: project.name },
                  )}
                >
                  <Plus className="size-3.5" strokeWidth={1.5} />
                </button>
              </div>

              {creatingIn === project.id && (
                <InlineChannelName
                  projectId={project.id}
                  onDone={(channelId) => {
                    setCreatingIn(undefined)
                    if (channelId != null) open(channelId)
                  }}
                />
              )}

              <div className="space-y-0.5">
                {list.map((channel) => {
                  const entry = unreadByChannel.get(channel.id)
                  const attention = attentionOf(entry)
                  const unread = hasUnread(entry)
                  const mainCount = entry?.unread ?? 0
                  return (
                    <div key={channel.id} className="group/row relative">
                      <button
                        type="button"
                        onClick={() => open(channel.id)}
                        className={cn(
                          'flex w-full min-w-0 items-center gap-2 rounded-lg py-1 pl-5 pr-8 [@media(hover:none)]:pr-14 text-left text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/50 [@media(pointer:coarse)]:py-2',
                          unread || attention > 0
                            ? 'font-semibold text-foreground hover:bg-row-hover'
                            : 'font-medium text-foreground/70 hover:bg-row-hover hover:text-foreground',
                        )}
                      >
                        <Hash className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.5} />
                        <span className="min-w-0 flex-1 truncate">{channel.name}</span>
                        {/* Waiting on you: amber count. Else main-timeline messages get a
                            count; unread only in threads, a dot. Hidden on hover,
                            where the archive button takes this spot — at once, not
                            faded: both fading in the same spot showed them overlapping
                            for the length of the transition. */}
                        {(attention > 0 || unread) && (
                          <span className="absolute right-2 [@media(hover:none)]:right-8 top-1/2 -translate-y-1/2 group-hover/row:invisible group-has-[[data-archive]:focus-visible]/row:invisible">
                            {attention > 0 ? (
                              <span className="block min-w-4 rounded-full bg-accent-warm px-1 text-center text-[10px] font-medium leading-4 tabular-nums text-white">
                                {attention > 99 ? '99+' : attention}
                              </span>
                            ) : mainCount > 0 ? (
                              <span className="text-[11px] font-medium tabular-nums text-tint">
                                {mainCount >= UNREAD_CAP ? '99+' : mainCount}
                              </span>
                            ) : (
                              <span className="block size-1.5 rounded-full bg-tint" />
                            )}
                          </span>
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => setArchiveId(channel.id)}
                        data-archive
                        className="absolute right-1.5 top-1/2 flex size-5 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground opacity-0 transition-opacity hover:bg-accent-hover hover:text-foreground focus-visible:opacity-100 group-hover/row:opacity-100 [@media(hover:none)]:opacity-100"
                        title={archiveLabel}
                        aria-label={archiveLabel}
                      >
                        <Archive className="size-3.5" strokeWidth={1.5} />
                      </button>
                    </div>
                  )
                })}
              </div>
            </div>
          ))}
          {archived.length > 0 && (
            <details open={query ? true : undefined} className="group/archive mx-2 text-sm text-muted-foreground">
              <summary className="flex cursor-pointer list-none items-center gap-2 rounded-lg px-2 py-1 hover:bg-row-hover">
                <ChevronRight className="size-4 group-open/archive:rotate-90" />
                <FormattedMessage
                  id="channel.archivedChannels"
                  defaultMessage="Archived channels ({count})"
                  values={{ count: archived.length }}
                />
              </summary>
              {archived.map((channel) => (
                <div key={channel.id} className="flex items-center gap-2 pl-5 pr-1 py-1">
                  <div className="min-w-0 flex-1">
                    <div className="truncate" title={channel.name}>
                      #{channel.name}
                    </div>
                    <div className="truncate text-xs">
                      {projects.find((p) => p.id === channel.projectId)?.name ?? standalone}
                    </div>
                  </div>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    disabled={saving}
                    aria-label={intl.formatMessage(
                      { id: 'channel.list.restoreNamed', defaultMessage: 'Restore #{name}' },
                      { name: channel.name },
                    )}
                    title={intl.formatMessage({ id: 'channel.list.restore', defaultMessage: 'Restore channel' })}
                    onClick={() => void changeArchive(channel.id, false)}
                  >
                    <ArchiveRestore />
                  </Button>
                </div>
              ))}
            </details>
          )}
        </div>
      </ScrollArea>
      <Dialog
        open={!!target}
        onOpenChange={(open) => {
          if (!open && !saving) setArchiveId(null)
        }}
      >
        <DialogContent className="sm:max-w-sm" showCloseButton={false}>
          <DialogHeader>
            <DialogTitle className="break-words">
              <FormattedMessage
                id="channel.archiveTitle"
                defaultMessage="Archive #{name}?"
                values={{ name: target?.name }}
              />
            </DialogTitle>
            <DialogDescription>
              <FormattedMessage
                id="channel.archiveDescription"
                defaultMessage="Messages, threads, and members will be kept. You can restore this channel from Archived channels."
              />
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button size="sm" variant="ghost" className="h-8" disabled={saving} onClick={() => setArchiveId(null)}>
              <FormattedMessage id="common.cancel" defaultMessage="Cancel" />
            </Button>
            <Button
              size="sm"
              variant="secondary"
              className="h-8"
              disabled={saving}
              onClick={() => target && void changeArchive(target.id, true)}
            >
              <FormattedMessage id="channel.archive" defaultMessage="Archive" />
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}

/** Name a new channel right under its project's heading. */
function InlineChannelName({
  projectId,
  onDone,
}: {
  projectId: number | null
  onDone: (channelId: number | null) => void
}) {
  const intl = useIntl()
  const createChannel = useScopedChannelStore((s) => s.createChannel)
  const [name, setName] = useState('')

  const submit = async () => {
    const trimmed = name.trim()
    if (!trimmed) return
    try {
      const channel = await createChannel(projectId, trimmed)
      onDone(channel.id)
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Failed to create channel')
    }
  }

  return (
    <div className="pb-1 pl-3">
      <Input
        autoFocus
        value={name}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) void submit()
          if (e.key === 'Escape') {
            e.preventDefault()
            onDone(null)
          }
        }}
        onBlur={() => {
          if (!name.trim()) onDone(null)
        }}
        placeholder={intl.formatMessage({ id: 'channel.newChannelPlaceholder', defaultMessage: 'channel-name' })}
        className="h-8 px-2.5"
      />
    </div>
  )
}
