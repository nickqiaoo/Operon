import { useQueryClient } from '@tanstack/react-query'
import { useChatApi, useChatNodeId } from '@/lib/chat-api-context'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useIntl } from 'react-intl'
import { AlertTriangle, ArrowLeft, Check, ChevronRight, Loader2, RefreshCw } from 'lucide-react'
import type { InstalledSkill, SkillInfo, SkillScope } from '@/types/skill'
import {
  invalidateInstalledSkills,
  refreshAvailableSkills,
  useAvailableSkills,
  useInstalledSkills,
} from '@/lib/skill-queries'
import { projectsOn, useProjectStore } from '@/stores/project-store'
import { Button } from '@/components/ui/button'
import { confirmDialog } from '@/lib/confirm-dialog'
import { EmptyState } from '@/components/ui/empty-state'
import { ScopeProjectNameContext, SkillCard, type SkillListItem } from './SkillCard'
import { FilterInput, ProjectScopeHint, ScopeSwitcher, SourceInput } from './SkillToolbar'
import { SkillDetailView } from './SkillDetailView'

const DEFAULT_SOURCE = 'vercel-labs/agent-skills'

const NO_INSTALLED: InstalledSkill[] = []

const NO_AVAILABLE: SkillInfo[] = []

type SkillSelection = { name: string; scope: SkillScope }

