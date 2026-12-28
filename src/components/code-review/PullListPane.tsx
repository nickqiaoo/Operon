import { useState } from "react"
import { FormattedMessage, defineMessages, useIntl } from "react-intl"
import { ChevronDown, Loader2 } from "lucide-react"
import { motion, useTransform } from "motion/react"
import { PULL_GROUPS, type PullGroup, type PullListItem } from "@shared/code-review"
import { Button } from "@/components/ui/button"
import { LoadFailed, Loading } from "@/components/ui/load-state"
import { SearchInput } from "@/components/ui/search-input"
import { Skeleton } from "@/components/ui/skeleton"
import { normalPullUrl, usePullList, usePullSearch } from "@/lib/code-review-queries"
import { useDebouncedValue } from "@/hooks/useDebouncedValue"
import { formatRelativeTime } from "@/lib/format"
import { cn } from "@/lib/utils"
import { PersonAvatar, PullIcon, repoName, useAssistantActivity, useSidebarOpenness, type AssistantActivity } from "./parts"

const groupTitles = defineMessages({
  review: { id: "codeReview.group.review", defaultMessage: "Needs my review" },
  authored: { id: "codeReview.group.authored", defaultMessage: "Authored by me" },
  team: { id: "codeReview.group.team", defaultMessage: "Needs my team’s review" },
})
const groupEmpty = defineMessages({
  review: { id: "codeReview.group.review.empty", defaultMessage: "Nothing is waiting for you." },
  authored: { id: "codeReview.group.authored.empty", defaultMessage: "You have no open pull requests." },
  team: { id: "codeReview.group.team.empty", defaultMessage: "Nothing is waiting for your teams." },
})

/** How many a group shows before it is asked for more. */
const FIRST = 20

type RowProps = { selected?: string; activity: ReadonlyMap<string, AssistantActivity>; onSelect: (url: string) => void }

export function PullListPane({ active, selected, onSelect }: { active: boolean; selected?: string; onSelect: (url: string) => void }) {
  const intl = useIntl()
  const [text, setText] = useState("")
  // GitHub allows few searches a minute, so it is asked when typing pauses.
  const words = useDebouncedValue(text.trim(), 400)
  const link = normalPullUrl(text)
  const activity = useAssistantActivity()
  const rows = { selected, activity, onSelect }
  // With the sidebar gone its buttons fill the first row, and the title is in one below.
  const down = useTransform(useSidebarOpenness(), (open) => 40 * Math.min(1, (1 - open) * 1.6))
  const searchLabel = intl.formatMessage({ id: "codeReview.search", defaultMessage: "Search or paste a PR link" })
  return (
    <>
      <div className="drag-region relative h-10 shrink-0">
        <motion.h1 style={{ y: down }} className="absolute inset-x-4 top-0 truncate text-sm font-medium leading-10"><FormattedMessage id="codeReview.title" defaultMessage="Code Review" /></motion.h1>
      </div>
      <motion.div style={{ height: down }} className="shrink-0" />
      <div className="shrink-0 px-3 pb-2">
        <SearchInput value={text} onChange={(e) => setText(e.target.value)} aria-label={searchLabel} placeholder={searchLabel}
          onKeyDown={(e) => {
            const pasted = normalPullUrl(e.currentTarget.value)
            if (e.key !== "Enter" || e.nativeEvent.isComposing || !pasted) return
            onSelect(pasted)
            setText("")
          }}
        />
      </div>
      <div className="code-scrollbar scroll-fade-y min-h-0 flex-1 overflow-y-auto px-2 pb-4 pt-1">
        {link
          ? <button type="button" className="w-full rounded-lg px-2 py-2 text-left text-[13px] hover:bg-row-hover" onClick={() => { onSelect(link); setText("") }}>
              <FormattedMessage id="codeReview.openLink" defaultMessage="Open {name}" values={{ name: <span className="font-medium">{link.replace("https://github.com/", "").replace("/pull/", "#")}</span> }} />
            </button>
          : text.trim() && words ? <SearchResults words={words} active={active} {...rows} />
          : <Groups active={active} {...rows} />}
      </div>
    </>
  )
}

function SearchResults({ words, active, ...rows }: RowProps & { words: string; active: boolean }) {
  const query = usePullSearch(words, active)
  if (query.isPending) return <Loading />
  if (query.isError) return <LoadFailed retry={query.refetch} />
  if (!query.data.items.length) return <p className="px-2 py-6 text-center text-xs text-muted-foreground"><FormattedMessage id="codeReview.search.empty" defaultMessage="No matching pull requests you are part of." /></p>
  return query.data.items.map((item) => <Row key={item.url} item={item} {...rows} />)
}

