import type { ReactNode } from 'react'
import { MobileSheet } from '@/components/mobile/MobileSheet'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { useIsMobileShell } from '@/hooks/useIsMobile'

/**
 * A dialog on desktop and a bottom sheet in the phone shell, with the same children: the body
 * uses `DialogHeader` / `DialogTitle` / `DialogFooter` either way (the sheet is a Radix dialog
 * too). `className` styles the desktop `DialogContent`; `flush` drops the sheet body's padding
 * for content that lays out its own. `closeButton` and `onOpenAutoFocus` are desktop only: a
 * sheet is pulled down to close, and focusing a field would raise the keyboard over it.
 */
export function ResponsiveDialog({
  open,
  onClose,
  className,
  flush,
  closeButton = false,
  onOpenAutoFocus,
  testId,
  children,
}: {
  open: boolean
  onClose: () => void
  className: string
  flush?: boolean
  closeButton?: boolean
  onOpenAutoFocus?: (event: Event) => void
  testId?: string
  children: ReactNode
}) {
  const mobile = useIsMobileShell()
  if (mobile) {
    return (
      <MobileSheet
        open={open}
        onClose={onClose}
        showClose={false}
        titleInBody
        testId={testId}
        // Stops short of the native top bar, which is a real view above the web page.
        sheetClassName="flex max-h-[min(90dvh,calc(100dvh-env(safe-area-inset-top,0px)-3.25rem))] flex-col"
        bodyClassName={
          flush ? 'flex min-h-0 max-h-none flex-col p-0' : 'flex min-h-0 max-h-none flex-col gap-3 p-6 pt-3'
        }
      >
        {children}
      </MobileSheet>
    )
  }
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose()
      }}
    >
      <DialogContent
        className={className}
        showCloseButton={closeButton}
        onOpenAutoFocus={onOpenAutoFocus}
        data-testid={testId}
      >
        {children}
      </DialogContent>
    </Dialog>
  )
}
