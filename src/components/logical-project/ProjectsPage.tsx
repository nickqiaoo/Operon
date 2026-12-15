import { useNativeShellOverlay } from "@/hooks/useNativeShellOverlay"
import { BotAvatar } from "@/components/icons/BotAvatar"
import { useState } from "react"
import { useIntl } from "react-intl"
import { Archive, ArchiveRestore, FolderGit2, MessagesSquare } from "lucide-react"
import { toast } from "sonner"
import type { Agent } from "@/types/channel"
import type { LogicalProject } from "@shared/coordinators"
import { Directory, DirectoryRow, useProjectDirectory, useDirectoryMachines } from "@/components/coordinator/Directory"
import { ProjectMark } from "@/components/coordinator/Identity"
import { DropdownMenuItem } from "@/components/ui/dropdown-menu"
import { useChatAttention } from "@/components/active/ActiveConversations"
import { apiOn } from "@/lib/chat-api-context"
import { useBots } from "@/lib/bot-queries"
import { coordinatorErrorMessage, storeLogicalProject } from "@/lib/coordinator-queries"
import { formatRelativeTime } from "@/lib/format"
import { cn } from "@/lib/utils"
import { useNavigationStore } from "@/stores/navigation-store"
import { useProjectStore } from "@/stores/project-store"
import { NewProjectDialog } from "./NewProjectDialog"

export function ProjectsPage({ mobile = false }: { mobile?: boolean } = {}) {
  const intl = useIntl()
  const directory = useDirectoryMachines()
  const [current, ...peers] = directory.machines
  const { sources: all, isError } = useProjectDirectory(directory)
  const sources = all.filter(source => directory.matches(source.nodeId))
  const projects = sources.flatMap(source => source.items)
  const sourceOf = (p: LogicalProject) => sources.find(s => s.nodeId === p.coordinatorRef.nodeId) ?? current
  const { bots } = useBots()
  const repositories = useProjectStore(s => s.projects)
  const [query, setQuery] = useState("")
  const [creating, setCreating] = useState(false)
  const [showArchived, setShowArchived] = useState(false)
  useNativeShellOverlay(mobile && creating, { fullscreen: true })
  const filter = query.trim().toLowerCase()
  const archived = projects.filter(p => p.archived).length
  const includeArchived = showArchived || archived === projects.length
  const rows = projects
    .filter(p => (includeArchived || !p.archived) && (!filter || [p.name, p.description, p.instructions].some(v => v.toLowerCase().includes(filter))))
    .sort((a, b) => Number(a.archived) - Number(b.archived) || b.updatedAt - a.updatedAt)

  return (
    <>
      <NewProjectDialog initial={directory.selected === "all" ? undefined : directory.selected} open={creating} onClose={() => setCreating(false)} />
      <Directory mobile={mobile} kind="projects" title={intl.formatMessage({ id: "sidebar.projects", defaultMessage: "Projects" })}
        query={query} onSearch={setQuery} searchLabel={intl.formatMessage({ id: "projects.search", defaultMessage: "Search projects" })}
        machines={{ ...directory, machines: all }}
        newLabel={intl.formatMessage({ id: "projects.new", defaultMessage: "New project" })} onCreate={() => setCreating(true)}
        count={rows.length} loading={directory.discovering || sources.some(s => s.pending)}
        error={isError && !peers.length ? intl.formatMessage({ id: "projects.loadFailed", defaultMessage: "Could not load projects" }) : undefined}
        empty={projects.length ? undefined : {
          icon: <ProjectMark id="projects" className="size-14" />,
          title: intl.formatMessage({ id: "projects.empty.title", defaultMessage: "Start a project" }),
          body: intl.formatMessage({ id: "projects.empty.body", defaultMessage: "A project keeps one long conversation about a goal, starts threads for the work, and follows them for you." }),
        }}
        filters={<>
          {archived > 0 && archived < projects.length && (
          <button type="button" aria-pressed={showArchived} onClick={() => setShowArchived(!showArchived)}
            className="flex items-center gap-1.5 rounded-lg px-2 py-1 hover:bg-row-hover aria-pressed:bg-tint-muted aria-pressed:text-tint-soft">
            <Archive className="size-3.5" />
            {intl.formatMessage({ id: "projects.includeArchived", defaultMessage: "Include archived ({count})" }, { count: archived })}
          </button>
        )}</>}>
        {rows.map(project => {
          const source = sourceOf(project)
          const local = project.links.filter(l => l.target.nodeId === project.coordinatorRef.nodeId)
          const repoNames = source.nodeId ? [] : local.filter(l => l.target.kind === "repository").map(l => repositories.find(r => r.id === l.target.id)?.name ?? `#${l.target.id}`)
          const linkedBots = source.nodeId ? [] : local.filter(l => l.target.kind === "bot").map(l => bots.find(b => b.id === l.target.id) ?? { id: l.target.id, name: `#${l.target.id}` })
          return <ProjectRow key={project.coordinatorRef.nodeId + "/" + project.logicalProjectId} nodeId={source.nodeId}
            machine={peers.length ? source.label : undefined} offline={!source.online} project={project} repos={repoNames} bots={linkedBots} />
        })}
      </Directory>
    </>
  )
}

