import { useMemo } from "react"
import { projectsOn, useProjectStore, type Project, type Workspace } from "@/stores/project-store"

/** The workspace on screen and its repository, on whichever machine it lives. Null until one is chosen. */
export function useActiveWorkspace(): { project: Project; workspace: Workspace } | null {
  const projects = useProjectStore((s) => projectsOn(s, s.activeNodeId))
  const workspaceId = useProjectStore((s) => s.activeWorkspaceId)
  return useMemo(() => {
    if (!workspaceId) return null
    for (const project of projects) {
      const workspace = project.workspaces.find((w) => w.id === workspaceId)
      if (workspace) return { project, workspace }
    }
    return null
  }, [projects, workspaceId])
}
