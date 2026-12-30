import { GitBranch } from 'lucide-react'
import { FormattedMessage, useIntl } from 'react-intl'
import { toast } from 'sonner'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { deleteWorktreeWorkspace } from '@/lib/workspace-actions'
import type { Project, Workspace } from '@/stores/project-store'
import { useMutation } from '@tanstack/react-query'

interface DeleteWorktreeDialogProps {
  target: { project: Project; workspace: Workspace } | null
  onClose: () => void
  onDeleted?: (workspaceId: number) => void
}

export function DeleteWorktreeDialog({ target, onClose, onDeleted }: DeleteWorktreeDialogProps) {
  const intl = useIntl()

  const { mutate: deleteWorktree, isPending: deleting } = useMutation({
    mutationFn: ({ project, workspace }: { project: Project; workspace: Workspace }) =>
      deleteWorktreeWorkspace(project, workspace),
    onSuccess: (_result, { workspace }) => {
      toast.success(
        intl.formatMessage(
          { id: 'workspace.deleteWorktree.success', defaultMessage: 'Deleted worktree {name}' },
          { name: workspace.name },
        ),
      )
      onDeleted?.(workspace.id)
      onClose()
    },
    onError: (error) => {
      const message =
        error.message || intl.formatMessage({ id: 'common.unknownError', defaultMessage: 'Unknown error' })
      toast.error(
        intl.formatMessage(
          { id: 'workspace.deleteWorktree.failed', defaultMessage: 'Failed to delete worktree: {message}' },
          { message },
        ),
      )
    },
  })
  const handleConfirm = () => {
    if (target && !deleting) deleteWorktree(target)
  }

  return (
    <ConfirmDialog
      open={target != null}
      destructive
      busy={deleting}
      title={<FormattedMessage id="workspace.deleteWorktree.ask" defaultMessage="Delete this worktree?" />}
      description={
        <FormattedMessage
          id="workspace.deleteWorktree.description"
          defaultMessage="This removes the worktree directory from disk and discards any uncommitted changes. Past conversations will remain available as read-only history."
        />
      }
      confirmLabel={<FormattedMessage id="workspace.deleteWorktree.confirm" defaultMessage="Delete worktree" />}
      confirmTestId="confirm-delete-worktree"
      onCancel={onClose}
      onConfirm={handleConfirm}
    >
      {target && (
        <div className="min-w-0 rounded-lg border border-border/50 bg-muted/30 px-3 py-2.5 text-xs">
          <div className="font-medium text-foreground">{target.workspace.name}</div>
          <div className="mt-1 flex items-center gap-1.5 font-mono text-muted-foreground">
            <GitBranch className="size-3 shrink-0" />
            <span className="truncate">{target.workspace.branchName}</span>
          </div>
          <div
            className="mt-1 truncate font-mono text-[11px] text-muted-foreground"
            title={target.workspace.worktreePath}
          >
            {target.workspace.worktreePath}
          </div>
        </div>
      )}
    </ConfirmDialog>
  )
}
