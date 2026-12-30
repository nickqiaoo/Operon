import { useEffect, useMemo, useState } from 'react'
import { FormattedMessage, defineMessages, useIntl } from 'react-intl'
import { ChevronDown, Loader2, SlidersHorizontal } from 'lucide-react'
import { motion, useTransform } from 'motion/react'
import type { PullGroup, PullListItem } from '@shared/code-review'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { IconButton } from '@/components/ui/icon-button'
import { LoadFailed, Loading } from '@/components/ui/load-state'
import { SearchInput } from '@/components/ui/search-input'
import { Skeleton } from '@/components/ui/skeleton'
import { normalPullUrl, usePullList, usePullSearch } from '@/lib/code-review-queries'
import { useDebouncedValue } from '@/hooks/useDebouncedValue'
import { useRelativeTime } from '@/hooks/useRelativeTime'
import { cn } from '@/lib/utils'
import { PULL_SECTIONS, useCodeReviewStore, type PullListView, type PullSection } from '@/stores/code-review-store'
import {
  PersonAvatar,
  PullIcon,
  repoName,
  useAssistantActivity,
  useSidebarOpenness,
  type AssistantActivity,
} from './parts'
import { useResettableState } from '@/hooks/useResettableState'

const sectionTitles = defineMessages({
  recent: { id: 'codeReview.group.recent', defaultMessage: 'Recent' },
  authored: { id: 'codeReview.group.authored', defaultMessage: 'Authored by me' },
  review: { id: 'codeReview.group.review', defaultMessage: 'Needs my review' },
  team: { id: 'codeReview.group.team', defaultMessage: 'Needs my team’s review' },
  merged: { id: 'codeReview.group.merged', defaultMessage: 'Recently merged' },
})
const sectionEmpty = defineMessages({
  recent: { id: 'codeReview.group.recent.empty', defaultMessage: 'No recent pull requests.' },
  authored: { id: 'codeReview.group.authored.empty', defaultMessage: 'You have no open pull requests.' },
  review: { id: 'codeReview.group.review.empty', defaultMessage: 'Nothing is waiting for you.' },
  team: { id: 'codeReview.group.team.empty', defaultMessage: 'Nothing is waiting for your teams.' },
  merged: { id: 'codeReview.group.merged.empty', defaultMessage: 'No recently merged pull requests.' },
})

/** How many a remote group shows before it is asked for more. */
export const FIRST = 20
/** How many Recent shows initially, and how many each "Show more" reveals. */
const RECENT_STEP = 5
const RECENT_MAX = 20

type RowProps = {
  selected?: string
  activity: ReadonlyMap<string, AssistantActivity>
  density: PullListView
  onSelect: (url: string) => void
}

export function PullListPane({
  active,
  selected,
  onSelect,
}: {
  active: boolean
  selected?: string
  onSelect: (url: string) => void
}) {
  const [text, setText] = useState('')
  // With the sidebar gone its buttons fill the first row, and the title is in one below.
  const down = useTransform(useSidebarOpenness(), (open) => 40 * Math.min(1, (1 - open) * 1.6))
  return (
    <>
      <div className="drag-region relative h-10 shrink-0">
        <motion.div
          style={{ y: down }}
          className="absolute inset-x-0 top-0 flex h-10 items-center justify-between gap-2 pl-4 pr-2"
        >
          <h1 className="truncate text-sm font-medium">
            <FormattedMessage id="codeReview.title" defaultMessage="Code Review" />
          </h1>
          <PullListFilterMenu />
        </motion.div>
      </div>
      <motion.div style={{ height: down }} className="shrink-0" />
      <div className="shrink-0 px-3 pb-2">
        <PullSearch text={text} onText={setText} onSelect={onSelect} />
      </div>
      <div className="code-scrollbar scroll-fade-y min-h-0 flex-1 overflow-y-auto px-2 pb-4 pt-1">
        <PullResults text={text} onText={setText} active={active} selected={selected} onSelect={onSelect} />
      </div>
    </>
  )
}

