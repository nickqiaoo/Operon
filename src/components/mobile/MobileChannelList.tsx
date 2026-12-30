import { useId, useState } from 'react'
import { Archive, ArchiveRestore, ChevronRight, Ellipsis, Hash, Pin, PinOff, Search } from 'lucide-react'
import { FormattedMessage, useIntl } from 'react-intl'
import { toast } from 'sonner'
import { attentionOf, hasUnread, useChannelPreview, useChannelUnreadMap } from '@/lib/channel-queries'
import { useChatNodeId } from '@/lib/chat-api-context'
import { useSeen } from '@/hooks/useAttachmentSrc'
import { useRelativeTime } from '@/hooks/useRelativeTime'
import { machineStorageKey } from '@/lib/machine-storage'
import { cn } from '@/lib/utils'
import { useScopedChannelStore } from '@/stores/channel-store'
import { useCoordinatorUiStore } from '@/stores/coordinator-ui-store'
import { UNREAD_CAP, type Channel, type ChannelUnread } from '@/types/channel'
import { useMobileContentBottom, useMobileContentOffset } from './MobileHeader'
import { conversationPreview } from './MobileConversationRow'
import { MobileSheet } from './MobileSheet'

interface MobileChannelListProps {
  repositories: { id: number | null; name: string }[]
  projectFilter: number | null
  machine?: string
  search: string
  /** Left out where the native bar has the search field. */
  onSearch?: (query: string) => void
  onOpen: (id: number) => void
}