/** Settings supplies its own title. The Plugins page controls selection from its sidebar. */
export function SkillsSettings({
  selection,
  onSelect,
}: { selection?: SkillSelection | null; onSelect?: (skill: SkillSelection | null) => void } = {}) {
  const api = useChatApi()
  const queryClient = useQueryClient()
  const intl = useIntl()
  // Project scope targets the repository root, not the active worktree: a skill is a
  // property of the project, not of whichever branch happens to be checked out, and
  // the repo root is what can be committed and shared with the team. Any project can
  // be picked here; the active one is only where the choice starts.
  const nodeId = useChatNodeId()
  const projects = useProjectStore((s) => projectsOn(s, nodeId))
  const activeProjectId = useProjectStore((s) => ((s.activeNodeId ?? undefined) === nodeId ? s.activeProjectId : null))
  const [scope, setScope] = useState<SkillScope>('global')
  // Kept while the scope is Global too: it's the target of "install into project" there.
  const [scopeProjectId, setScopeProjectId] = useState<number | null>(activeProjectId)
  const scopeProject = projects.find((p) => p.id === scopeProjectId) ?? null
  const projectPath = scopeProject?.rootPath
  const projectName = scopeProject?.name
  const [source, setSource] = useState(DEFAULT_SOURCE)
  const [sourceInput, setSourceInput] = useState(DEFAULT_SOURCE)
  const [filter, setFilter] = useState('')
  const installedQuery = useInstalledSkills(scope, projectPath)
  const availableQuery = useAvailableSkills(source)
  const installed = installedQuery.data ?? NO_INSTALLED
  const available = availableQuery.data ?? NO_AVAILABLE
  const loadingInstalled = installedQuery.isPending
  const loadingAvailable = availableQuery.isFetching
  const [installingNames, setInstallingNames] = useState<Set<string>>(new Set())
  const [removingNames, setRemovingNames] = useState<Set<string>>(new Set())
  const [updatingNames, setUpdatingNames] = useState<Set<string>>(new Set())
  const [actionError, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [localSelected, setLocalSelected] = useState<string | null>(null)
  const inPlugins = selection !== undefined
  const selected = selection === undefined ? localSelected : (selection?.name ?? null)
  if (selection && selection.scope !== scope && (selection.scope === 'global' || projectPath)) setScope(selection.scope)
  const setSelected = (name: string | null) => {
    if (onSelect) onSelect(name ? { name, scope } : null)
    else setLocalSelected(name)
  }
  const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err))
  const error =
    actionError ??
    (installedQuery.error ? `Failed to load installed skills: ${errorText(installedQuery.error)}` : null) ??
    (availableQuery.error ? `Failed to load skills from ${source}: ${errorText(availableQuery.error)}` : null)

  // Losing the project (closed, switched away) must not strand the page on a scope it
  // can no longer load.
  useEffect(() => {
    if (scope === 'project' && !projectPath) setScope('global')
  }, [scope, projectPath])

  // Install / update / uninstall change every scope's shadow flags and the previews.
  const loadInstalled = () => invalidateInstalledSkills(queryClient)

  const handleLoadSource = () => {
    const trimmed = sourceInput.trim()
    if (!trimmed) return
    setError(null)
    setSource(trimmed)
  }

  const withPending = async (
    name: string,
    setPending: React.Dispatch<React.SetStateAction<Set<string>>>,
    run: () => Promise<void>,
  ) => {
    setPending((prev) => new Set(prev).add(name))
    setError(null)
    setNotice(null)
    try {
      await run()
    } finally {
      setPending((prev) => {
        const next = new Set(prev)
        next.delete(name)
        return next
      })
    }
  }

  /** `targetScope` lets the split button install into the scope that isn't selected. */
  const handleInstall = async (skillName: string, targetScope: SkillScope = scope) => {
    await withPending(skillName, setInstallingNames, async () => {
      try {
        const res = await api.skillInstall({
          source,
          skillName,
          scope: targetScope,
          workspacePath: targetScope === 'project' ? projectPath : undefined,
        })
        if (res.error) throw new Error(res.error)
        if (res.output) setNotice(res.output)
        // Installing into the other scope leaves this list unchanged, but the shadow
        // flags depend on both scopes, so reload either way.
        await loadInstalled()
      } catch (err) {
        setError(`Failed to install ${skillName}: ${err instanceof Error ? err.message : String(err)}`)
      }
    })
  }

  const handleUpdate = async (skillName: string) => {
    await withPending(skillName, setUpdatingNames, async () => {
      try {
        const res = await api.skillUpdate({
          skillName,
          scope,
          workspacePath: scope === 'project' ? projectPath : undefined,
        })
        if (res.error) throw new Error(res.error)

        // The server refuses to clobber local edits until the user says so.
        if (res.needsForce) {
          const confirmed = await confirmDialog({
            title: intl.formatMessage(
              { id: 'skill.updateOverwriteTitle', defaultMessage: 'Overwrite your edits to “{name}”?' },
              { name: skillName },
            ),
            description: intl.formatMessage({
              id: 'skill.updateOverwriteHint',
              defaultMessage: 'This skill has local edits. Updating replaces them.',
            }),
            confirmLabel: intl.formatMessage({ id: 'skill.updateOverwrite', defaultMessage: 'Overwrite and update' }),
            destructive: true,
          })
          if (!confirmed) return
          const forced = await api.skillUpdate({
            skillName,
            scope,
            workspacePath: scope === 'project' ? projectPath : undefined,
            force: true,
          })
          if (forced.error) throw new Error(forced.error)
          if (forced.output) setNotice(forced.output)
        } else if (res.output) {
          setNotice(res.output)
        }
        await loadInstalled()
      } catch (err) {
        setError(`Failed to update ${skillName}: ${err instanceof Error ? err.message : String(err)}`)
      }
    })
  }

  const handleRemove = async (skillName: string) => {
    const confirmed = await confirmDialog({
      title: intl.formatMessage(
        { id: 'skill.uninstallTitle', defaultMessage: 'Uninstall “{name}”?' },
        { name: skillName },
      ),
      confirmLabel: intl.formatMessage({ id: 'skill.uninstallConfirmLabel', defaultMessage: 'Uninstall skill' }),
      destructive: true,
    })
    if (!confirmed) return
    await withPending(skillName, setRemovingNames, async () => {
      try {
        const res = await api.skillRemove({
          skillName,
          scope,
          workspacePath: scope === 'project' ? projectPath : undefined,
        })
        if (res.error) throw new Error(res.error)
        if (res.output) setNotice(res.output)
        await loadInstalled()
      } catch (err) {
        setError(`Failed to uninstall ${skillName}: ${err instanceof Error ? err.message : String(err)}`)
      }
    })
  }

  const installedNames = useMemo(() => new Set(installed.map((s) => s.name)), [installed])

  const installedItems = useMemo<SkillListItem[]>(
    () =>
      installed.map((s) => ({
        name: s.name,
        description: s.description ?? '',
        installed: true,
        path: s.path,
        source: s.source,
        updatedAt: s.updatedAt,
        agents: s.agents,
        shadowed: s.shadowed,
        managedBy: s.managedBy,
      })),
    [installed],
  )

  // The library lists what the source offers; already-installed entries stay visible
  // (marked as such) so the source keeps its full catalogue.
  const libraryItems = useMemo<SkillListItem[]>(
    () =>
      available.map((s) => ({
        name: s.name,
        description: s.description,
        installed: installedNames.has(s.name),
      })),
    [available, installedNames],
  )

  const matches = useCallback(
    (item: SkillListItem) => {
      const q = filter.trim().toLowerCase()
      if (!q) return true
      return item.name.toLowerCase().includes(q) || item.description.toLowerCase().includes(q)
    },
    [filter],
  )

  const shownInstalled = useMemo(() => installedItems.filter(matches), [installedItems, matches])
  const shownLibrary = useMemo(() => libraryItems.filter(matches), [libraryItems, matches])

  const refreshAll = () => {
    setError(null)
    void installedQuery.refetch()
    void refreshAvailableSkills(source, api, queryClient).catch(() => {
      // The query's own error state reports it.
    })
  }

  const selectedItem = useMemo(
    () => [...installedItems, ...libraryItems].find((s) => s.name === selected) ?? null,
    [installedItems, libraryItems, selected],
  )

  const otherScope: SkillScope = scope === 'global' ? 'project' : 'global'
  const canUseOtherScope = otherScope === 'global' || Boolean(projectPath)

  return (
    <ScopeProjectNameContext.Provider value={projectName}>
      <div className="space-y-6">
        {/* Toolbar — the scope applies to the list and the detail alike. Back only exists in the
          detail view; leaving Skills altogether is Settings' job. */}
        <div className="flex items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-1.5 text-sm">
            {inPlugins && !selected && (
              <h1 className="text-xl font-semibold">
                {intl.formatMessage({ id: 'settings.tab.skills', defaultMessage: 'Skills' })}
              </h1>
            )}
            {selected && (
              <>
                <Button
                  variant="ghost"
                  size="sm"
                  className="-ml-2 h-8 gap-1.5 rounded-lg px-2.5 text-muted-foreground hover:text-foreground"
                  onClick={() => setSelected(null)}
                >
                  <ArrowLeft className="h-4 w-4" />
                  <span className="text-sm font-medium">
                    {intl.formatMessage({ id: 'settings.tab.skills', defaultMessage: 'Skills' })}
                  </span>
                </Button>
                <ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground/70" />
                <span className="truncate font-semibold tracking-tight">{selected}</span>
              </>
            )}
          </div>
          <div className="flex min-w-0 items-center gap-2">
            {inPlugins && !selected && <FilterInput value={filter} onChange={setFilter} compact />}
            <ScopeSwitcher
              scope={scope}
              projectId={scopeProjectId}
              projects={projects}
              onChange={(nextScope, projectId) => {
                setScope(nextScope)
                if (projectId != null) setScopeProjectId(projectId)
                setSelected(null)
              }}
            />
            <Button
              variant="ghost"
              size="icon"
              className="h-8 w-8 rounded-lg"
              onClick={refreshAll}
              disabled={loadingInstalled || loadingAvailable}
              title={intl.formatMessage({ id: 'common.refresh', defaultMessage: 'Refresh' })}
            >
              {loadingInstalled || loadingAvailable ? (
                <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
              ) : (
                <RefreshCw className="h-4 w-4 text-muted-foreground" />
              )}
            </Button>
          </div>
        </div>

        <div>
          {selected ? (
            <SkillDetailView
              key={`${scope}:${selected}`}
              name={selected}
              source={source}
              scope={scope}
              workspacePath={projectPath}
              installed={installedNames.has(selected)}
              fallbackDescription={selectedItem?.description ?? ''}
              agents={selectedItem?.agents ?? []}
              installing={installingNames.has(selected)}
              removing={removingNames.has(selected)}
              updating={updatingNames.has(selected)}
              canUpdate={Boolean(selectedItem?.source) && !selectedItem?.managedBy}
              managedBy={selectedItem?.managedBy}
              onInstall={() => void handleInstall(selected)}
              onRemove={() => void handleRemove(selected)}
              onUpdate={() => void handleUpdate(selected)}
            />
          ) : (
            <div className="space-y-8">
              {scope === 'project' && projectPath && <ProjectScopeHint path={projectPath} />}

              {error && (
                <div className="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-xs text-destructive">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span className="min-w-0 break-words">{error}</span>
                </div>
              )}

              {notice && !error && (
                <div className="flex items-start gap-2 rounded-lg border border-status-ok/15 bg-status-ok/10 p-3 text-xs text-status-ok">
                  <Check className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span className="min-w-0 break-words">{notice}</span>
                </div>
              )}

              {!inPlugins && <FilterInput value={filter} onChange={setFilter} />}

              <SkillSection
                title={intl.formatMessage({ id: 'skill.installed.title', defaultMessage: 'Installed' })}
                count={installedItems.length}
                loading={loadingInstalled}
                failed={installedQuery.isLoadingError}
                empty={
                  scope === 'project'
                    ? intl.formatMessage({
                        id: 'skill.installed.emptyProject',
                        defaultMessage: 'No skills in this repository yet — install one from the library below.',
                      })
                    : intl.formatMessage({
                        id: 'skill.installed.empty',
                        defaultMessage: 'No skills installed yet — pick one from the library below.',
                      })
                }
                items={shownInstalled}
                scope={scope}
                otherScope={canUseOtherScope ? otherScope : null}
                installingNames={installingNames}
                removingNames={removingNames}
                updatingNames={updatingNames}
                onOpen={setSelected}
                onInstall={handleInstall}
                onRemove={handleRemove}
                onUpdate={handleUpdate}
              />

              <SkillSection
                title={intl.formatMessage({ id: 'skill.browse.title', defaultMessage: 'Library' })}
                subtitle={source}
                toolbar={
                  <SourceInput
                    value={sourceInput}
                    loading={loadingAvailable}
                    onChange={setSourceInput}
                    onLoad={handleLoadSource}
                  />
                }
                count={libraryItems.length}
                failed={availableQuery.isLoadingError}
                loading={availableQuery.isPending}
                empty={intl.formatMessage({
                  id: 'skill.browse.empty',
                  defaultMessage: 'No skills found. Try a different source repository.',
                })}
                items={shownLibrary}
                scope={scope}
                otherScope={canUseOtherScope ? otherScope : null}
                installingNames={installingNames}
                removingNames={removingNames}
                updatingNames={updatingNames}
                onOpen={setSelected}
                onInstall={handleInstall}
                onRemove={handleRemove}
                onUpdate={handleUpdate}
              />
            </div>
          )}
        </div>
      </div>
    </ScopeProjectNameContext.Provider>
  )
}

