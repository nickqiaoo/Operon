import { useQueryClient } from '@tanstack/react-query'
import { useChatApi, useChatNodeId } from '@/lib/chat-api-context'
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react"
import { useIntl } from "react-intl"
import {
  AlertTriangle,
  ArrowLeft,
  Blocks,
  Check,
  ChevronDown,
  ChevronRight,
  Download,
  FileText,
  Folder,
  Globe,
  Loader2,
  Package,
  RefreshCw,
  Search,
  Trash2,
} from "lucide-react"
import type { InstalledSkill, SkillInfo, SkillManagedBy, SkillScope } from "@/types/skill"
import { invalidateInstalledSkills, refreshAvailableSkills, useAvailableSkills, useInstalledSkills, useSkillDetail } from "@/lib/skill-queries"
import { SkillIcon } from "@/components/icons/SkillIcon"
import { openPluginsPage } from "@/lib/open-settings"
import { projectsOn, useProjectStore, type Project } from "@/stores/project-store"
import { AgentBadges, AgentChips } from "./AgentBadges"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { MarkdownRenderer } from "@/components/ui/markdown-renderer"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Select, SelectContent, SelectItem, SelectSeparator, SelectTrigger, SelectValue } from "@/components/ui/select"
import { cn } from "@/lib/utils"
import { formatBytes, formatRelativeTime } from "@/lib/format"

const DEFAULT_SOURCE = "vercel-labs/agent-skills"
const NO_INSTALLED: InstalledSkill[] = []
const NO_AVAILABLE: SkillInfo[] = []

/** The project the page's project scope points at, named in "Install into …". */
const ScopeProjectNameContext = createContext<string | undefined>(undefined)

