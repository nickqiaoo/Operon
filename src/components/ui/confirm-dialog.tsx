import type { ReactNode } from 'react'
import { Loader2 } from 'lucide-react'
import { FormattedMessage } from 'react-intl'

import { answerConfirm, useConfirmStore } from '@/lib/confirm-dialog'
import { Button } from './button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from './dialog'

interface ConfirmDialogProps {
  open: boolean
  title: ReactNode
  description?: ReactNode
  /** Extra content between the text and the buttons, such as what will be deleted. */
  children?: ReactNode
  confirmLabel: ReactNode
  cancelLabel?: ReactNode
  destructive?: boolean
  /** The action is running: the dialog stays up and cannot be dismissed. */
  busy?: boolean
  confirmTestId?: string
  onCancel: () => void
  onConfirm: () => void
}

/**
 * The one confirmation dialog. For a plain question call `confirmDialog()`
 * (lib/confirm-dialog.ts); render this when it needs content of its own or has
 * to stay up while the action runs.
 */
export function ConfirmDialog({
  open,
  title,
  description,
  children,
  confirmLabel,
  cancelLabel,
  destructive,
  busy,
  confirmTestId,
  onCancel,
  onConfirm,
}: ConfirmDialogProps) {
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !busy) onCancel()
      }}
    >
      <DialogContent
        className="sm:max-w-md"
        showCloseButton={false}
        // Over another dialog, two full scrims would black the page out.
        overlayClassName="[[data-slot=dialog-overlay]~&]:bg-scrim/40 [[data-slot=dialog-overlay]~&]:backdrop-blur-none"
        // Without a description Radix warns unless told there is none.
        {...(description ? {} : { 'aria-describedby': undefined })}
      >
        <DialogHeader>
          <DialogTitle className="[overflow-wrap:anywhere]">{title}</DialogTitle>
          {description && (
            <DialogDescription className="whitespace-pre-line [overflow-wrap:anywhere]">
              {description}
            </DialogDescription>
          )}
        </DialogHeader>
        {children}
        <DialogFooter>
          <Button size="sm" variant="ghost" className="h-8" disabled={busy} onClick={onCancel}>
            {cancelLabel ?? <FormattedMessage id="common.cancel" defaultMessage="Cancel" />}
          </Button>
          <Button
            size="sm"
            variant={destructive ? 'destructive' : 'secondary'}
            className="h-8 gap-1.5"
            disabled={busy}
            onClick={onConfirm}
            data-testid={confirmTestId}
          >
            {busy && <Loader2 className="size-3.5 animate-spin" />}
            {confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** Shows what `confirmDialog()` asks. Mounted once, in Root. */
export function ConfirmDialogHost() {
  const open = useConfirmStore((s) => s.open)
  const options = useConfirmStore((s) => s.options)
  if (!options) return null
  return (
    <ConfirmDialog
      open={open}
      title={options.title}
      description={options.description}
      confirmLabel={options.confirmLabel}
      cancelLabel={options.cancelLabel}
      destructive={options.destructive}
      confirmTestId="confirm-dialog-ok"
      onCancel={() => answerConfirm(false)}
      onConfirm={() => answerConfirm(true)}
    />
  )
}
