import { useState } from "react"
import { toast } from "sonner"
import { useIntl, type IntlShape } from "react-intl"
import { AlertCircle, Loader2, Plus, Trash2 } from "lucide-react"
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem } from "@/components/ui/dropdown-menu"
import { api } from "@/lib/api"
import { patchCanvasWorkflowList, useCanvasWorkflows, deleteWorkflowDocument } from "@/lib/canvas-workflow-queries"
import { useProjectStore, type Project } from "@/stores/project-store"
import { useNavigationStore } from "@/stores/navigation-store"
import { useProjectFilter } from "@/components/project/ProjectFilterSelect"
import {
  NoPanelMatches,
  PanelList,
  panelEntry,
  panelIcon,
  panelRow,
  type PanelListProps,
} from "@/components/project/PanelList"

export const WORKFLOW_FILTER = "operon.workflowProjectFilter"

export async function createWorkflow(project: Project, intl: IntlShape) {
  const workspace = project.workspaces.find((w) => w.worktreePath === project.rootPath) ?? project.workspaces[0]
  try {
    const { workflow } = await api.canvasWorkflowCreate({
      name: intl.formatMessage({ id: "canvas.untitledWorkflow", defaultMessage: "Untitled Workflow" }),
      workspaceId: workspace?.id,
      nodes: [],
      edges: [],
    })
    patchCanvasWorkflowList((items) => [workflow, ...items])
    useNavigationStore.getState().selectWorkflow(workflow.id)
    return true
  } catch (error) {
    toast.error(intl.formatMessage({ id: "workflow.createFailed", defaultMessage: "Could not create workflow" }), {
      description: String(error),
    })
    return false
  }
}

export function WorkflowList({ shown, onNavigate }: PanelListProps) {
  const intl = useIntl()
  const [filter] = useProjectFilter(WORKFLOW_FILTER)
  const projects = useProjectStore((s) => s.projects)
  const active = useProjectStore((s) => s.activeProjectId)
  const selected = useNavigationStore((s) => s.workflowId)
  const target = projects.find((p) => p.id === (filter ?? active)) ?? projects[0]
  const [menuHost, setMenuHost] = useState<HTMLDivElement | null>(null)
  const { workflows, isSuccess } = useCanvasWorkflows({ enabled: shown, poll: true })
  const create = async (p: Project) => {
    if (await createWorkflow(p, intl)) onNavigate()
  }
  const remove = async (id: number, name: string) => {
    if (
      !window.confirm(
        intl.formatMessage({ id: "workflow.delete", defaultMessage: 'Delete workflow "{name}"?' }, { name }),
      )
    )
      return
    try {
      await deleteWorkflowDocument(id)
    } catch (error) {
      toast.error(intl.formatMessage({ id: "workflow.deleteFailed", defaultMessage: "Could not delete workflow" }), {
        description: String(error),
      })
      return
    }
    const nav = useNavigationStore.getState()
    if (nav.workflowId === id) {
      if (nav.main.kind === "canvas") nav.selectWorkflow(null)
      else useNavigationStore.setState({ workflowId: null })
    }
  }
  const projectByWorkspace = new Map(
    projects.flatMap((project) => project.workspaces.map((workspace) => [workspace.id, project.id] as const)),
  )
  const newLabel = intl.formatMessage({ id: "canvas.library.new", defaultMessage: "New workflow" })
  const createTitle = (p: Project) =>
    intl.formatMessage({ id: "workflow.createIn", defaultMessage: "Create workflow in {project}" }, { project: p.name })
  return (
    <PanelList title={intl.formatMessage({ id: "canvas.workflows", defaultMessage: "Workflows" })}>
      {(search) => {
        const groups = [...projects, null].flatMap((p) => {
          if (filter && p?.id !== filter) return []
          const rows = workflows.filter(
            (w) =>
              (w.workspaceId == null ? undefined : projectByWorkspace.get(w.workspaceId)) === p?.id &&
              w.name.toLowerCase().includes(search),
          )
          return rows.length ? [{ p, rows }] : []
        })
        const trigger = (
          <button
            type="button"
            className={panelEntry}
            disabled={!target}
            title={projects.length === 1 && target ? createTitle(target) : newLabel}
            onClick={projects.length === 1 && target ? () => void create(target) : undefined}
          >
            <Plus className={panelIcon} />
            {newLabel}
          </button>
        )
        return (
          <>
            <div ref={setMenuHost}>
              {projects.length > 1 && target ? (
                <DropdownMenu modal={false}>
                  <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
                  <DropdownMenuContent
                    align="start"
                    container={menuHost?.closest<HTMLElement>('[role="region"], [role="dialog"]')}
                  >
                    {[target, ...projects.filter((p) => p.id !== target.id)].map((p) => (
                      <DropdownMenuItem key={p.id} onSelect={() => void create(p)}>
                        {p.name}
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuContent>
                </DropdownMenu>
              ) : (
                trigger
              )}
            </div>
            {isSuccess &&
              !groups.length &&
              (search ? (
                <NoPanelMatches />
              ) : (
                <p className="px-2 text-xs text-muted-foreground">
                  {intl.formatMessage({ id: "workflow.none", defaultMessage: "No workflows yet." })}
                </p>
              ))}
            {groups.map(({ p, rows }) => {
              return (
                <section key={p?.id ?? "none"} className="space-y-0.5">
                  <div className="group flex items-center justify-between px-2 pt-3">
                    <h3 className="heading-section truncate !normal-case !tracking-normal">
                      {p?.name ??
                        intl.formatMessage({ id: "canvas.library.noWorkspace", defaultMessage: "No workspace" })}
                    </h3>
                    {p && (
                      <button
                        type="button"
                        className="rounded-md p-1 text-muted-foreground hover:text-foreground opacity-0 hover:bg-row-hover focus-visible:opacity-100 group-hover:opacity-100"
                        title={createTitle(p)}
                        onClick={() => void create(p)}
                      >
                        <Plus className="size-3.5" />
                      </button>
                    )}
                  </div>
                  {rows.map((w) => (
                    <div key={w.id} className="group relative">
                      <button
                        type="button"
                        className={panelRow + " group-hover:pr-7 group-focus-within:pr-7"}
                        aria-current={w.id === selected ? "page" : undefined}
                        onClick={() => {
                          useNavigationStore.getState().selectWorkflow(w.id)
                          onNavigate()
                        }}
                      >
                        <span className="flex-1 truncate">{w.name}</span>
                        {w.lastRun?.status === "running" ? (
                          <Loader2 className="size-3 shrink-0 animate-spin group-hover:invisible group-focus-within:invisible" />
                        ) : (
                          w.lastRun?.status === "error" && (
                            <AlertCircle className="size-3 shrink-0 text-status-error group-hover:invisible group-focus-within:invisible" />
                          )
                        )}
                      </button>
                      <button
                        type="button"
                        className="absolute right-1 top-1/2 -translate-y-1/2 rounded-md p-1 text-muted-foreground hover:text-foreground opacity-0 hover:bg-row-hover focus-visible:opacity-100 group-hover:opacity-100"
                        aria-label={intl.formatMessage(
                          { id: "workflow.deleteNamed", defaultMessage: "Delete {name}" },
                          { name: w.name },
                        )}
                        onClick={() => void remove(w.id, w.name)}
                      >
                        <Trash2 className="size-3.5" />
                      </button>
                    </div>
                  ))}
                </section>
              )
            })}
          </>
        )
      }}
    </PanelList>
  )
}
