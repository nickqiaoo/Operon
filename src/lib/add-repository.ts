import { api } from "@/lib/api"
import { useProjectStore, type Project, type Workspace } from "@/stores/project-store"

type GitWorktreeEntry = Awaited<ReturnType<typeof api.gitWorktreeList>>[number]

/** Picking a folder needs the desktop app: the web app has no access to this machine's disk. */
export const CAN_ADD_REPOSITORY = __APP_TARGET__ !== "web"

const getBasename = (filePath: string) => {
  const normalized = filePath.replace(/[\\/]+$/, "")
  const parts = normalized.split(/[/\\]/)
  return parts[parts.length - 1] || normalized
}

const normalizeBranchName = (branch: string | null, detached: boolean) => {
  if (branch) return branch.replace(/^refs\/heads\//, "")
  return detached ? "detached" : "unknown"
}

const buildWorkspaceInputs = (entries: GitWorktreeEntry[], fallbackRoot: string): Array<Omit<Workspace, "id">> => {
  if (entries.length === 0) {
    return [{ name: getBasename(fallbackRoot), branchName: "main", worktreePath: fallbackRoot }]
  }
  return entries.map((entry) => {
    const branchName = normalizeBranchName(entry.branch, entry.detached)
    const name = branchName === "detached" ? getBasename(entry.path) : branchName
    return { name, branchName, worktreePath: entry.path }
  })
}

/**
 * Ask for a folder and add it with its worktrees; the new repository becomes the
 * current one. Null when the user picked nothing.
 */
export async function addRepositoryFromDisk(): Promise<Project | null> {
  if (!CAN_ADD_REPOSITORY) return null
  const folderPath = await api.selectFolder()
  if (!folderPath) return null
  let entries: GitWorktreeEntry[] = []
  try {
    entries = await api.gitWorktreeList(folderPath)
  } catch (error) {
    console.error("Failed to load worktrees:", error)
  }
  return useProjectStore.getState().addProject({
    name: getBasename(folderPath) || "New Project",
    rootPath: folderPath,
    workspaces: buildWorkspaceInputs(entries, folderPath),
  })
}
