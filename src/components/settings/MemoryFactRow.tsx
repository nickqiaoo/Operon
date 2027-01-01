import { useState } from 'react'
import { defineMessages, FormattedMessage, useIntl } from 'react-intl'
import { ChevronRight, Copy, Folder, Globe, Loader2, Trash2 } from 'lucide-react'
import { ContextMenu } from '@/components/ui/context-menu'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { IconButton } from '@/components/ui/icon-button'
import type { MemoryFact } from '@/lib/api'
import { confirmDialog } from '@/lib/confirm-dialog'
import { formatDateTime } from '@/lib/format'
import { useMemoryDeletion } from '@/lib/memory-queries'
import { cn } from '@/lib/utils'

/** The tag for what is about the user, as the server names it. */
export const USER = 'user'

const messages = defineMessages({
  everywhere: { id: 'settings.memory.scope.everywhere', defaultMessage: 'All projects' },
  delete: { id: 'settings.memory.fact.delete', defaultMessage: 'Delete from memory' },
})
export const ALL_PROJECTS = messages.everywhere

const formatDay = (time: number) => formatDateTime(time, { dateStyle: 'medium' })

/** One fact: what holds now, why, its tags and when it was noted. What led to it opens below. */
export function MemoryFactRow({
  fact,
  onAbout,
  showScope = false,
}: {
  fact: MemoryFact
  onAbout: (name: string) => void
  /** Say where a preference applies, in a list that is not grouped by it. */
  showScope?: boolean
}) {
  const intl = useIntl()
  const [showPast, setShowPast] = useState(false)
  const deletion = useMemoryDeletion()
  const isPreference = fact.kind === 'preference'
  // A preference is always in front of the agent, so nobody looks for it by tag.
  const names = isPreference ? [] : fact.tags.filter((name) => name !== USER)
  const deleteLabel = intl.formatMessage(messages.delete)

  const remove = async () => {
    const confirmed = await confirmDialog({
      title: intl.formatMessage({ id: 'settings.memory.fact.deleteTitle', defaultMessage: 'Delete this from memory?' }),
      description: fact.text,
      confirmLabel: deleteLabel,
      destructive: true,
    })
    if (confirmed) deletion.mutate(fact.id)
  }

  return (
    <li className="[contain-intrinsic-size:auto_72px] [content-visibility:auto]">
      <ContextMenu
        menu={
          <>
            <DropdownMenuItem onSelect={() => void navigator.clipboard.writeText(fact.text)}>
              <Copy />
              <FormattedMessage id="settings.memory.fact.copy" defaultMessage="Copy" />
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => void remove()}>
              <Trash2 />
              {deleteLabel}
            </DropdownMenuItem>
          </>
        }
      >
        <div className="group/fact flex items-start gap-3 rounded-lg px-2 py-2 hover:bg-row-hover">
          <div className="min-w-0 flex-1">
            <p className="text-sm leading-relaxed">{fact.text}</p>
            {fact.reason && <p className="text-xs leading-relaxed text-muted-foreground">{fact.reason}</p>}
            {(names.length > 0 || fact.past.length > 0 || (showScope && isPreference)) && (
              <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                {showScope && isPreference && (
                  <span className="flex min-h-6 items-center gap-1.5">
                    {fact.project ? (
                      <Folder aria-hidden className="h-3.5 w-3.5" />
                    ) : (
                      <Globe aria-hidden className="h-3.5 w-3.5" />
                    )}
                    {fact.project ? fact.project.name : <FormattedMessage {...messages.everywhere} />}
                  </span>
                )}
                {names.map((name) => (
                  <button
                    key={name}
                    type="button"
                    onClick={() => onAbout(name)}
                    className="min-h-6 rounded-md border border-border/50 px-1.5 transition-colors hover:bg-accent-hover hover:text-foreground dark:border-border/35"
                  >
                    {name}
                  </button>
                ))}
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
            )}
            {showPast && (
              <ol className="mt-1 space-y-2 border-l border-border/50 pl-3 dark:border-border/35">
                {[...fact.past].reverse().map((past) => (
                  <li key={past.id} className="text-xs leading-relaxed text-muted-foreground">
                    <span className="mr-2 tabular-nums">{formatDay(past.learned_at)}</span>
                    <span className="text-foreground/85">{past.text}</span>
                  </li>
                ))}
              </ol>
            )}
          </div>
          <span
            className="shrink-0 text-xs leading-6 tabular-nums text-muted-foreground"
            title={intl.formatMessage(
              { id: 'settings.memory.fact.noted', defaultMessage: 'Noted {day}' },
              { day: formatDay(fact.learned_at) },
            )}
          >
            {formatDay(fact.learned_at)}
          </span>
          <IconButton
            label={deleteLabel}
            disabled={deletion.isPending}
            onClick={() => void remove()}
            className="opacity-0 focus-visible:opacity-100 group-hover/fact:opacity-100 disabled:opacity-100 [@media(hover:none)]:opacity-100"
          >
            {deletion.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
          </IconButton>
        </div>
      </ContextMenu>
    </li>
  )
}