export function MobileChannelList({
  repositories,
  projectFilter,
  machine,
  search,
  onSearch,
  onOpen,
}: MobileChannelListProps) {
  const intl = useIntl()
  const top = useMobileContentOffset()
  const bottom = useMobileContentBottom()
  const channels = useScopedChannelStore((s) => s.channels)
  const archived = useScopedChannelStore((s) => s.archivedChannels)
  const setArchived = useScopedChannelStore((s) => s.setChannelArchived)
  const unread = useChannelUnreadMap()
  const pins = useCoordinatorUiStore((s) => s.pinnedChannels)
  const togglePin = useCoordinatorUiStore((s) => s.toggleChannelPin)
  const host = machineStorageKey(useChatNodeId())
  const key = (id: number) => host + ':' + id
  const [target, setTarget] = useState<Channel | null>(null)
  const [confirm, setConfirm] = useState(false)
  const [saving, setSaving] = useState(false)
  const query = search.trim().replace(/^#/, '').toLowerCase()
  const matches = (c: Channel) =>
    (projectFilter == null || c.projectId === projectFilter) && c.name.toLowerCase().includes(query)
  const visible = channels.filter(matches)
  const inactive = archived.filter(matches)
  const pinned = visible
    .filter((c) => pins.includes(key(c.id)))
    .sort((a, b) => pins.indexOf(key(a.id)) - pins.indexOf(key(b.id)))
  const repoName = (c: Channel) => repositories.find((r) => r.id === c.projectId)?.name
  const searchLabel = intl.formatMessage({ id: 'channel.search', defaultMessage: 'Search channels' })
  const close = () => {
    setTarget(null)
    setConfirm(false)
  }
  const changeArchive = async (id: number, archive: boolean) => {
    setSaving(true)
    try {
      await setArchived(id, archive)
      close()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Failed to update channel')
    } finally {
      setSaving(false)
    }
  }

  const group = (title: string, list: Channel[], isPinned = false) =>
    list.length > 0 && (
      <section key={isPinned ? 'pins' : (list[0].projectId ?? 'none')}>
        <h2 className="truncate px-3 pb-1 pt-3 text-[13px] font-medium text-muted-foreground">{title}</h2>
        {list.map((c) => (
          <ChannelRow
            key={c.id}
            channel={c}
            repository={isPinned ? repoName(c) : undefined}
            entry={unread.get(c.id)}
            onOpen={onOpen}
            onActions={setTarget}
          />
        ))}
      </section>
    )

  return (
    <div className="flex h-full flex-col" style={{ paddingTop: onSearch && top }}>
      {onSearch && (
        <label className="mx-4 my-1 flex shrink-0 items-center gap-2 rounded-xl bg-muted/50 px-3">
          <Search className="size-4 text-muted-foreground" />
          <input
            type="search"
            className="h-10 min-w-0 flex-1 bg-transparent text-base outline-none"
            aria-label={searchLabel}
            placeholder={searchLabel}
            value={search}
            onChange={(event) => onSearch(event.target.value)}
          />
        </label>
      )}
      <div
        className="min-h-0 flex-1 overflow-y-auto px-2"
        style={{
          paddingTop: onSearch ? undefined : `calc(${top} + 0.5rem)`,
          paddingBottom: `calc(${bottom} + 0.5rem)`,
        }}
      >
        {machine && <p className="truncate px-3 pt-1 text-xs text-muted-foreground">{machine}</p>}
        {group(intl.formatMessage({ id: 'mobile.channel.pinned', defaultMessage: 'Pinned' }), pinned, true)}
        {repositories.map((repo) =>
          group(
            repo.name,
            visible.filter((c) => c.projectId === repo.id && !pins.includes(key(c.id))),
          ),
        )}
        {!visible.length && !inactive.length && (
          <div className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center text-muted-foreground">
            <Hash className="size-6" />
            {query ? (
              <FormattedMessage id="chatSearch.empty" defaultMessage="No results" />
            ) : (
              <>
                <p className="text-base font-medium text-foreground">
                  <FormattedMessage id="mobile.channel.emptyTitle" defaultMessage="No channels yet" />
                </p>
                <p className="text-sm">
                  <FormattedMessage id="mobile.channel.emptyDesc" defaultMessage="Create one to start collaborating." />
                </p>
              </>
            )}
          </div>
        )}
        {inactive.length > 0 && (
          <details open={query ? true : undefined} className="group text-muted-foreground">
            <summary className="flex h-12 items-center gap-2 px-3 text-sm">
              <ChevronRight className="size-4 group-open:rotate-90" />
              <FormattedMessage
                id="channel.archivedChannels"
                defaultMessage="Archived channels ({count})"
                values={{ count: inactive.length }}
              />
            </summary>
            {inactive.map((c) => (
              <div key={c.id} className="flex min-h-mobile-row items-center pl-4">
                <div className="min-w-0 flex-1">
                  <div className="truncate">#{c.name}</div>
                  <div className="truncate text-xs">{repoName(c)}</div>
                </div>
                <button
                  type="button"
                  className="grid size-11 place-items-center text-tint"
                  disabled={saving}
                  aria-label={intl.formatMessage(
                    { id: 'mobile.channel.restore', defaultMessage: 'Restore #{name}' },
                    { name: c.name },
                  )}
                  onClick={() => void changeArchive(c.id, false)}
                >
                  <ArchiveRestore className="size-5" />
                </button>
              </div>
            ))}
          </details>
        )}
      </div>
      <MobileSheet
        open={!!target}
        onClose={() => {
          if (!saving) close()
        }}
        title={
          confirm
            ? intl.formatMessage(
                { id: 'channel.archiveTitle', defaultMessage: 'Archive #{name}?' },
                { name: target?.name },
              )
            : '#' + target?.name
        }
      >
        {target &&
          (confirm ? (
            <div className="space-y-3 px-2">
              <p className="text-sm text-muted-foreground">
                <FormattedMessage
                  id="channel.archiveDescription"
                  defaultMessage="Messages, threads, and members will be kept. You can restore this channel from Archived channels."
                />
              </p>
              <div className="flex justify-end gap-4">
                <button className="h-11 px-3" disabled={saving} onClick={close}>
                  <FormattedMessage id="common.cancel" defaultMessage="Cancel" />
                </button>
                <button
                  className="h-11 px-3 font-medium text-tint"
                  disabled={saving}
                  onClick={() => void changeArchive(target.id, true)}
                >
                  <FormattedMessage id="channel.archive" defaultMessage="Archive" />
                </button>
              </div>
            </div>
          ) : (
            <>
              <button
                className="flex h-12 w-full items-center gap-3 px-3"
                onClick={() => {
                  togglePin(key(target.id))
                  close()
                }}
              >
                {pins.includes(key(target.id)) ? (
                  <>
                    <PinOff className="size-5" />
                    <FormattedMessage id="mobile.channel.unpin" defaultMessage="Unpin channel" />
                  </>
                ) : (
                  <>
                    <Pin className="size-5" />
                    <FormattedMessage id="mobile.channel.pin" defaultMessage="Pin channel" />
                  </>
                )}
              </button>
              <button className="flex h-12 w-full items-center gap-3 px-3" onClick={() => setConfirm(true)}>
                <Archive className="size-5" />
                <FormattedMessage id="channel.archiveChannel" defaultMessage="Archive channel" />
              </button>
            </>
          ))}
      </MobileSheet>
    </div>
  )
}

function ChannelRow({
  channel,
  repository,
  entry,
  onOpen,
  onActions,
}: {
  channel: Channel
  repository?: string
  entry?: ChannelUnread
  onOpen: (id: number) => void
  onActions: (channel: Channel) => void
}) {
  const intl = useIntl()
  const relativeTime = useRelativeTime()
  const id = useId()
  const [ref, seen] = useSeen('0px')
  const { data: last, isPending } = useChannelPreview(channel.id, seen)
  const attention = attentionOf(entry)
  const count = entry?.unread ?? 0
  const sender =
    last?.senderType === 'human'
      ? intl.formatMessage({ id: 'channel.message.you', defaultMessage: 'You' })
      : last?.senderType === 'agent'
        ? last.senderName
        : null
  const text = last?.text
    ? conversationPreview(last.text) || last.text
    : last?.hasImage
      ? intl.formatMessage({ id: 'channel.image.fallbackName', defaultMessage: 'Image' })
      : null
  const fallback =
    channel.description ||
    (last === null
      ? intl.formatMessage({ id: 'channel.empty.noMessages', defaultMessage: 'No messages yet' })
      : !isPending && intl.formatMessage({ id: 'settings.loadFailed', defaultMessage: 'Failed to load' }))

  return (
    <div className="flex items-center">
      <button
        ref={ref}
        type="button"
        onClick={() => onOpen(channel.id)}
        aria-labelledby={id}
        aria-describedby={id + '-preview'}
        className="flex min-h-mobile-row min-w-0 flex-1 items-center gap-3 rounded-xl pl-3 pr-1 text-left active:bg-row-hover"
      >
        <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-muted/60 text-muted-foreground">
          <Hash className="size-5" strokeWidth={1.7} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-2">
            <span id={id} className="flex min-w-0 flex-1 items-center gap-1.5">
              <span
                className={cn('truncate text-[15px]', attention || hasUnread(entry) ? 'font-semibold' : 'font-medium')}
              >
                {channel.name}
              </span>
              {repository && <span className="max-w-[45%] truncate text-xs text-muted-foreground">{repository}</span>}
              {attention > 0 ? (
                <span className="min-w-5 shrink-0 rounded-full bg-accent-warm px-1.5 text-center text-xs font-medium leading-5 text-white">
                  {attention > 99 ? '99+' : attention}
                </span>
              ) : count > 0 ? (
                <span className="min-w-5 shrink-0 rounded-full bg-tint px-1.5 text-center text-xs font-semibold leading-5 text-tint-fg">
                  {count >= UNREAD_CAP ? '99+' : count}
                </span>
              ) : hasUnread(entry) ? (
                <span className="size-2 shrink-0 rounded-full bg-tint" />
              ) : null}
            </span>
            {last && (
              <time className="shrink-0 text-xs tabular-nums text-muted-foreground">
                {relativeTime(last.createdAt, { compact: true })}
              </time>
            )}
          </span>
          <span id={id + '-preview'} className="block min-h-5 truncate text-[13px] text-muted-foreground">
            {text ? [sender, text].filter(Boolean).join(' · ') : fallback}
          </span>
        </span>
      </button>
      <button
        type="button"
        className="grid size-11 place-items-center rounded-lg text-muted-foreground active:bg-row-hover"
        aria-label={intl.formatMessage(
          { id: 'mobile.channel.actions', defaultMessage: 'Actions for #{name}' },
          { name: channel.name },
        )}
        onClick={() => onActions(channel)}
      >
        <Ellipsis className="size-5" />
      </button>
    </div>
  )
}