function ProjectRow({ project, repos, bots, machine, nodeId, offline }: { machine?: string; nodeId?: string; offline: boolean; project: LogicalProject; repos: string[]; bots: Pick<Agent, "id" | "name" | "avatarId">[] }) {
  const intl = useIntl()
  const botNames = bots.map(b => b.name).join(", ")
  const attention = useChatAttention(project.coordinatorRef.chatId, nodeId)
  const open = () => useNavigationStore.getState().showMain({ kind: "project", nodeId, logicalProjectId: project.logicalProjectId })
  const chats = project.links.filter(l => l.target.kind === "chat").length
  const chatLabel = intl.formatMessage({ id: "projects.chatCount", defaultMessage: "{count, plural, one {# chat} other {# chats}}" }, { count: chats })
  const summary = project.description || project.instructions
  const toggleArchive = async () => {
    try {
      storeLogicalProject(await apiOn(nodeId).logicalProjectUpdate(project.logicalProjectId, { version: project.version, archived: !project.archived }), nodeId)
    } catch (error) {
      toast.error(coordinatorErrorMessage(intl, error))
    }
  }

  return (
    <DirectoryRow machine={machine} disabled={offline} name={project.name} testId={`projects-row-${nodeId ? nodeId + "-" : ""}${project.logicalProjectId}`} onOpen={open} menu={
      <DropdownMenuItem onSelect={() => void toggleArchive()}>
        {project.archived ? <ArchiveRestore className="size-4" /> : <Archive className="size-4" />}
        {project.archived
          ? intl.formatMessage({ id: "project.unarchive", defaultMessage: "Unarchive" })
          : intl.formatMessage({ id: "projects.archive", defaultMessage: "Archive" })}
      </DropdownMenuItem>
    }>
      <span className="relative shrink-0">
        <ProjectMark id={project.logicalProjectId} className={cn("size-9", project.archived && "opacity-50 grayscale")} />
        {(attention === "needs" || attention === "running") && (
          <span className={cn("absolute bottom-0 right-0 size-2.5 rounded-full ring-2 ring-background",
            attention === "needs" ? "bg-accent-warm" : "animate-pulse bg-status-info")} />
        )}
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-2 font-medium">
          <span className="truncate">{project.name}</span>
          {project.archived && <span className="rounded-md bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
            {intl.formatMessage({ id: "projects.archived", defaultMessage: "Archived" })}
          </span>}
        </span>
        <span className="mt-1 flex items-center gap-2 text-xs text-muted-foreground">
          <span className="flex shrink-0 items-center gap-1.5"><MessagesSquare className="size-3.5" />{chatLabel}</span>
          {repos.length > 0 && <span className="flex min-w-0 items-center gap-1.5" title={repos.join(", ")}>
            <span aria-hidden>·</span><FolderGit2 className="size-3.5 shrink-0" /><span className="truncate">{repos.join(", ")}</span>
          </span>}
          {summary && <span className="hidden min-w-0 truncate @lg:block">·&ensp;{summary}</span>}
        </span>
      </span>
      {bots.length > 0 && (
        <span className="hidden items-center -space-x-1 @sm:flex" title={botNames} aria-label={botNames}>
          {bots.slice(0, 3).map(bot => <BotAvatar key={bot.id} bot={bot} className="size-7 rounded-full bg-background ring-2 ring-background" />)}
          {bots.length > 3 && <span className="pl-2 text-xs text-muted-foreground">+{bots.length - 3}</span>}
        </span>
      )}
      <time className="min-w-12 text-right text-xs tabular-nums text-muted-foreground" title={new Date(project.updatedAt).toLocaleString()}>
        {formatRelativeTime(intl, project.updatedAt, { compact: true })}
      </time>
    </DirectoryRow>
  )
}
