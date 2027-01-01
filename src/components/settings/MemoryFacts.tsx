import { useState, type ReactNode } from 'react'
import { FormattedMessage, useIntl } from 'react-intl'
import { Folder, Globe, Loader2, Search, type LucideIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/empty-state'
import { LoadFailed, Loading } from '@/components/ui/load-state'
import { SearchInput } from '@/components/ui/search-input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import type { MemoryFact } from '@/lib/api'
import { useMemoryFacts, useMemorySearch } from '@/lib/memory-queries'
import { ALL_PROJECTS, MemoryFactRow, USER } from './MemoryFactRow'
import { SettingsSection } from './SettingsSection'

const ALL = 'all'

const isAboutUser = (fact: MemoryFact) => fact.kind === 'fact' && fact.tags.includes(USER)

/** The tags of facts, the most frequent first. Preferences are not looked up by them. */
function tagsOf(facts: MemoryFact[]): string[] {
  const counts = new Map<string, number>()
  for (const fact of facts) {
    if (fact.kind === 'fact') for (const name of fact.tags) counts.set(name, (counts.get(name) ?? 0) + 1)
  }
  counts.delete(USER)
  return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([name]) => name)
}

/** What is in memory: every fact, those with one tag, or those a search finds. */
export function MemoryFacts() {
  const intl = useIntl()
  const [draft, setDraft] = useState('')
  const [query, setQuery] = useState('')
  const [chosen, setChosen] = useState<string | null>(null)
  const facts = useMemoryFacts()
  const found = useMemorySearch(query)
  const names = tagsOf(facts.data ?? [])
  // Deleting the last fact with a tag takes it off the list.
  const about = chosen !== null && names.includes(chosen) ? chosen : null

  const showAbout = (name: string) => {
    setChosen(name)
    setQuery('')
    setDraft('')
  }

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
        {!query && names.length > 0 && <TagFilter names={names} value={about} onChange={setChosen} />}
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
          <FactList facts={found.data} onAbout={showAbout} showScope />
        )
      ) : facts.isPending ? (
        <Loading />
      ) : facts.isLoadingError ? (
        <LoadFailed retry={() => void facts.refetch()} />
      ) : facts.data.length === 0 ? (
        <EmptyState
          title={
            <FormattedMessage
              id="settings.memory.empty"
              defaultMessage="What agents remember about you and your projects shows up here"
            />
          }
        />
      ) : (
        <FactGroups
          facts={
            about === null ? facts.data : facts.data.filter((fact) => fact.kind === 'fact' && fact.tags.includes(about))
          }
          onAbout={showAbout}
        />
      )}
    </div>
  )
}

function TagFilter({
  names,
  value,
  onChange,
}: {
  names: string[]
  value: string | null
  onChange: (name: string | null) => void
}) {
  const intl = useIntl()
  return (
    // A tag cannot be called "" but it can be called "all".
    <Select value={value === null ? ALL : `=${value}`} onValueChange={(v) => onChange(v === ALL ? null : v.slice(1))}>
      <SelectTrigger
        size="sm"
        variant="ghost"
        className="max-w-48 gap-1.5 px-2.5"
        aria-label={intl.formatMessage({ id: 'settings.memory.filter', defaultMessage: 'Filter by what it is about' })}
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent position="popper" align="end" sideOffset={6}>
        <SelectItem value={ALL}>
          <FormattedMessage id="settings.memory.filter.all" defaultMessage="Everything" />
        </SelectItem>
        {names.map((name) => (
          <SelectItem key={name} value={`=${name}`}>
            {name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

/** Preferences first: they are what every conversation goes by. */
function FactGroups({ facts, onAbout }: { facts: MemoryFact[]; onAbout: (name: string) => void }) {
  const preferences = facts.filter((fact) => fact.kind === 'preference')
  const aboutUser = facts.filter(isAboutUser)
  const others = facts.filter((fact) => fact.kind === 'fact' && !isAboutUser(fact))
  return (
    <div className="space-y-5">
      {preferences.length > 0 && (
        <SettingsSection
          title={<FormattedMessage id="settings.memory.group.preferences" defaultMessage="Preferences" />}
          description={
            <FormattedMessage
              id="settings.memory.group.preferences.desc"
              defaultMessage="How you want things done. Agents go by these without looking them up."
            />
          }
        >
          <PreferencesByScope preferences={preferences} onAbout={onAbout} />
        </SettingsSection>
      )}
      {aboutUser.length > 0 && (
        <SettingsSection title={<FormattedMessage id="settings.memory.group.user" defaultMessage="About you" />}>
          <FactList facts={aboutUser} onAbout={onAbout} />
        </SettingsSection>
      )}
      {others.length > 0 && (
        <SettingsSection
          title={
            <>
              <FormattedMessage id="settings.memory.group.facts" defaultMessage="Facts" />
              <Count value={others.length} />
            </>
          }
          description={
            <FormattedMessage
              id="settings.memory.group.facts.desc"
              defaultMessage="Agents look these up when a task needs them."
            />
          }
        >
          <FactList facts={others} onAbout={onAbout} />
        </SettingsSection>
      )}
    </div>
  )
}

/** One block for what applies everywhere, then one for each project that has preferences of its own. */
function PreferencesByScope({ preferences, onAbout }: { preferences: MemoryFact[]; onAbout: (name: string) => void }) {
  const projects = [
    ...new Map(preferences.flatMap(({ project }) => (project ? [[project.path, project]] : []))).values(),
  ].sort((a, b) => a.name.localeCompare(b.name))
  const everywhere = preferences.filter((fact) => fact.project === null)
  return (
    <div className="space-y-4">
      {everywhere.length > 0 && (
        <Scope icon={Globe} name={<FormattedMessage {...ALL_PROJECTS} />} count={everywhere.length}>
          <FactList facts={everywhere} onAbout={onAbout} />
        </Scope>
      )}
      {projects.map((project) => {
        const own = preferences.filter((fact) => fact.project?.path === project.path)
        return (
          <Scope
            key={project.path}
            icon={Folder}
            name={project.name}
            note={
              <FormattedMessage id="settings.memory.scope.projectOnly" defaultMessage="Only used in this project" />
            }
            count={own.length}
          >
            <FactList facts={own} onAbout={onAbout} />
          </Scope>
        )
      })}
    </div>
  )
}

function Scope({
  icon: Icon,
  name,
  note,
  count,
  children,
}: {
  icon: LucideIcon
  name: ReactNode
  note?: ReactNode
  count: number
  children: ReactNode
}) {
  return (
    <div>
      <h3 className="flex h-8 items-center gap-2 text-sm font-medium">
        <Icon aria-hidden className="h-4 w-4 shrink-0 text-muted-foreground" />
        <span className="min-w-0 truncate">
          {name}
          <Count value={count} />
        </span>
        {note && <span className="shrink-0 text-xs font-normal text-muted-foreground">{note}</span>}
      </h3>
      {/* Under the name, not under the icon. */}
      <div className="pl-6">{children}</div>
    </div>
  )
}

const Count = ({ value }: { value: number }) => (
  <span className="ml-1.5 text-xs font-normal tabular-nums text-muted-foreground">{value}</span>
)

function FactList({
  facts,
  onAbout,
  showScope,
}: {
  facts: MemoryFact[]
  onAbout: (name: string) => void
  showScope?: boolean
}) {
  return (
    // Rows reach out by their own padding, so their text lines up with the title above.
    <ul className="-mx-2">
      {facts.map((fact) => (
        <MemoryFactRow key={fact.id} fact={fact} onAbout={onAbout} showScope={showScope} />
      ))}
    </ul>
  )
}