// ── One list section (Installed / Library) ───────────────────────────────────
function SkillSection({
  title,
  subtitle,
  count,
  loading,
  failed,
  toolbar,
  empty,
  items,
  scope,
  otherScope,
  installingNames,
  removingNames,
  updatingNames,
  onOpen,
  onInstall,
  onRemove,
  onUpdate,
}: {
  title: string
  subtitle?: string
  /** Section-scoped controls, rendered under the heading (Library's source input). */
  toolbar?: React.ReactNode
  count: number
  loading: boolean
  failed: boolean
  empty: string
  items: SkillListItem[]
  scope: SkillScope
  /** The scope the split button offers as a secondary target, if one is usable. */
  otherScope: SkillScope | null
  installingNames: Set<string>
  removingNames: Set<string>
  updatingNames: Set<string>
  onOpen: (name: string) => void
  onInstall: (name: string, scope?: SkillScope) => void
  onRemove: (name: string) => void
  onUpdate: (name: string) => void
}) {
  const intl = useIntl()
  return (
    <section className="space-y-3">
      <div className="flex items-baseline gap-2">
        <h2 className="text-sm font-semibold">{title}</h2>
        {!loading && count > 0 && <span className="text-xs text-muted-foreground">{count}</span>}
        {subtitle && <span className="truncate font-mono text-[11px] text-muted-foreground">{subtitle}</span>}
      </div>

      {toolbar}

      {loading ? (
        <SkillListSkeleton />
      ) : failed ? null : items.length === 0 ? (
        <EmptyState
          title={
            count > 0
              ? intl.formatMessage({ id: 'settings.skills.noMatch', defaultMessage: 'No skills match the filter.' })
              : empty
          }
        />
      ) : (
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {items.map((item) => (
            <SkillCard
              key={item.name}
              item={item}
              scope={scope}
              otherScope={otherScope}
              installing={installingNames.has(item.name)}
              removing={removingNames.has(item.name)}
              updating={updatingNames.has(item.name)}
              onOpen={() => onOpen(item.name)}
              onInstall={(target) => onInstall(item.name, target)}
              onRemove={() => onRemove(item.name)}
              onUpdate={() => onUpdate(item.name)}
            />
          ))}
        </div>
      )}
    </section>
  )
}

function SkillListSkeleton() {
  return (
    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
      {[0, 1, 2, 3].map((i) => (
        <div key={i} className="h-[68px] animate-pulse rounded-xl bg-muted/10" />
      ))}
    </div>
  )
}
