import { useChatApi, useChatNodeId } from '@/lib/chat-api-context'
import { Trash2, RefreshCcw } from "lucide-react"
import { FormattedMessage, useIntl } from "react-intl"
import { Button } from "@/components/ui/button"
import { projectsOn, useProjectStore } from "@/stores/project-store"
import { useState } from "react"
import { toast } from "sonner"
import { confirmDialog } from "@/lib/confirm-dialog"

interface RepoDetailProps {
    projectId: number
    onBack: () => void
}

export function RepoDetail({ projectId, onBack }: RepoDetailProps) {
    const api = useChatApi()
    const intl = useIntl()
    const nodeId = useChatNodeId()
    const projects = useProjectStore((s) => projectsOn(s, nodeId))
    const removeProject = useProjectStore((s) => s.removeProject)
    const removeWorkspace = useProjectStore((s) => s.removeWorkspace)
    const project = projects.find(p => p.id === projectId)
    const [deletingWorkspaceId, setDeletingWorkspaceId] = useState<number | null>(null)

    if (!project) return <div><FormattedMessage id="settings.repo.notFound" defaultMessage="Repository not found" /></div>

    const handleDeleteProject = async () => {
        if (!(await confirmDialog({
            title: intl.formatMessage({ id: "settings.repo.removeTitle", defaultMessage: "Remove “{name}” from Operon?" }, { name: project.name }),
            description: intl.formatMessage({ id: "settings.repo.removeHint", defaultMessage: "The files on disk stay where they are." }),
            confirmLabel: intl.formatMessage({ id: "settings.repo.removeRepo", defaultMessage: "Remove repository" }),
            destructive: true,
        }))) return
        if (nodeId) {
            await api.projectDelete(project.id)
            await useProjectStore.getState().loadRemoteProjects(nodeId)
        } else await removeProject(project.id)
        onBack()
    }

    const handleDeleteWorkspace = async (workspaceId: number, worktreePath: string) => {
        if (!(await confirmDialog({
            title: intl.formatMessage({ id: "settings.repo.deleteWorkspaceAsk", defaultMessage: "Delete this workspace?" }),
            description: intl.formatMessage({ id: "settings.repo.deleteWorkspaceHint", defaultMessage: "This removes the worktree from disk, with every modified and untracked file in it:\n{path}" }, { path: worktreePath }),
            confirmLabel: intl.formatMessage({ id: "settings.repo.deleteWorkspaceTitle", defaultMessage: "Delete workspace" }),
            destructive: true,
        }))) return

        setDeletingWorkspaceId(workspaceId)
        try {
            await api.gitWorktreeRemove(project.rootPath, worktreePath, { force: true })
            if (nodeId) {
                await api.workspaceDelete(workspaceId)
                await useProjectStore.getState().loadRemoteProjects(nodeId)
            } else await removeWorkspace(project.id, workspaceId)
        } catch (error) {
            console.error("Failed to remove worktree:", error)
            const message = error instanceof Error ? error.message : intl.formatMessage({ id: "common.unknownError", defaultMessage: "Unknown error" })
            toast.error(intl.formatMessage({ id: "settings.repo.deleteWorkspaceError", defaultMessage: "Could not delete the workspace" }), { description: message })
        } finally {
            setDeletingWorkspaceId(null)
        }
    }

    const getParentPath = (filePath: string) => {
        const normalized = filePath.replace(/[\\/]+$/, "")
        const separator = normalized.includes("\\") ? "\\" : "/"
        const index = normalized.lastIndexOf(separator)
        return index > 0 ? normalized.slice(0, index) : normalized
    }

    return (
        <div className="space-y-10 pb-20">
            {/* Info Section */}
            <div className="space-y-6">
                <div>
                    <div className="text-sm font-medium mb-1.5"><FormattedMessage id="settings.repo.rootPath" defaultMessage="Root path" /></div>
                    <div className="break-all text-xs font-mono text-muted-foreground">
                        {project.rootPath}
                    </div>
                </div>

                <div>
                    <div className="text-sm font-medium mb-1.5"><FormattedMessage id="settings.repo.workspacesPath" defaultMessage="Workspaces path" /></div>
                    <div className="break-all text-xs font-mono text-muted-foreground">
                        {getParentPath(project.rootPath)}
                    </div>
                </div>
            </div>

            <div className="h-px bg-border/50" />

            {/* Configuration Section */}
            <div className="space-y-6">
                <div>
                    <div className="text-sm font-medium mb-1.5"><FormattedMessage id="settings.repo.branchFrom" defaultMessage="Branch new workspaces from" /></div>
                    <div className="text-xs text-muted-foreground mb-3"><FormattedMessage id="settings.repo.branchFromDesc" defaultMessage="Each workspace is an isolated copy of your codebase." /></div>
                    <div className="font-mono text-xs text-muted-foreground">
                        <span>origin/dev</span>
                    </div>
                </div>

                <div>
                    <div className="text-sm font-medium mb-1.5"><FormattedMessage id="settings.repo.remoteOrigin" defaultMessage="Remote origin" /></div>
                    <div className="text-xs text-muted-foreground mb-3"><FormattedMessage id="settings.repo.remoteOriginDesc" defaultMessage="Where should we push, pull, and create PRs?" /></div>
                    <div className="font-mono text-xs text-muted-foreground">
                        <span>origin</span>
                    </div>
                </div>
            </div>

            <div className="h-px bg-border/50" />

            {/* Workspaces Management */}
            <div>
                <h2 className="mb-2 text-sm font-semibold"><FormattedMessage id="settings.repo.workspaces" defaultMessage="Workspaces" /></h2>
                <div className="text-sm text-muted-foreground mb-6"><FormattedMessage id="settings.repo.workspacesDesc" defaultMessage="Manage your active workspaces." /></div>

                <div className="space-y-2">
                    {project.workspaces.length === 0 ? (
                        <div className="text-sm text-muted-foreground italic"><FormattedMessage id="settings.repo.noWorkspaces" defaultMessage="No active workspaces." /></div>
                    ) : (
                        project.workspaces.map(workspace => (
                            <div key={workspace.id} className="flex items-center justify-between border-b border-border/40 py-3 last:border-b-0">
                                <div>
                                    <div className="text-sm font-medium">{workspace.name}</div>
                                    <div className="text-xs text-muted-foreground font-mono mt-0.5">{workspace.branchName}</div>
                                </div>
                                <Button
                                    variant="ghost"
                                    size="icon"
                                    className="h-8 w-8 text-muted-foreground hover:text-destructive hover:bg-destructive/10"
                                    onClick={() => handleDeleteWorkspace(workspace.id, workspace.worktreePath)}
                                    disabled={deletingWorkspaceId === workspace.id}
                                    title={intl.formatMessage({ id: "settings.repo.deleteWorkspaceTitle", defaultMessage: "Delete workspace" })}
                                >
                                    {deletingWorkspaceId === workspace.id ? (
                                        <RefreshCcw className="h-4 w-4 animate-spin" />
                                    ) : (
                                        <Trash2 className="h-4 w-4" />
                                    )}
                                </Button>
                            </div>
                        ))
                    )}
                </div>
            </div>

            <div className="h-px bg-border/50" />

            {/* Remove Repository */}
            <div>
                <Button
                    size="sm"
                    variant="ghost"
                    className="text-status-error hover:bg-status-error/10 hover:text-status-error"
                    onClick={() => void handleDeleteProject()}
                >
                    <Trash2 className="size-3.5" />
                    <FormattedMessage id="settings.repo.removeRepo" defaultMessage="Remove repository" />
                </Button>
            </div>
        </div>
    )
}
