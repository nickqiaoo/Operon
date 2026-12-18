import { useState } from "react"
import { Archive, ArchiveRestore, ChevronRight, Ellipsis, Hash, Pin, PinOff, Search } from "lucide-react"
import { FormattedMessage, useIntl } from "react-intl"
import { toast } from "sonner"
import { attentionOf, hasUnread, useChannelUnreadMap } from "@/lib/channel-queries"
import { useChatNodeId } from "@/lib/chat-api-context"
import { machineStorageKey } from "@/lib/machine-storage"
import { cn } from "@/lib/utils"
import { useScopedChannelStore } from "@/stores/channel-store"
import { useCoordinatorUiStore } from "@/stores/coordinator-ui-store"
import { UNREAD_CAP, type Channel } from "@/types/channel"
import { useMobileContentBottom, useMobileContentOffset } from "./MobileHeader"
import { MobileSheet } from "./MobileSheet"

interface MobileChannelListProps {
  repositories: { id: number | null; name: string }[]
  projectFilter: number | null
  machine?: string
  search: string
  onSearch: (query: string) => void
  onOpen: (id: number) => void
}

export function MobileChannelList({ repositories, projectFilter, machine, search, onSearch, onOpen }: MobileChannelListProps) {
  const intl = useIntl()
  const top = useMobileContentOffset()
  const bottom = useMobileContentBottom()
  const channels = useScopedChannelStore(s => s.channels)
  const archived = useScopedChannelStore(s => s.archivedChannels)
  const setArchived = useScopedChannelStore(s => s.setChannelArchived)
  const unread = useChannelUnreadMap()
  const pins = useCoordinatorUiStore(s => s.pinnedChannels)
  const togglePin = useCoordinatorUiStore(s => s.toggleChannelPin)
  const host = machineStorageKey(useChatNodeId())
  const key = (id: number) => host + ":" + id
  const [target, setTarget] = useState<Channel | null>(null)
  const [confirm, setConfirm] = useState(false)
  const [saving, setSaving] = useState(false)
  const query = search.trim().replace(/^#/, "").toLowerCase()
  const matches = (c: Channel) => (projectFilter == null || c.projectId === projectFilter) && c.name.toLowerCase().includes(query)
  const visible = channels.filter(matches)
  const inactive = archived.filter(matches)
  const pinned = visible.filter(c => pins.includes(key(c.id))).sort((a, b) => pins.indexOf(key(a.id)) - pins.indexOf(key(b.id)))
  const repoName = (c: Channel) => repositories.find(r => r.id === c.projectId)?.name
  const searchLabel = intl.formatMessage({ id: "channel.search", defaultMessage: "Search channels" })
  const close = () => { setTarget(null); setConfirm(false) }
  const changeArchive = async (id: number, archive: boolean) => {
    setSaving(true)
    try {
      await setArchived(id, archive)
      close()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Failed to update channel")
    } finally {
      setSaving(false)
    }
  }

  const group = (title: string, list: Channel[], isPinned = false) => list.length > 0 && (
    <section key={isPinned ? "pins" : list[0].projectId ?? "none"}>
      <h2 className="truncate px-3 pb-1 pt-3 text-[13px] font-medium text-muted-foreground">{title}</h2>
      {list.map(c => {
        const entry = unread.get(c.id)
        const attention = attentionOf(entry)
        const count = entry?.unread ?? 0
        return <div className="flex items-center" key={c.id}>
          <button type="button" onClick={() => onOpen(c.id)}
            className="flex min-h-12 min-w-0 flex-1 items-center gap-2 rounded-lg px-3 text-left active:bg-row-hover">
            <Hash className="size-4 shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1">
              <span className={cn("block truncate text-base", (attention || hasUnread(entry)) && "font-semibold")}>{c.name}</span>
              {isPinned && <span className="block truncate text-xs text-muted-foreground">{repoName(c)}</span>}
            </span>
            {attention > 0 ? (
              <span className="min-w-5 rounded-full bg-accent-warm px-1.5 text-center text-xs font-medium leading-5 text-white">{attention > 99 ? "99+" : attention}</span>
            ) : count > 0 ? (
              <span className="text-[13px] font-medium text-tint">{count >= UNREAD_CAP ? "99+" : count}</span>
            ) : hasUnread(entry) ? <span className="size-2 rounded-full bg-tint" /> : null}
          </button>
          <button type="button" className="grid size-11 place-items-center rounded-lg text-muted-foreground active:bg-row-hover"
            aria-label={intl.formatMessage({ id: "mobile.channel.actions", defaultMessage: "Actions for #{name}" }, { name: c.name })}
            onClick={() => setTarget(c)}>
            <Ellipsis className="size-5" />
          </button>
        </div>
      })}
    </section>
  )

  return <div className="flex h-full flex-col px-2" style={{ paddingTop: top }}>
    <label className="mx-2 my-1 flex shrink-0 items-center gap-2 rounded-xl bg-muted/50 px-3">
      <Search className="size-4 text-muted-foreground" />
      <input type="search" className="h-10 min-w-0 flex-1 bg-transparent text-base outline-none"
        aria-label={searchLabel} placeholder={searchLabel} value={search} onChange={event => onSearch(event.target.value)} />
    </label>
    {machine && <p className="truncate px-3 pt-1 text-xs text-muted-foreground">{machine}</p>}
    <div className="min-h-0 flex-1 overflow-y-auto" style={{ paddingBottom: `calc(${bottom} + 0.5rem)` }}>
      {group(intl.formatMessage({ id: "mobile.channel.pinned", defaultMessage: "Pinned" }), pinned, true)}
      {repositories.map(repo => group(repo.name, visible.filter(c => c.projectId === repo.id && !pins.includes(key(c.id)))))}
      {!visible.length && !inactive.length && <div className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center text-muted-foreground">
        <Hash className="size-6" />
        {query ? <FormattedMessage id="chatSearch.empty" defaultMessage="No results" /> : <>
          <p className="text-base font-medium text-foreground"><FormattedMessage id="mobile.channel.emptyTitle" defaultMessage="No channels yet" /></p>
          <p className="text-sm"><FormattedMessage id="mobile.channel.emptyDesc" defaultMessage="Create one to start collaborating." /></p>
        </>}
      </div>}
      {inactive.length > 0 && <details open={query ? true : undefined} className="group text-muted-foreground">
        <summary className="flex h-12 items-center gap-2 px-3 text-sm">
          <ChevronRight className="size-4 group-open:rotate-90" />
          <FormattedMessage id="channel.archivedChannels" defaultMessage="Archived channels ({count})" values={{ count: inactive.length }} />
        </summary>
        {inactive.map(c => <div key={c.id} className="flex items-center pl-4">
          <div className="min-w-0 flex-1"><div className="truncate">#{c.name}</div><div className="truncate text-xs">{repoName(c)}</div></div>
          <button type="button" className="grid size-11 place-items-center text-tint" disabled={saving}
            aria-label={intl.formatMessage({ id: "mobile.channel.restore", defaultMessage: "Restore #{name}" }, { name: c.name })}
            onClick={() => void changeArchive(c.id, false)}><ArchiveRestore className="size-5" /></button>
        </div>)}
      </details>}
    </div>
    <MobileSheet open={!!target} onClose={() => { if (!saving) close() }}
      title={confirm ? intl.formatMessage({ id: "channel.archiveTitle", defaultMessage: "Archive #{name}?" }, { name: target?.name }) : "#" + target?.name}>
      {target && (confirm ? <div className="space-y-3 px-2">
        <p className="text-sm text-muted-foreground"><FormattedMessage id="channel.archiveDescription" defaultMessage="Messages, threads, and members will be kept. You can restore this channel from Archived channels." /></p>
        <div className="flex justify-end gap-4">
          <button className="h-11 px-3" disabled={saving} onClick={close}><FormattedMessage id="common.cancel" defaultMessage="Cancel" /></button>
          <button className="h-11 px-3 font-medium text-tint" disabled={saving} onClick={() => void changeArchive(target.id, true)}>
            <FormattedMessage id="channel.archive" defaultMessage="Archive" />
          </button>
        </div>
      </div> : <>
        <button className="flex h-12 w-full items-center gap-3 px-3" onClick={() => { togglePin(key(target.id)); close() }}>
          {pins.includes(key(target.id))
            ? <><PinOff className="size-5" /><FormattedMessage id="mobile.channel.unpin" defaultMessage="Unpin channel" /></>
            : <><Pin className="size-5" /><FormattedMessage id="mobile.channel.pin" defaultMessage="Pin channel" /></>}
        </button>
        <button className="flex h-12 w-full items-center gap-3 px-3" onClick={() => setConfirm(true)}>
          <Archive className="size-5" /><FormattedMessage id="channel.archiveChannel" defaultMessage="Archive channel" />
        </button>
      </>)}
    </MobileSheet>
  </div>
}