function Groups({ active, ...rows }: RowProps & { active: boolean }) {
  const review = usePullList("review", FIRST, active)
  const authored = usePullList("authored", FIRST, active)
  const team = usePullList("team", FIRST, active)
  const queries = { review, authored, team }
  // Together, so nothing moves under the pointer when the slowest one answers.
  if (PULL_GROUPS.some((group) => queries[group].isPending)) return <ListSkeleton />
  const waiting = (group: PullGroup) => queries[group].isError || queries[group].data?.total
  // What has something in it comes first; the empty ones fold to a line below.
  return [...PULL_GROUPS.filter(waiting), ...PULL_GROUPS.filter((group) => !waiting(group))]
    .map((group) => <Group key={`${group}:${!!waiting(group)}`} group={group} active={active} startOpen={!!waiting(group)} {...rows} />)
}

const ListSkeleton = () => (
  <div role="status" className="space-y-5 px-2 pt-3">
    {["w-11/12", "w-3/4", "w-5/6"].map((width) => (
      <div key={width} className="space-y-2"><Skeleton className={cn("h-3.5", width)} /><Skeleton className="h-3 w-1/2" /></div>
    ))}
  </div>
)

function Group({ group, active, startOpen, ...rows }: RowProps & { group: PullGroup; active: boolean; startOpen: boolean }) {
  const intl = useIntl()
  const [open, setOpen] = useState(startOpen)
  const [limit, setLimit] = useState(FIRST)
  const query = usePullList(group, limit, active)
  const { items, total } = query.data ?? { items: [], total: 0 }
  return (
    <section className="pb-3">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}
        className="group flex h-8 w-full items-center gap-1.5 rounded-lg px-2.5 text-left text-[13px] text-muted-foreground hover:text-foreground">
        {intl.formatMessage(groupTitles[group])}
        {total > FIRST && <span className="tabular-nums">{total}</span>}
        <ChevronDown className={cn("size-3.5 transition", open ? "opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100" : "-rotate-90")} />
      </button>
      {open && (query.isError && !query.data ? <LoadFailed retry={query.refetch} />
        : !items.length ? <p className="px-2.5 py-1 text-[13px] text-muted-foreground">{intl.formatMessage(groupEmpty[group])}</p>
        : <>
            <div className="space-y-0.5">{items.map((item) => <Row key={item.url} item={item} {...rows} />)}</div>
            {total > items.length && limit < 100 && (
              <Button variant="ghost" size="sm" className="mt-1 h-7 gap-1.5 px-2.5 text-xs text-muted-foreground" disabled={query.isPlaceholderData}
                onClick={() => setLimit(limit === FIRST ? 50 : 100)}>
                {query.isPlaceholderData && <Loader2 className="size-3.5 animate-spin" />}
                <FormattedMessage id="codeReview.showMore" defaultMessage="Show more" />
              </Button>
            )}
          </>)}
    </section>
  )
}

function Row({ item, selected, activity, onSelect }: RowProps & { item: PullListItem }) {
  const intl = useIntl()
  const doing = activity.get(item.url)
  return (
    <button type="button" aria-current={selected === item.url || undefined} onClick={() => onSelect(item.url)} title={item.title}
      className={cn("block w-full rounded-lg px-2.5 py-2 text-left", selected === item.url ? "bg-row-selected" : "hover:bg-row-hover")}>
      <span className="line-clamp-2 break-words text-[13px] leading-[19px] text-foreground/90">{item.title}</span>
      <span className="mt-1.5 flex items-center gap-1.5 text-xs text-muted-foreground">
        <PersonAvatar person={item.author} className="size-4" />
        <span className="min-w-0 truncate" title={item.repo}>{repoName(item.repo)}</span>
        <span className="shrink-0">#{item.number} · {formatRelativeTime(intl, Date.parse(item.updatedAt))}</span>
        <span className="ml-auto flex shrink-0 items-center gap-1.5">
          {(item.state !== "OPEN" || item.isDraft) && <PullIcon state={item.state} isDraft={item.isDraft} className="size-3.5" />}
          {doing === "running" ? <Loader2 className="size-3.5 animate-spin" aria-label={intl.formatMessage({ id: "codeReview.activity.running", defaultMessage: "AI review running" })} />
            : doing && <span role="img" aria-label={doing === "waiting"
                ? intl.formatMessage({ id: "codeReview.activity.waiting", defaultMessage: "The AI is waiting for you" })
                : intl.formatMessage({ id: "codeReview.activity.unread", defaultMessage: "New AI reply" })}
                className={cn("size-1.5 rounded-full", doing === "waiting" ? "bg-status-warn" : "bg-tint")} />}
        </span>
      </span>
    </button>
  )
}
