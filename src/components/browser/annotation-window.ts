/**
 * The ONE persistent editor window (kept hidden between uses). Reusing a single
 * window — rather than window.open per annotation — is what kills the flash:
 * nothing is created (and thus shown at the wrong spot) per click. Main drives
 * position + reveal / hide over IPC.
 */
let current: { win: Window; root: HTMLElement } | null = null
const listeners = new Set<() => void>()

function setCurrent(next: typeof current) {
  current = next
  for (const notify of listeners) notify()
}

/** The element the editor is portaled into, once there is a window. */
export const getAnnotationRoot = (): HTMLElement | null => current?.root ?? null

export function subscribeAnnotationRoot(notify: () => void): () => void {
  listeners.add(notify)
  return () => listeners.delete(notify)
}

/** The window, created on first use. Null when the browser refuses to open one. */
export function ensureAnnotationWindow(width: number, height: number): Window | null {
  if (current != null && !current.win.closed) return current.win
  // A renderer reload can leave the named child alive. An explicit about:blank
  // navigation would discard the portal just after we mounted it in that child.
  const win = window.open('', 'operon-annotation-editor', `popup=yes,width=${width},height=${height}`)
  if (win == null) return null
  const doc = win.document
  doc.head.replaceChildren()
  doc.body.replaceChildren()
  doc.title = 'Annotation'
  // Carry the app's styles into the child document so the portaled shadcn
  // components render with the right theme.
  for (const node of document.querySelectorAll('style, link[rel="stylesheet"]')) {
    doc.head.appendChild(node.cloneNode(true))
  }
  doc.documentElement.className = document.documentElement.className
  Object.assign(doc.documentElement.style, { background: 'transparent' })
  Object.assign(doc.body.style, { margin: '0', overflow: 'hidden', background: 'transparent' })
  const root = doc.createElement('div')
  doc.body.appendChild(root)
  win.addEventListener('beforeunload', () => setCurrent(null))
  setCurrent({ win, root })
  return win
}