export function PullListFilterMenu({ className }: { className?: string }) {
  const intl = useIntl()
  const listView = useCodeReviewStore((s) => s.listView)
  const setListView = useCodeReviewStore((s) => s.setListView)
  const hiddenSections = useCodeReviewStore((s) => s.hiddenSections)
  const toggleSection = useCodeReviewStore((s) => s.toggleSection)
  const label = intl.formatMessage({ id: 'codeReview.filter', defaultMessage: 'Display options' })

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <IconButton
          label={label}
          size="icon-sm"
          className={cn(
            'no-drag shrink-0 rounded-full data-[state=open]:bg-accent-active data-[state=open]:text-foreground phone:size-11',
            className,
          )}
        >
          <SlidersHorizontal className="size-4" />
        </IconButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">
          <FormattedMessage id="codeReview.filter.view" defaultMessage="View" />
        </DropdownMenuLabel>
        <DropdownMenuRadioGroup value={listView} onValueChange={(value) => setListView(value as PullListView)}>
          <DropdownMenuRadioItem value="compact" indicatorPosition="right">
            <FormattedMessage id="codeReview.filter.view.compact" defaultMessage="Compact" />
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="detailed" indicatorPosition="right">
            <FormattedMessage id="codeReview.filter.view.detailed" defaultMessage="Detailed" />
          </DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator className="bg-border/50" />
        <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">
          <FormattedMessage id="codeReview.filter.sections" defaultMessage="Sections" />
        </DropdownMenuLabel>
        {PULL_SECTIONS.map((section) => (
          <DropdownMenuCheckboxItem
            key={section}
            indicatorPosition="right"
            checked={!hiddenSections.includes(section)}
            onSelect={(event) => event.preventDefault()}
            onCheckedChange={() => toggleSection(section)}
          >
            {intl.formatMessage(sectionTitles[section])}
          </DropdownMenuCheckboxItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

interface SearchProps {
  text: string
  onText: (text: string) => void
  onSelect: (url: string) => void
}

export function PullSearch({ text, onText, onSelect }: SearchProps) {
  const intl = useIntl()
  const label = intl.formatMessage({ id: 'codeReview.search', defaultMessage: 'Search or paste a PR link' })
  return (
    <SearchInput
      className="phone:h-11"
      value={text}
      onChange={(e) => onText(e.target.value)}
      aria-label={label}
      placeholder={label}
      onKeyDown={(e) => {
        const pasted = normalPullUrl(e.currentTarget.value)
        if (e.key !== 'Enter' || e.nativeEvent.isComposing || !pasted) return
        onSelect(pasted)
        onText('')
      }}
    />
  )
}

/** What the search field asks for: the link in it, what GitHub finds, or with nothing in it the user's own lists. */
export function PullResults({
  text,
  onText,
  active,
  selected,
  onSelect,
}: SearchProps & { active: boolean; selected?: string }) {
  // GitHub allows few searches a minute, so it is asked when typing pauses.
  const words = useDebouncedValue(text.trim(), 400)
  const link = normalPullUrl(text)
  const activity = useAssistantActivity()
  const density = useCodeReviewStore((s) => s.listView)
  const rows: RowProps = { selected, activity, density, onSelect }
  if (link)
    return (
      <button
        type="button"
        className="w-full rounded-lg px-2 py-2 text-left text-[13px] hover:bg-row-hover phone:min-h-11 phone:text-[15px]"
        onClick={() => {
          onSelect(link)
          onText('')
        }}
      >
        <FormattedMessage
          id="codeReview.openLink"
          defaultMessage="Open {name}"
          values={{
            name: <span className="font-medium">{link.replace('https://github.com/', '').replace('/pull/', '#')}</span>,
          }}
        />
      </button>
    )
  return text.trim() && words ? (
    <SearchResults words={words} active={active} {...rows} />
  ) : (
    <Sections active={active} {...rows} />
  )
}

function SearchResults({ words, active, ...rows }: RowProps & { words: string; active: boolean }) {
  const query = usePullSearch(words, active)
  if (query.isPending) return <Loading />
  if (query.isError) return <LoadFailed retry={query.refetch} />
  if (!query.data.items.length)
    return (
      <p className="px-2 py-6 text-center text-xs text-muted-foreground">
        <FormattedMessage id="codeReview.search.empty" defaultMessage="No matching pull requests you are part of." />
      </p>
    )
  return (
    <div className="space-y-0.5">
      {query.data.items.map((item) => (
        <Row key={item.url} item={item} {...rows} />
      ))}
    </div>
  )
}

function Sections({ active, selected, activity, density, onSelect }: RowProps & { active: boolean }) {
  const hiddenSections = useCodeReviewStore((s) => s.hiddenSections)
  const recent = useCodeReviewStore((s) => s.recent)
  const visible = PULL_SECTIONS.filter((section) => !hiddenSections.includes(section))

  // Freeze the Recent list order for the duration of this visit to Code Review so
  // clicking around the sidebar never jumps or shuffles items under the pointer.
  const [recentSnapshot, setRecentSnapshot] = useState<string[]>(() => recent.map((item) => item.url))
  const [recentLimit, setRecentLimit, resetRecentLimit] = useResettableState(RECENT_STEP)
  const [picked, setPicked, resetPicked] = useResettableState<{ url: string; section: PullSection } | null>(null)

  // Leaving Code Review and coming back refreshes the Recent snapshot.
  const [wasActive, setWasActive] = useState(active)
  if (wasActive !== active) {
    setWasActive(active)
    if (active) {
      setRecentSnapshot(recent.map((item) => item.url))
      resetRecentLimit(RECENT_STEP)
      resetPicked(null)
    }
  }

  // Opening a PR from outside the sidebar (pasted link, search, or chat link)
  // surfaces it at the top of Recent right away; sidebar clicks leave Recent frozen.
  const outside = selected && picked?.url !== selected ? selected : null
  const [surfaced, setSurfaced] = useState<string | null>(null)
  if (surfaced !== outside) {
    setSurfaced(outside)
    if (outside) setRecentSnapshot((prev) => [outside, ...prev.filter((url) => url !== outside)])
  }

  const recentItems = useMemo(() => {
    const byUrl = new Map(recent.map((item) => [item.url, item]))
    return recentSnapshot.slice(0, RECENT_MAX).flatMap((url) => {
      const item = byUrl.get(url)
      return item ? [item] : []
    })
  }, [recent, recentSnapshot])

  if (!visible.length) {
    return (
      <div className="flex flex-col items-center gap-3 px-4 py-10 text-center">
        <p className="text-xs text-muted-foreground">
          <FormattedMessage id="codeReview.filter.allHidden" defaultMessage="All sections are hidden." />
        </p>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          onClick={() => useCodeReviewStore.setState({ hiddenSections: [] })}
        >
          <FormattedMessage id="codeReview.filter.showAll" defaultMessage="Show all sections" />
        </Button>
      </div>
    )
  }

  // Highlight the selected PR in only one section: the one the user clicked, or Recent when opened externally.
  const selectedInRecent = !!selected && visible.includes('recent') && recentItems.some((item) => item.url === selected)
  const selectedSection: PullSection | undefined =
    selected && picked?.url === selected && visible.includes(picked.section)
      ? picked.section
      : selectedInRecent
        ? 'recent'
        : undefined

  const selectIn = (section: PullSection) => (url: string) => {
    setPicked({ url, section })
    onSelect(url)
  }

  return visible.map((section) =>
    section === 'recent' ? (
      <RecentSection
        key="recent"
        items={recentItems}
        limit={recentLimit}
        onShowMore={() => setRecentLimit((n) => Math.min(RECENT_MAX, n + RECENT_STEP))}
        onlyVisible={visible.length === 1}
        selected={selectedSection === 'recent' ? selected : undefined}
        activity={activity}
        density={density}
        onSelect={selectIn('recent')}
      />
    ) : (
      <RemoteSection
        key={section}
        group={section}
        active={active}
        selected={selectedSection === undefined || selectedSection === section ? selected : undefined}
        activity={activity}
        density={density}
        onSelect={selectIn(section)}
      />
    ),
  )
}

function SectionHeader({
  section,
  open,
  total,
  onToggle,
}: {
  section: PullSection
  open: boolean
  total?: number
  onToggle: () => void
}) {
  const intl = useIntl()
  return (
    <button
      type="button"
      aria-expanded={open}
      onClick={onToggle}
      className="group flex h-8 w-full items-center gap-1.5 rounded-lg px-2.5 text-left text-[13px] text-muted-foreground hover:text-foreground phone:h-11 phone:text-sm phone:font-medium"
    >
      {intl.formatMessage(sectionTitles[section])}
      {total != null && total > FIRST && <span className="tabular-nums">{total}</span>}
      <ChevronDown
        className={cn(
          'size-3.5 transition-transform duration-200',
          open ? 'opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100 phone:opacity-100' : '-rotate-90',
        )}
      />
    </button>
  )
}

function RecentSection({
  items,
  limit,
  onShowMore,
  onlyVisible,
  ...rows
}: RowProps & {
  items: readonly PullListItem[]
  limit: number
  onShowMore: () => void
  onlyVisible: boolean
}) {
  const intl = useIntl()
  const [open, setOpen] = useState(true)
  if (!items.length && !onlyVisible) return null
  const shown = items.slice(0, limit)
  return (
    <section className="pb-3">
      <SectionHeader section="recent" open={open} onToggle={() => setOpen(!open)} />
      {open &&
        (shown.length ? (
          <>
            <div className="space-y-0.5">
              {shown.map((item) => (
                <Row key={item.url} item={item} {...rows} />
              ))}
            </div>
            {items.length > shown.length && (
              <Button
                variant="ghost"
                size="sm"
                className="mt-1 h-7 gap-1.5 px-2.5 text-xs text-muted-foreground phone:h-11 phone:text-sm"
                onClick={onShowMore}
              >
                <FormattedMessage id="codeReview.showMore" defaultMessage="Show more" />
              </Button>
            )}
          </>
        ) : (
          <p className="px-2.5 py-1 text-[13px] text-muted-foreground phone:text-sm">
            {intl.formatMessage(sectionEmpty.recent)}
          </p>
        ))}
    </section>
  )
}

const SectionSkeleton = () => (
  <div role="status" className="space-y-3 px-2.5 py-2">
    {['w-11/12', 'w-3/4'].map((width) => (
      <div key={width} className="space-y-1.5">
        <Skeleton className={cn('h-3.5', width)} />
        <Skeleton className="h-3 w-1/2" />
      </div>
    ))}
  </div>
)

function RemoteSection({ group, active, ...rows }: RowProps & { group: PullGroup; active: boolean }) {
  const intl = useIntl()
  const [open, setOpen] = useState(true)
  const [limit, setLimit] = useState(FIRST)
  const query = usePullList(group, limit, active)
  const { items, total } = query.data ?? { items: [], total: 0 }
  useEffect(() => {
    if (query.data?.items.length) useCodeReviewStore.getState().syncRecent(query.data.items)
  }, [query.data])
  return (
    <section className="pb-3">
      <SectionHeader section={group} open={open} total={total} onToggle={() => setOpen(!open)} />
      {open &&
        (query.isPending ? (
          <SectionSkeleton />
        ) : query.isError && !query.data ? (
          <LoadFailed retry={query.refetch} />
        ) : !items.length ? (
          <p className="px-2.5 py-1 text-[13px] text-muted-foreground phone:text-sm">
            {intl.formatMessage(sectionEmpty[group])}
          </p>
        ) : (
          <>
            <div className="space-y-0.5">
              {items.map((item) => (
                <Row key={item.url} item={item} {...rows} />
              ))}
            </div>
            {total > items.length && limit < 100 && (
              <Button
                variant="ghost"
                size="sm"
                className="mt-1 h-7 gap-1.5 px-2.5 text-xs text-muted-foreground phone:h-11 phone:text-sm"
                disabled={query.isPlaceholderData}
                onClick={() => setLimit(limit === FIRST ? 50 : 100)}
              >
                {query.isPlaceholderData && <Loader2 className="size-3.5 animate-spin" />}
                <FormattedMessage id="codeReview.showMore" defaultMessage="Show more" />
              </Button>
            )}
          </>
        ))}
    </section>
  )
}

function ActivityIndicator({ doing }: { doing: AssistantActivity | undefined }) {
  const intl = useIntl()
  if (!doing) return null
  if (doing === 'running')
    return (
      <Loader2
        className="size-3.5 shrink-0 animate-spin"
        aria-label={intl.formatMessage({ id: 'codeReview.activity.running', defaultMessage: 'AI review running' })}
      />
    )
  return (
    <span
      role="img"
      aria-label={
        doing === 'waiting'
          ? intl.formatMessage({ id: 'codeReview.activity.waiting', defaultMessage: 'The AI is waiting for you' })
          : intl.formatMessage({ id: 'codeReview.activity.unread', defaultMessage: 'New AI reply' })
      }
      className={cn('size-1.5 shrink-0 rounded-full', doing === 'waiting' ? 'bg-status-warn' : 'bg-tint')}
    />
  )
}

function Row({ item, selected, activity, density, onSelect }: RowProps & { item: PullListItem }) {
  const relativeTime = useRelativeTime()
  const doing = activity.get(item.url)

  if (density === 'compact') {
    return (
      <button
        type="button"
        aria-current={selected === item.url || undefined}
        onClick={() => onSelect(item.url)}
        title={`${item.title} (${repoName(item.repo)} #${item.number})`}
        className={cn(
          'flex h-8 w-full items-center gap-2 rounded-lg px-2.5 text-left phone:h-11',
          selected === item.url ? 'bg-row-selected' : 'hover:bg-row-hover',
        )}
      >
        <PullIcon state={item.state} isDraft={item.isDraft} className="size-3.5" />
        <span className="min-w-0 flex-1 truncate text-[13px] text-foreground/90 phone:text-[15px]">{item.title}</span>
        <span className="shrink-0 tabular-nums text-xs text-muted-foreground">#{item.number}</span>
        <ActivityIndicator doing={doing} />
      </button>
    )
  }

  return (
    <button
      type="button"
      aria-current={selected === item.url || undefined}
      onClick={() => onSelect(item.url)}
      title={item.title}
      className={cn(
        'block w-full rounded-lg px-2.5 py-2 text-left phone:py-3',
        selected === item.url ? 'bg-row-selected' : 'hover:bg-row-hover',
      )}
    >
      <span className="line-clamp-2 break-words text-[13px] leading-[19px] text-foreground/90 phone:text-[15px] phone:font-medium phone:leading-5">
        {item.title}
      </span>
      <span className="mt-1.5 flex items-center gap-1.5 text-xs text-muted-foreground phone:text-[13px]">
        <PersonAvatar person={item.author} className="size-4" />
        <span className="min-w-0 truncate" title={item.repo}>
          {repoName(item.repo)}
        </span>
        <span className="shrink-0 tabular-nums">
          #{item.number} · {relativeTime(Date.parse(item.updatedAt))}
        </span>
        <span className="ml-auto flex shrink-0 items-center gap-1.5">
          {(item.state !== 'OPEN' || item.isDraft) && (
            <PullIcon state={item.state} isDraft={item.isDraft} className="size-3.5" />
          )}
          <ActivityIndicator doing={doing} />
        </span>
      </span>
    </button>
  )
}
