import { useState } from "react"
import { GitBranch, Loader2 } from "lucide-react"
import { FormattedMessage, useIntl } from "react-intl"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { deleteWorktreeWorkspace } from "@/lib/workspace-actions"
import type { Project, Workspace } from "@/stores/project-store"

interface DeleteWorktreeDialogProps {
  target: { project: Project; workspace: Workspace } | null
  onClose: () => void
  onDeleted?: (workspaceId: number) => void
}

export function DeleteWorktreeDialog({ target, onClose, onDeleted }: DeleteWorktreeDialogProps) {
  const intl = useIntl()
  const [deleting, setDeleting] = useState(false)

  const handleConfirm = async () => {
    if (!target || deleting) return
    setDeleting(true)
    try {
      await deleteWorktreeWorkspace(target.project, target.workspace)
      toast.success(
        intl.formatMessage(
          { id: "workspace.deleteWorktree.success", defaultMessage: "Deleted worktree {name}" },
          { name: target.workspace.name },
        ),
      )
      onDeleted?.(target.workspace.id)
      onClose()
    } catch (error) {
      const message = error instanceof Error
        ? error.message
        : intl.formatMessage({ id: "common.unknownError", defaultMessage: "Unknown error" })
      toast.error(
        intl.formatMessage(
          { id: "workspace.deleteWorktree.failed", defaultMessage: "Failed to delete worktree: {message}" },
          { message },
        ),
      )
    } finally {
      setDeleting(false)
    }
  }

  return (
    <Dialog open={target != null} onOpenChange={(open) => { if (!open && !deleting) onClose() }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            <FormattedMessage id="workspace.deleteWorktree.title" defaultMessage="Delete worktree" />
          </DialogTitle>
          <DialogDescription>
            <FormattedMessage
              id="workspace.deleteWorktree.description"
              defaultMessage="This removes the worktree directory from disk and discards any uncommitted changes. Past conversations will remain available as read-only history."
            />
          </DialogDescription>
        </DialogHeader>

        {target && (
          <div className="rounded-lg border border-border/50 bg-muted/30 px-3 py-2.5 text-xs">
            <div className="font-medium text-foreground">{target.workspace.name}</div>
            <div className="mt-1 flex items-center gap-1.5 font-mono text-muted-foreground">
              <GitBranch className="size-3 shrink-0" />
              <span className="truncate">{target.workspace.branchName}</span>
            </div>
            <div className="mt-1 truncate font-mono text-[11px] text-muted-foreground/75" title={target.workspace.worktreePath}>
              {target.workspace.worktreePath}
            </div>
          </div>
        )}

        <DialogFooter>
          <Button variant="ghost" size="sm" className="h-8" onClick={onClose} disabled={deleting}>
            <FormattedMessage id="common.cancel" defaultMessage="Cancel" />
          </Button>
          <Button
            variant="destructive"
            size="sm"
            className="h-8 gap-1.5"
            onClick={() => void handleConfirm()}
            disabled={deleting}
            data-testid="confirm-delete-worktree"
          >
            {deleting && <Loader2 className="size-3.5 animate-spin" />}
            <FormattedMessage id="workspace.deleteWorktree.confirm" defaultMessage="Delete worktree" />
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
