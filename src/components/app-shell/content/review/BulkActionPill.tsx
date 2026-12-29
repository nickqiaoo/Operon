import { FormattedMessage } from "react-intl"
import { Minus, Plus, Undo2 } from "lucide-react"
import { ConfirmDialog } from "@/components/ui/confirm-dialog"
import type { DiffScope } from "./types"

export function BulkActionPill({
  scope,
  onStageAll,
  onUnstageAll,
  onRevertAll,
}: {
  scope: DiffScope
  onStageAll: () => void
  onUnstageAll: () => void
  onRevertAll: () => void
}) {
  const isStaged = scope === "staged"
  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-[max(0.75rem,var(--ios-shell-safe-bottom,0px))] z-10 flex justify-center">
      <div className="pointer-events-auto flex items-center gap-1 rounded-full border border-border/50 bg-background/90 p-1 shadow-float backdrop-blur">
        {isStaged ? (
          <PillButton onClick={onUnstageAll} icon={<Minus className="h-3.5 w-3.5" />}>
            <FormattedMessage id="review.unstageAll" defaultMessage="Unstage all" />
          </PillButton>
        ) : (
          <>
            <PillButton onClick={onRevertAll} icon={<Undo2 className="h-3.5 w-3.5" />}>
              <FormattedMessage id="review.revertAll.confirm" defaultMessage="Revert all" />
            </PillButton>
            <PillButton onClick={onStageAll} icon={<Plus className="h-3.5 w-3.5" />}>
              <FormattedMessage id="review.stageAll" defaultMessage="Stage all" />
            </PillButton>
          </>
        )}
      </div>
    </div>
  )
}

export function PillButton({
  onClick,
  icon,
  children,
}: {
  onClick: () => void
  icon: React.ReactNode
  children: React.ReactNode
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-row-hover hover:text-foreground"
    >
      {icon}
      {children}
    </button>
  )
}

export function RevertAllConfirmDialog({
  open,
  onOpenChange,
  onConfirm,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onConfirm: () => void
}) {
  return (
    <ConfirmDialog
      open={open}
      destructive
      title={<FormattedMessage id="review.revertAll.title" defaultMessage="Revert all changes?" />}
      description={
        <FormattedMessage
          id="review.revertAll.desc"
          defaultMessage="This discards every unstaged change in the working tree and moves untracked files to the trash. This can't be undone."
        />
      }
      confirmLabel={<FormattedMessage id="review.revertAll.confirm" defaultMessage="Revert all" />}
      onCancel={() => onOpenChange(false)}
      onConfirm={onConfirm}
    />
  )
}

