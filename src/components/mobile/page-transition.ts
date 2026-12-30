import { flushSync } from 'react-dom'
import { NativeShell } from '@/lib/native'

/** A button press changes the whole page. Edge swipes already animate in UIKit. */
export async function transitionPage(direction: 'push' | 'pop', change: () => void, native = false) {
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return change()
  if (native) {
    const page = await NativeShell.capturePage().catch(() => null)
    if (!page?.captured) return change()
    flushSync(change)
    // Let the new header, tab bar and the WebKit surface finish the same paint.
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        void NativeShell.revealPage({ direction }).catch(() => {})
      }),
    )
    return
  }
  if (!document.startViewTransition) return change()
  const root = document.documentElement
  root.dataset.pageTransition = direction
  try {
    await document.startViewTransition(() => flushSync(change)).finished
  } finally {
    if (root.dataset.pageTransition === direction) delete root.dataset.pageTransition
  }
}