/** A skill as shown in the list — installed, available, or both. */
interface SkillListItem {
  name: string
  description: string
  installed: boolean
  /** Installed location, shown on the detail screen. */
  path?: string
  /** `owner/repo` it was installed from, when Operon has a record of it. */
  source?: string
  updatedAt?: string
  /** Agents that can see this skill. */
  agents?: string[]
  /** A project skill of the same name wins over this global one. */
  shadowed?: boolean
  /** Provided by a plugin — managed from the Plugins page, not here. */
  managedBy?: SkillManagedBy
}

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
  const activeProjectId = useProjectStore((s) => (s.activeNodeId ?? undefined) === nodeId ? s.activeProjectId : null)
  const [scope, setScope] = useState<SkillScope>("global")
  // Kept while the scope is Global too: it's the target of "install into project" there.
  const [scopeProjectId, setScopeProjectId] = useState<number | null>(activeProjectId)
  const scopeProject = projects.find((p) => p.id === scopeProjectId) ?? null
  const projectPath = scopeProject?.rootPath
  const projectName = scopeProject?.name
  const [source, setSource] = useState(DEFAULT_SOURCE)
  const [sourceInput, setSourceInput] = useState(DEFAULT_SOURCE)
  const [filter, setFilter] = useState("")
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
  const selected = selection === undefined ? localSelected : selection?.name ?? null
  if (selection && selection.scope !== scope && (selection.scope === "global" || projectPath)) setScope(selection.scope)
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
    if (scope === "project" && !projectPath) setScope("global")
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
          workspacePath: targetScope === "project" ? projectPath : undefined,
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
          workspacePath: scope === "project" ? projectPath : undefined,
        })
        if (res.error) throw new Error(res.error)

        // The server refuses to clobber local edits until the user says so.
        if (res.needsForce) {
          const confirmed = window.confirm(
            intl.formatMessage(
              {
                id: "skill.updateOverwriteConfirm",
                defaultMessage:
                  '"{name}" has local edits. Updating will overwrite them. Continue?',
              },
              { name: skillName },
            ),
          )
          if (!confirmed) return
          const forced = await api.skillUpdate({
            skillName,
            scope,
            workspacePath: scope === "project" ? projectPath : undefined,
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
    const confirmed = window.confirm(
      intl.formatMessage({ id: "skill.uninstallConfirm", defaultMessage: 'Uninstall skill "{name}"?' }, { name: skillName }),
    )
    if (!confirmed) return
    await withPending(skillName, setRemovingNames, async () => {
      try {
        const res = await api.skillRemove({
          skillName,
          scope,
          workspacePath: scope === "project" ? projectPath : undefined,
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
        description: s.description ?? "",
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

  const otherScope: SkillScope = scope === "global" ? "project" : "global"
  const canUseOtherScope = otherScope === "global" || Boolean(projectPath)

  return (
    <ScopeProjectNameContext.Provider value={projectName}>
    <div className="space-y-6">
      {/* Toolbar — the scope applies to the list and the detail alike. Back only exists in the
          detail view; leaving Skills altogether is Settings' job. */}
      <div className="flex items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-1.5 text-sm">
          {inPlugins && !selected && (
            <h1 className="text-xl font-semibold">
              {intl.formatMessage({ id: "settings.tab.skills", defaultMessage: "Skills" })}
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
                  {intl.formatMessage({ id: "settings.tab.skills", defaultMessage: "Skills" })}
                </span>
              </Button>
              <ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground/60" />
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
            title={intl.formatMessage({ id: "common.refresh", defaultMessage: "Refresh" })}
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
            fallbackDescription={selectedItem?.description ?? ""}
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
            {scope === "project" && projectPath && <ProjectScopeHint path={projectPath} />}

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
              title={intl.formatMessage({ id: "skill.installed.title", defaultMessage: "Installed" })}
              count={installedItems.length}
              loading={loadingInstalled}
              failed={installedQuery.isLoadingError}
              empty={
                scope === "project"
                  ? intl.formatMessage({
                      id: "skill.installed.emptyProject",
                      defaultMessage: "No skills in this project yet — install one from the library below.",
                    })
                  : intl.formatMessage({
                      id: "skill.installed.empty",
                      defaultMessage: "No skills installed yet — pick one from the library below.",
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
              title={intl.formatMessage({ id: "skill.browse.title", defaultMessage: "Library" })}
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
                id: "skill.browse.empty",
                defaultMessage: "No skills found. Try a different source repository.",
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

// ── Scope: which set of directories the whole page is talking about ──────────
/** Global, or any one project — not just the one whose workspace happens to be open. */
function ScopeSwitcher({
  scope,
  projectId,
  projects,
  onChange,
}: {
  scope: SkillScope
  projectId: number | null
  projects: Project[]
  onChange: (scope: SkillScope, projectId?: number) => void
}) {
  const intl = useIntl()
  const value = scope === "project" && projectId != null ? `project:${projectId}` : "global"

  return (
    <Select
      value={value}
      onValueChange={(next) => {
        if (next === "global") onChange("global")
        else onChange("project", Number(next.slice("project:".length)))
      }}
    >
      <SelectTrigger size="sm" className="w-auto max-w-56 gap-1.5 border-border/50 bg-muted/20 text-xs shadow-none">
        {scope === "global" ? <Globe className="h-3.5 w-3.5 shrink-0" /> : <Folder className="h-3.5 w-3.5 shrink-0" />}
        <SelectValue />
      </SelectTrigger>
      <SelectContent position="popper" align="end" sideOffset={6}>
        <SelectItem value="global">
          {intl.formatMessage({ id: "skill.scope.global", defaultMessage: "Global" })}
        </SelectItem>
        {projects.length > 0 && <SelectSeparator />}
        {projects.map((p) => (
          <SelectItem key={p.id} value={`project:${p.id}`}>
            {p.name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

/**
 * Project installs write into the user's repository, which the CLI equivalent makes
 * obvious by running in that directory and this GUI does not. Say it once, up front.
 */
function ProjectScopeHint({ path }: { path: string }) {
  const intl = useIntl()
  return (
    <div className="flex items-start gap-2 rounded-lg border border-border/40 bg-muted/20 p-3 text-xs text-muted-foreground">
      <Folder className="mt-0.5 h-3.5 w-3.5 shrink-0" />
      <span className="min-w-0 break-words">
        <code className="font-mono text-foreground">{path}/.agents/skills</code>{" "}
        {intl.formatMessage({
          id: "skill.scope.projectHint",
          defaultMessage:
            "— project skills are written into the repository and will show up in git status. Commit them to share the set with your team.",
        })}
      </span>
    </div>
  )
}

// ── Filter: page-level, narrows both Installed and Library ───────────────────
function FilterInput({
  value,
  onChange,
  compact,
}: {
  value: string
  onChange: (value: string) => void
  compact?: boolean
}) {
  const intl = useIntl()
  return (
    <div className="relative">
      <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground/60" />
      <Input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={intl.formatMessage({
          id: "skill.filter.placeholder",
          defaultMessage: "Filter installed and library skills…",
        })}
        className={cn("border-border/50 bg-background pl-9 text-sm shadow-none", compact ? "h-8" : "h-9")}
      />
    </div>
  )
}

// ── Source: scoped to the Library section, which is all it affects ───────────
function SourceInput({
  value,
  loading,
  onChange,
  onLoad,
}: {
  value: string
  loading: boolean
  onChange: (value: string) => void
  onLoad: () => void
}) {
  const intl = useIntl()
  return (
    <div className="flex gap-2">
      <Input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") onLoad()
        }}
        placeholder="owner/repo"
        className="h-8 flex-1 border-border/50 bg-background font-mono text-xs shadow-none"
        spellCheck={false}
      />
      <Button
        size="sm"
        variant="secondary"
        className="h-8 shrink-0 gap-1.5"
        onClick={onLoad}
        disabled={loading || !value.trim()}
      >
        {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
        {intl.formatMessage({ id: "skill.browse.loadSource", defaultMessage: "Load" })}
      </Button>
    </div>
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
  return (
    <section className="space-y-3">
      <div className="flex items-baseline gap-2">
        <h2 className="text-sm font-semibold">{title}</h2>
        {!loading && count > 0 && <span className="text-xs text-muted-foreground">{count}</span>}
        {subtitle && (
          <span className="truncate font-mono text-[11px] text-muted-foreground/70">{subtitle}</span>
        )}
      </div>

      {toolbar}

      {loading ? (
        <SkillListSkeleton />
      ) : failed ? null : items.length === 0 ? (
        <div className="p-6 text-center text-xs text-muted-foreground">
          {count > 0 ? "No skills match the filter." : empty}
        </div>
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

// ── Skill card: the whole card opens the preview ─────────────────────────────
function SkillCard({
  item,
  scope,
  otherScope,
  installing,
  removing,
  updating,
  onOpen,
  onInstall,
  onRemove,
  onUpdate,
}: {
  item: SkillListItem
  scope: SkillScope
  otherScope: SkillScope | null
  installing: boolean
  removing: boolean
  updating: boolean
  onOpen: () => void
  onInstall: (scope?: SkillScope) => void
  onRemove: () => void
  onUpdate: () => void
}) {
  const intl = useIntl()
  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault()
          onOpen()
        }
      }}
      className={cn(
        "group flex min-w-0 cursor-pointer items-start gap-3 rounded-xl p-3 text-left",
        "transition-colors hover:bg-row-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/30",
      )}
    >
      <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-muted/50">
        <SkillIcon variant="color" className="h-5 w-5" />
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <span className="truncate text-sm font-medium">{item.name}</span>
          {item.installed && <Check className="h-3.5 w-3.5 shrink-0 text-tint" />}
        </div>
        <p className="mt-0.5 line-clamp-2 text-xs leading-relaxed text-muted-foreground">
          {item.description || intl.formatMessage({ id: "skill.noDescription", defaultMessage: "No description." })}
        </p>
        {item.installed && <SkillCardMeta item={item} />}
      </div>
      {item.installed && item.managedBy ? (
        <ManagedByPluginButton managedBy={item.managedBy} compact />
      ) : item.installed ? (
        <div className="flex shrink-0 items-center gap-0.5">
          {item.source && (
            <Button
              size="sm"
              variant="ghost"
              className="h-7 w-7 shrink-0 text-muted-foreground/60 hover:text-foreground"
              disabled={updating}
              title={intl.formatMessage({ id: "skill.update", defaultMessage: "Update" })}
              onClick={(e) => {
                e.stopPropagation()
                onUpdate()
              }}
            >
              {updating ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <RefreshCw className="h-3.5 w-3.5" />
              )}
            </Button>
          )}
          <Button
            size="sm"
            variant="ghost"
            className="h-7 w-7 shrink-0 text-muted-foreground/60 hover:text-destructive"
            disabled={removing}
            title={intl.formatMessage({ id: "skill.uninstall", defaultMessage: "Uninstall" })}
            onClick={(e) => {
              e.stopPropagation()
              onRemove()
            }}
          >
            {removing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
          </Button>
        </div>
      ) : (
        <InstallButton
          scope={scope}
          otherScope={otherScope}
          installing={installing}
          onInstall={onInstall}
        />
      )}
    </div>
  )
}

/** Provenance line: where it came from, when, and who can see it. */
function SkillCardMeta({ item }: { item: SkillListItem }) {
  const intl = useIntl()
  const agentCount = item.agents?.length ?? 0

  return (
    <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-muted-foreground/70">
      {item.managedBy ? (
        <span className="inline-flex min-w-0 items-center gap-1">
          <Blocks className="h-3 w-3 shrink-0" />
          <span className="truncate">
            {intl.formatMessage(
              { id: "skill.viaPlugin", defaultMessage: "via {plugin}" },
              { plugin: item.managedBy.displayName },
            )}
          </span>
        </span>
      ) : item.source && (
        <span className="inline-flex min-w-0 items-center gap-1" title={item.source}>
          <Package className="h-3 w-3 shrink-0" />
          <span className="truncate font-mono">{item.source}</span>
        </span>
      )}
      {item.updatedAt && <span className="shrink-0">{formatRelativeTime(intl, item.updatedAt)}</span>}
      {agentCount > 0 && <AgentBadges agents={item.agents!} />}
      {item.shadowed && (
        <Badge
          variant="outline"
          className="gap-1 border-status-warn/15 bg-status-warn/10 px-1.5 py-0 text-[10px] font-normal text-status-warn"
          title={intl.formatMessage({
            id: "skill.shadowedHint",
            defaultMessage:
              "A project skill with this name takes priority — agents will load that one instead.",
          })}
        >
          <AlertTriangle className="h-2.5 w-2.5" />
          {intl.formatMessage({ id: "skill.shadowed", defaultMessage: "Shadowed by project" })}
        </Badge>
      )}
    </div>
  )
}

/**
 * A plugin-provided skill is added and removed with its plugin, so instead of Update/Uninstall
 * it offers a way to the plugin's page.
 */
function ManagedByPluginButton({ managedBy, compact = false }: { managedBy: SkillManagedBy; compact?: boolean }) {
  const intl = useIntl()
  const label = intl.formatMessage({ id: "skill.manageInPlugins", defaultMessage: "Manage in Plugins" })
  return (
    <Button
      size="sm"
      variant="ghost"
      className={cn("shrink-0 gap-1.5 text-muted-foreground hover:text-foreground", compact ? "h-7 text-xs" : "h-8")}
      title={intl.formatMessage(
        { id: "skill.managedHint", defaultMessage: "Provided by the {plugin} plugin" },
        { plugin: managedBy.displayName },
      )}
      onClick={(e) => {
        e.stopPropagation()
        openPluginsPage(managedBy.plugin)
      }}
    >
      <Blocks className="h-3.5 w-3.5" />
      {label}
    </Button>
  )
}

/**
 * Install into the current scope, with the other scope one click away.
 *
 * Collapses to a plain button when there is no second scope to offer, so a user
 * without a project open never sees a dropdown with one item in it.
 */
function InstallButton({
  scope,
  otherScope,
  installing,
  onInstall,
}: {
  scope: SkillScope
  otherScope: SkillScope | null
  installing: boolean
  onInstall: (scope?: SkillScope) => void
}) {
  const intl = useIntl()
  const projectName = useContext(ScopeProjectNameContext)
  const label = intl.formatMessage({ id: "skill.install", defaultMessage: "Install" })

  const primary = (
    <Button
      size="sm"
      variant="ghost"
      className={cn("h-7 shrink-0 gap-1.5 text-xs text-muted-foreground", otherScope && "pr-1")}
      disabled={installing}
      onClick={(e) => {
        e.stopPropagation()
        onInstall(scope)
      }}
    >
      {installing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
      {label}
    </Button>
  )

  if (!otherScope) return primary

  return (
    <div className="flex shrink-0 items-center" onClick={(e) => e.stopPropagation()}>
      {primary}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            size="sm"
            variant="ghost"
            className="h-7 w-6 shrink-0 px-0 text-muted-foreground/60 hover:text-foreground"
            disabled={installing}
            title={intl.formatMessage({ id: "skill.installElsewhere", defaultMessage: "Install elsewhere" })}
          >
            <ChevronDown className="h-3.5 w-3.5" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-[200px]">
          <DropdownMenuItem onClick={() => onInstall(otherScope)} className="gap-2 text-xs">
            {otherScope === "global" ? (
              <Globe className="h-3.5 w-3.5" />
            ) : (
              <Folder className="h-3.5 w-3.5" />
            )}
            {otherScope === "global"
              ? intl.formatMessage({ id: "skill.installGlobal", defaultMessage: "Install globally" })
              : intl.formatMessage(
                  { id: "skill.installIntoProject", defaultMessage: "Install into {project}" },
                  { project: projectName ?? "project" },
                )}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}

/** Coarse relative time — the exact minute never matters for an install date. */
// ── Detail: the rendered SKILL.md, read from the install or the source repo ──
function SkillDetailView({
  name,
  source,
  scope,
  workspacePath,
  installed,
  fallbackDescription,
  agents,
  installing,
  removing,
  updating,
  canUpdate,
  managedBy,
  onInstall,
  onRemove,
  onUpdate,
}: {
  name: string
  source: string
  scope: SkillScope
  workspacePath?: string
  installed: boolean
  fallbackDescription: string
  /** Agents this skill is installed for; empty when previewing from the library. */
  agents: string[]
  installing: boolean
  removing: boolean
  updating: boolean
  canUpdate: boolean
  managedBy?: SkillManagedBy
  onInstall: () => void
  onRemove: () => void
  onUpdate: () => void
}) {
  const intl = useIntl()
  const scopeProjectName = useContext(ScopeProjectNameContext)
  // Keyed by `installed` and refreshed after an update, so the preview switches
  // between the installed copy and the source repo copy.
  const detailQuery = useSkillDetail(name, source, scope, workspacePath, installed)
  const detail = detailQuery.data ?? null
  const loading = detailQuery.isPending || (updating && detailQuery.isFetching)
  const error = detailQuery.error ? (detailQuery.error instanceof Error ? detailQuery.error.message : String(detailQuery.error)) : null

  const description = detail?.description || fallbackDescription

  return (
    <div className="space-y-6">
      <header className="space-y-3">
        <div className="flex items-start gap-3">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-tint-muted text-tint">
            <Package className="h-4 w-4" />
          </div>
          <div className="min-w-0 flex-1">
            <h1 className="truncate text-lg font-semibold tracking-tight">{name}</h1>
            {description && <p className="mt-1 text-sm leading-relaxed text-muted-foreground">{description}</p>}
          </div>
          {installed && managedBy ? (
            <ManagedByPluginButton managedBy={managedBy} />
          ) : installed ? (
            <div className="flex shrink-0 items-center gap-1.5">
              {canUpdate && (
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-8 gap-1.5 text-muted-foreground hover:text-foreground"
                  disabled={updating}
                  onClick={onUpdate}
                >
                  {updating ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <RefreshCw className="h-3.5 w-3.5" />
                  )}
                  {intl.formatMessage({ id: "skill.update", defaultMessage: "Update" })}
                </Button>
              )}
              <Button
                size="sm"
                variant="ghost"
                className="h-8 gap-1.5 text-muted-foreground hover:text-destructive"
                disabled={removing}
                onClick={onRemove}
              >
                {removing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
                {intl.formatMessage({ id: "skill.uninstall", defaultMessage: "Uninstall" })}
              </Button>
            </div>
          ) : (
            <Button size="sm" variant="secondary" className="h-8 shrink-0 gap-1.5" disabled={installing} onClick={onInstall}>
              {installing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
              {intl.formatMessage({ id: "skill.install", defaultMessage: "Install" })}
            </Button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {installed && (
            <Badge variant="outline" className="gap-1 border-border/50 bg-tint-muted px-2 py-0.5 text-[11px] font-normal text-tint">
              <Check className="h-3 w-3" />
              {intl.formatMessage({ id: "skill.badge.installed", defaultMessage: "Installed" })}
            </Badge>
          )}
          <Badge
            variant="outline"
            className="gap-1 border-border/50 px-2 py-0.5 text-[11px] font-normal text-muted-foreground"
          >
            {scope === "global" ? <Globe className="h-3 w-3" /> : <Folder className="h-3 w-3" />}
            {scope === "global"
              ? intl.formatMessage({ id: "skill.scope.global", defaultMessage: "Global" })
              : scopeProjectName ?? intl.formatMessage({ id: "skill.scope.project", defaultMessage: "Project" })}
          </Badge>
          {detail?.path && (
            <Badge
              variant="outline"
              className="max-w-full border-border/50 px-2 py-0.5 font-mono text-[11px] font-normal text-muted-foreground"
              title={detail.path}
            >
              <span className="truncate">{detail.path}</span>
            </Badge>
          )}
          {detail && Object.entries(detail.metadata).map(([key, value]) => (
            <Badge
              key={key}
              variant="outline"
              className="max-w-full border-border/50 px-2 py-0.5 text-[11px] font-normal text-muted-foreground"
              title={`${key}: ${value}`}
            >
              <span className="truncate">
                {key}: {value}
              </span>
            </Badge>
          ))}
        </div>

        {installed && agents.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] text-muted-foreground/70">
              {intl.formatMessage({ id: "skill.availableIn", defaultMessage: "Available in" })}
            </span>
            <AgentChips agents={agents} />
          </div>
        )}
      </header>

      {loading ? (
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" />
          {intl.formatMessage({ id: "skill.detail.loading", defaultMessage: "Loading SKILL.md…" })}
        </div>
      ) : error ? (
        <div className="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-xs text-destructive">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span className="min-w-0 break-words">{error}</span>
        </div>
      ) : detail ? (
        <>
          <div className="py-3">
            {detail.content ? (
              <MarkdownRenderer content={detail.content} />
            ) : (
              <p className="text-xs text-muted-foreground">
                {intl.formatMessage({ id: "skill.detail.emptyBody", defaultMessage: "SKILL.md has no body content." })}
              </p>
            )}
          </div>

          {detail.files.length > 0 && (
            <section className="space-y-2">
              <h2 className="text-xs font-semibold text-muted-foreground">
                {intl.formatMessage(
                  { id: "skill.detail.files", defaultMessage: "Bundled files ({count})" },
                  { count: detail.files.length },
                )}
              </h2>
              <div className="divide-y divide-border/40">
                {detail.files.map((file) => (
                  <div key={file.path} className="flex items-center gap-2 py-2 text-xs">
                    <FileText className="h-3.5 w-3.5 shrink-0 text-muted-foreground/60" />
                    <span className="min-w-0 flex-1 truncate font-mono">{file.path}</span>
                    <span className="shrink-0 text-muted-foreground">{formatBytes(file.size)}</span>
                  </div>
                ))}
              </div>
            </section>
          )}
        </>
      ) : null}
    </div>
  )
}

