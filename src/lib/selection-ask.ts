import type { PluginListenerHandle } from '@capacitor/core'
import { hasNativeComposer, NativeComposer } from './native-composer'

/**
 * "Ask" in the iOS text-selection menu (Copy, Look Up, …): select part of a
 * reply, tap Ask, and the passage lands in the composer as a quote chip.
 *
 * The menu item lives on the WKWebView (`ShellWebView.buildMenu`), which cannot
 * tell a reply from any other text on the page. So the page tells it, on every
 * selection change, whether the current selection is one an open chat would
 * take — inside an assistant message of a transcript that registered here.
 *
 * The desktop's floating `SelectionToolbar` does the same job with a mouse; on
 * a phone it never appears (it settles on `mouseup`, which a long-press
 * selection does not fire) and would collide with the system menu anyway.
 */

export interface SelectionAskTarget {
  /** Only selections inside this element count. */
  container: () => HTMLElement | null
  /** …and inside a descendant matching this (an assistant message). */
  targetSelector: string
  onAsk: (text: string) => void
}

interface Hit {
  target: SelectionAskTarget
  text: string
}

const targets = new Set<SelectionAskTarget>()
let enabled = false
/**
 * The last askable selection. Tapping Ask may move focus out of the WebView
 * before the event reaches the page, and WebKit can drop the selection with
 * it, so the live selection is not reliable by the time the event lands.
 */
let lastHit: Hit | null = null
/** When the selection behind `lastHit` collapsed; past `STALE_MS` it no longer answers an Ask. */
let collapsedAt: number | null = null
const STALE_MS = 1000
let frame = 0
let handle: Promise<PluginListenerHandle> | null = null

function findHit(): Hit | null {
  const selection = window.getSelection()
  if (selection == null || selection.isCollapsed || selection.rangeCount === 0) return null
  const text = selection.toString().trim()
  if (text === '') return null
  const node = selection.getRangeAt(0).commonAncestorContainer
  const anchor = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement
  if (anchor == null) return null
  for (const target of targets) {
    const container = target.container()
    if (container == null || !container.contains(anchor)) continue
    // A selection spanning two messages has its common ancestor above both, so
    // it matches neither: one reply at a time, as on the desktop.
    const matched = anchor.closest(target.targetSelector)
    if (matched != null && container.contains(matched)) return { target, text }
  }
  return null
}

function sync() {
  frame = 0
  const hit = findHit()
  if (hit != null) {
    lastHit = hit
    collapsedAt = null
  } else if (window.getSelection()?.isCollapsed === false) {
    // A selection somewhere Ask does not apply (a user message, a file).
    lastHit = null
  } else if (lastHit != null && collapsedAt == null) {
    collapsedAt = Date.now()
  }
  const next = hit != null
  if (next === enabled) return
  enabled = next
  void NativeComposer.setSelectionAsk({ enabled }).catch(() => {})
}

function onSelectionChange() {
  if (frame === 0) frame = requestAnimationFrame(sync)
}

function onAsk() {
  const cached = collapsedAt == null || Date.now() - collapsedAt < STALE_MS ? lastHit : null
  const hit = findHit() ?? cached
  lastHit = null
  collapsedAt = null
  if (hit == null || !targets.has(hit.target)) return
  window.getSelection()?.removeAllRanges()
  hit.target.onAsk(hit.text)
  // Straight into writing the question, as if the composer had been tapped.
  void NativeComposer.focus().catch(() => {})
}

function install() {
  document.addEventListener('selectionchange', onSelectionChange)
  handle = NativeComposer.addListener('askSelection', onAsk)
}

function uninstall() {
  document.removeEventListener('selectionchange', onSelectionChange)
  if (frame !== 0) cancelAnimationFrame(frame)
  frame = 0
  lastHit = null
  collapsedAt = null
  void handle?.then((listener) => listener.remove())
  handle = null
  if (enabled) {
    enabled = false
    void NativeComposer.setSelectionAsk({ enabled: false }).catch(() => {})
  }
}

/** Offer "Ask" for selections in `target`. Returns the unregister function. No-op off the iOS app. */
export function registerSelectionAsk(target: SelectionAskTarget): () => void {
  if (!hasNativeComposer()) return () => {}
  targets.add(target)
  if (targets.size === 1) install()
  return () => {
    if (!targets.delete(target)) return
    if (targets.size === 0) uninstall()
    else onSelectionChange()
  }
}
