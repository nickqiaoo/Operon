import type { ReactNode } from 'react'
import { create } from 'zustand'

export interface ConfirmOptions {
  /** What is about to happen to which object: "Delete bot “Atlas”?" */
  title: string
  /** What the user loses, or keeps. Line breaks are kept. */
  description?: ReactNode
  /** The verb, the same one the button that asked uses: "Delete bot". */
  confirmLabel: string
  /** Default: "Cancel". */
  cancelLabel?: string
  /** The action cannot be taken back: the confirm button is red. */
  destructive?: boolean
}

interface ConfirmState {
  open: boolean
  /** Kept after it closes, so the text does not vanish during the exit animation. */
  options: ConfirmOptions | null
  answer: ((ok: boolean) => void) | null
}

export const useConfirmStore = create<ConfirmState>(() => ({ open: false, options: null, answer: null }))

/**
 * Asks before something that cannot be undone, in the app's own dialog
 * (`ConfirmDialogHost`, mounted once in Root). Resolves to false when the user
 * backs out by any route. Use this instead of `window.confirm`.
 */
export function confirmDialog(options: ConfirmOptions): Promise<boolean> {
  useConfirmStore.getState().answer?.(false)
  return new Promise((resolve) => {
    useConfirmStore.setState({ open: true, options, answer: resolve })
  })
}

export function answerConfirm(ok: boolean): void {
  const { answer } = useConfirmStore.getState()
  useConfirmStore.setState({ open: false, answer: null })
  answer?.(ok)
}
