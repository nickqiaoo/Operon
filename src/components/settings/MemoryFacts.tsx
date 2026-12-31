import { useState } from 'react'
import { FormattedMessage, useIntl } from 'react-intl'
import { ChevronRight, Loader2, Search, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/empty-state'
import { IconButton } from '@/components/ui/icon-button'
import { LoadFailed, Loading } from '@/components/ui/load-state'
import { SearchInput } from '@/components/ui/search-input'
import type { MemoryFact, MemoryPageSummary } from '@/lib/api'
import { confirmDialog } from '@/lib/confirm-dialog'
import { formatDateTime } from '@/lib/format'
import { useMemoryDeletion, useMemoryPage, useMemoryPages, useMemorySearch } from '@/lib/memory-queries'
import { cn } from '@/lib/utils'

/** A day in memory has no time of day; it is stored as midnight UTC. */
const formatDay = (day: number) => formatDateTime(day, { dateStyle: 'medium', timeZone: 'UTC' })

/** The page about the user first, and the pages of a folder right after it. */
function inReadingOrder(pages: MemoryPageSummary[]): MemoryPageSummary[] {
  const top = pages.filter((page) => page.parent === null)
  return [...top.filter((page) => page.slug === 'user'), ...top.filter((page) => page.slug !== 'user')].flatMap(
    (page) => [page, ...pages.filter((other) => other.parent === page.slug)],
  )
}

/** What is in memory: pages of facts, or the facts a search finds. */
export function MemoryFacts() {
  const intl = useIntl()
  const [draft, setDraft] = useState('')
  const [query, setQuery] = useState('')
  const pages = useMemoryPages()
  const found = useMemorySearch(query)

  return (
    <div className="space-y-5">
      <form
        className="flex items-center gap-2"
        onSubmit={(event) => {
          event.preventDefault()
          setQuery(draft.trim())
        }}
      >
        <SearchInput
          className="flex-1"
          value={draft}
          onChange={(event) => {
            setDraft(event.target.value)
            if (!event.target.value.trim()) setQuery('')
          }}
          placeholder={intl.formatMessage({ id: 'settings.memory.search', defaultMessage: 'Search memory…' })}
        />
        <Button type="submit" size="sm" variant="secondary" disabled={found.isFetching} className="h-8 gap-1.5">
          {found.isFetching ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Search className="h-3.5 w-3.5" />}
          <FormattedMessage id="settings.memory.search.button" defaultMessage="Search" />
        </Button>
      </form>

      {query ? (
        found.isPending ? (
          <Loading />
        ) : found.isLoadingError ? (
          <LoadFailed retry={() => void found.refetch()} />
        ) : found.data.length === 0 ? (
          <EmptyState
            title={<FormattedMessage id="settings.memory.nothingFound" defaultMessage="Nothing in memory about this" />}
          />
        ) : (
          <FactList facts={found.data} showPage />
        )
      ) : pages.isPending ? (
        <Loading />
      ) : pages.isLoadingError ? (
        <LoadFailed retry={() => void pages.refetch()} />
      ) : pages.data.length === 0 ? (
        <EmptyState
          title={
            <FormattedMessage
              id="settings.memory.empty"
              defaultMessage="What agents remember about you and your projects shows up here"
            />
          }
        />
      ) : (
        <ul className="divide-y divide-border/40 dark:divide-border/35">
          {inReadingOrder(pages.data).map((page) => (
            <li key={page.slug} className={cn(page.parent !== null && 'pl-6')}>
              {pages.data.some((other) => other.parent === page.slug) ? (
                <PageTitle page={page} className="py-2.5 pl-7" />
              ) : (
                <PageRow page={page} />
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function PageTitle({ page, className }: { page: MemoryPageSummary; className?: string }) {
  return (
    <div className={cn('min-w-0 flex-1', className)}>
      <div className="truncate text-sm" title={page.slug}>
        {page.slug === 'user' ? (
          <FormattedMessage id="settings.memory.page.aboutYou" defaultMessage="About you" />
        ) : (
          page.slug
        )}
      </div>
      {page.about && <div className="mt-0.5 text-xs text-muted-foreground">{page.about}</div>}
    </div>
  )
}

/** A page that opens to its facts. */
function PageRow({ page }: { page: MemoryPageSummary }) {
  const intl = useIntl()
  const [open, setOpen] = useState(false)
  const detail = useMemoryPage(page.slug, open)
  const deletion = useMemoryDeletion()

  const remove = async () => {
    const confirmed = await confirmDialog({
      title: intl.formatMessage(
        { id: 'settings.memory.page.deleteTitle', defaultMessage: 'Delete “{page}” from memory?' },
        { page: page.slug },
      ),
      description: intl.formatMessage(
        {
          id: 'settings.memory.page.deleteDescription',
          defaultMessage:
            '{count, plural, one {The fact on it is} other {All # facts on it are}} deleted, with everything {count, plural, one {it} other {they}} said before.',
        },
        { count: page.facts },
      ),
      confirmLabel: intl.formatMessage({ id: 'settings.memory.page.delete', defaultMessage: 'Delete page' }),
      destructive: true,
    })
    if (confirmed) deletion.mutate({ page: page.slug })
  }

  return (
    <>
      <div className="flex items-center gap-1 rounded-lg pr-1 transition-colors hover:bg-row-hover">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="flex min-w-0 flex-1 items-center gap-2 py-2.5 pl-1 text-left"
        >
          <ChevronRight
            aria-hidden
            className={cn('h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform', open && 'rotate-90')}
          />
          <PageTitle page={page} className="pl-1" />
          <span className="shrink-0 px-2 text-xs tabular-nums text-muted-foreground">
            <FormattedMessage
              id="settings.memory.page.facts"
              defaultMessage="{count, plural, one {# fact} other {# facts}}"
              values={{ count: page.facts }}
            />
          </span>
        </button>
        {open && (
          <IconButton
            label={intl.formatMessage({ id: 'settings.memory.page.delete', defaultMessage: 'Delete page' })}
            disabled={deletion.isPending}
            onClick={() => void remove()}
          >
            {deletion.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
          </IconButton>
        )}
      </div>
      {open && (
        <div className="pb-3 pl-7">
          {detail.isPending ? (
            <Loading />
          ) : detail.isLoadingError ? (
            <LoadFailed retry={() => void detail.refetch()} />
          ) : (
            <FactList facts={detail.data.facts} />
          )}
        </div>
      )}
    </>
  )
}

function FactList({ facts, showPage }: { facts: MemoryFact[]; showPage?: boolean }) {
  return (
    <ul className="space-y-3">
      {facts.map((fact) => (
        <FactRow key={fact.id} fact={fact} showPage={showPage} />
      ))}
    </ul>
  )
}

/** One fact: what holds now, since when and why. What it said before opens below it. */
function FactRow({ fact, showPage }: { fact: MemoryFact; showPage?: boolean }) {
  const intl = useIntl()
  const [showPast, setShowPast] = useState(false)
  const deletion = useMemoryDeletion()

  const remove = async () => {
    const confirmed = await confirmDialog({
      title: intl.formatMessage({ id: 'settings.memory.fact.deleteTitle', defaultMessage: 'Delete this from memory?' }),
      description: fact.text,
      confirmLabel: intl.formatMessage({ id: 'settings.memory.fact.delete', defaultMessage: 'Delete fact' }),
      destructive: true,
    })
    if (confirmed) deletion.mutate({ fact: fact.id })
  }

  return (
    <li className="flex items-start gap-1 pr-1">
      <div className="min-w-0 flex-1">
        <p className="text-sm leading-relaxed">{fact.text}</p>
        {fact.reason && <p className="text-xs leading-relaxed text-muted-foreground">{fact.reason}</p>}
        <div className="mt-0.5 flex flex-wrap items-center gap-x-3 text-xs text-muted-foreground">
          {showPage && <span>{fact.page}</span>}
          {fact.since !== null && (
            <FormattedMessage
              id="settings.memory.fact.since"
              defaultMessage="Since {day}"
              values={{ day: formatDay(fact.since) }}
            />
          )}
          {fact.past.length > 0 && (
            <button
              type="button"
              aria-expanded={showPast}
              onClick={() => setShowPast(!showPast)}
              className="flex min-h-6 items-center gap-1 transition-colors hover:text-foreground"
            >
              <FormattedMessage
                id="settings.memory.fact.changed"
                defaultMessage="{count, plural, one {Changed once} other {Changed # times}}"
                values={{ count: fact.past.length }}
              />
              <ChevronRight aria-hidden className={cn('h-3 w-3 transition-transform', showPast && 'rotate-90')} />
            </button>
          )}
        </div>
        {showPast && (
          <ol className="mt-1 space-y-2 border-l border-border/50 pl-3 dark:border-border/35">
            {[...fact.past].reverse().map((past) => (
              <li key={past.id} className="text-xs leading-relaxed text-muted-foreground">
                {past.until !== null && (
                  <span className="mr-2 tabular-nums">
                    <FormattedMessage
                      id="settings.memory.fact.until"
                      defaultMessage="Until {day}"
                      values={{ day: formatDay(past.until) }}
                    />
                  </span>
                )}
                <span className="text-foreground/85">{past.text}</span>
              </li>
            ))}
          </ol>
        )}
      </div>
      <IconButton
        label={intl.formatMessage({ id: 'settings.memory.fact.delete', defaultMessage: 'Delete fact' })}
        disabled={deletion.isPending}
        onClick={() => void remove()}
      >
        {deletion.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
      </IconButton>
    </li>
  )
}
