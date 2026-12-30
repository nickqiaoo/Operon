import { useMemo } from 'react'
import { findWorkspaceIn, projectsOn, useProjectStore, type Project, type Workspace } from '@/stores/project-store'

/** The workspace on screen and its repository, on whichever machine it lives. Null until one is chosen. */
export function useActiveWorkspace(): { project: Project; workspace: Workspace } | null {
  const projects = useProjectStore((s) => projectsOn(s, s.activeNodeId))
  const workspaceId = useProjectStore((s) => s.activeWorkspaceId)
  return useMemo(() => findWorkspaceIn(projects, workspaceId), [projects, workspaceId])
}
