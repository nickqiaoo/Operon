import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactElement } from 'react'
import { useComposerIcons } from './useComposerIcons'
import { flushSync } from 'react-dom'
import { useNativeShellOverlayCount } from '@/hooks/useNativeShellOverlay'
import { usePageVisible } from '@/lib/page-visibility'
import {
  NativeComposer,
  type NativeComposerState,
  type ComposerMenuItem,
  type ComposerSuggestion,
  type ComposerToken,
} from '@/lib/native-composer'
import {
  usePromptInputAttachments,
  usePromptInputSubmitting,
  usePromptInputSubmit,
} from '@/components/ai-elements/prompt-input'

import { composerThumbnail } from '@/lib/attachment-thumbnails'
import { ImageViewer } from '@/components/ai-elements/image-viewer'
import { Dialog } from '@/components/ui/dialog'
import { useLatest } from '@/hooks/useLatest'

interface NativeChatComposerProps {
  value: string
  onChange: (text: string, cursor: number) => void
  onSubmit: (text: string) => void
  placeholder?: string
  disabled?: boolean
  submitting?: boolean
  running?: boolean
  canSteer?: boolean
  hasContext?: boolean
  onStop?: () => void
  onSteer?: (text: string) => void
  menu?: ComposerMenuItem[]
  menuTitle?: string
  modelTitle?: string
  contextWindow?: NativeComposerState['contextWindow']
  skills?: ComposerToken[]
  mentions?: ComposerToken[]
  icons?: Record<string, ReactElement>
  quotes?: ComposerToken[]
  attachments?: ComposerToken[]
  suggestions?: ComposerSuggestion[]
  onAction?: (action: string) => void
  onFiles?: (files: File[]) => void
  active?: boolean
  /** A thread page already holds one shell-overlay slot itself. */
  overlayLevel?: number
  /** The screen may refuse this send and keep the draft: leave clearing the field to it. */
  keepTextOnSend?: boolean
}

/** UIKit's one-line capsule at the default text size (NativeComposerView.compactHeight). */
const DEFAULT_RESTING_HEIGHT = 46
/** The smallest height UIKit has reported: the capsule, at whatever text size this device uses. */
let restingHeight: number | undefined

/**
 * UIKit has one editor, and whichever composer last sent `update` owns it: a
 * `layout` from anyone else is dropped. Two composers active at once (a screen
 * mounting while another is still up, a thread over its channel) would steal it
 * from each other on every keystroke, and the loser's anchor never lands, so the
 * composer it is drawn for is simply missing. Active composers line up here and
 * only the newest talks to UIKit; when it goes, the one before it takes over.
 */
const claims: string[] = []
const claimListeners = new Set<() => void>()
function setClaim(id: string, on: boolean) {
  const index = claims.indexOf(id)
  if (index >= 0) claims.splice(index, 1)
  if (on) claims.push(id)
  for (const listener of claimListeners) listener()
}
function subscribeClaims(listener: () => void) {
  claimListeners.add(listener)
  return () => {
    claimListeners.delete(listener)
  }
}
function useOwnsEditor(id: string, active: boolean): boolean {
  useLayoutEffect(() => {
    if (!active) return
    setClaim(id, true)
    return () => setClaim(id, false)
  }, [id, active])
  return useSyncExternalStore(
    subscribeClaims,
    () => claims[claims.length - 1] === id,
    () => false,
  )
}

/** Re-claims after UIKit dropped a layout; more than this in a row means something else keeps taking it. */
const MAX_LAYOUT_RETRIES = 3

/** The DOM keeps a spacer; UIKit owns editing, glass, hit testing and keyboard animation. */
export function NativeChatComposer(props: NativeChatComposerProps) {
  const id = useId()
  const anchor = useRef<HTMLDivElement>(null)
  /** Of the native text this screen last took in; UIKit ignores an update made from an older one. */
  const [revision, setRevision] = useState(0)
  const latestRef = useLatest(props)
  // UIKit's first report lands a bridge round trip after mount. Starting at any other height
  // moves the transcript pinned above this spacer each time a screen mounts (a tab switch).
  const [height, setHeight] = useState(() => restingHeight ?? DEFAULT_RESTING_HEIGHT)
  const [ready, setReady] = useState(false)
  const pageVisible = usePageVisible()
  const overlays = useNativeShellOverlayCount()
  const wantsEditor = props.active !== false && pageVisible && overlays <= (props.overlayLevel ?? 0)
  const active = useOwnsEditor(id, wantsEditor) && wantsEditor
  const activeRef = useLatest(active)

  useEffect(() => {
    let disposed = false
    const handles: Awaited<ReturnType<typeof NativeComposer.addListener>>[] = []
    const takeIn = (event: { text: string; cursor: number; revision: number }) =>
      flushSync(() => {
        setRevision(event.revision)
        latestRef.current.onChange(event.text, event.cursor)
      })
    const listen = async () => {
      handles.push(
        await NativeComposer.addListener('change', (event) => {
          if (event.id !== id || disposed) return
          setRevision(event.revision)
          latestRef.current.onChange(event.text, event.cursor)
        }),
      )
      handles.push(
        await NativeComposer.addListener('submit', (event) => {
          if (event.id !== id || disposed || !activeRef.current) return
          // A send carries the native snapshot, including characters typed since the last draft sync.
          takeIn(event)
          if (event.action === 'stop') latestRef.current.onStop?.()
          else if (event.action === 'steer') latestRef.current.onSteer?.(event.text)
          else latestRef.current.onSubmit(event.text)
        }),
      )
      handles.push(
        await NativeComposer.addListener('action', (event) => {
          if (event.id !== id || disposed || !activeRef.current) return
          takeIn(event)
          latestRef.current.onAction?.(event.action)
        }),
      )
      handles.push(
        await NativeComposer.addListener('resize', (event) => {
          if (event.id !== id || disposed) return
          restingHeight = Math.min(restingHeight ?? event.height, event.height)
          setHeight(event.height)
        }),
      )
      handles.push(
        await NativeComposer.addListener('files', (event) => {
          if (event.id !== id || disposed) return
          void Promise.all(
            event.files.map(async (file) => {
              const blob = await (await fetch(file.url)).blob()
              return new File([blob], file.name, { type: file.type })
            }),
          )
            .then((files) => {
              if (!disposed) latestRef.current.onFiles?.(files)
            })
            .catch(console.error)
        }),
      )
      if (disposed) handles.forEach((handle) => void handle.remove())
      else setReady(true)
    }
    void listen().catch(console.error)
    return () => {
      disposed = true
      handles.forEach((handle) => void handle.remove())
      void NativeComposer.hide({ id })
    }
  }, [activeRef, id, latestRef])

  const icons = useComposerIcons(active ? props.icons : undefined)
  const state: NativeComposerState = {
    id,
    text: props.value,
    revision,
    placeholder: props.placeholder ?? 'Message…',
    disabled: props.disabled ?? false,
    submitting: props.submitting ?? false,
    running: props.running ?? false,
    canSteer: props.canSteer ?? false,
    hasContext: props.hasContext ?? false,
    mentions: props.mentions ?? [],
    icons: icons.images,
    attachments: props.attachments ?? [],
    skills: props.skills ?? [],
    quotes: props.quotes ?? [],
    suggestions: props.suggestions ?? [],
    menu: props.menu ?? [],
    menuTitle: props.menuTitle ?? 'Options',
    allowAttachments: !!props.onFiles,
    modelTitle: props.modelTitle,
    contextWindow: props.contextWindow,
    keepTextOnSend: props.keepTextOnSend ?? false,
  }
  // Primitive dependency: streaming responses must not send identical menu/config payloads each frame.
  const serialized = JSON.stringify(state)
  const serializedRef = useLatest(serialized)
  // Whether UIKit holds this owner's editor in the view tree; see `measure` below.
  const attached = useRef(false)
  useEffect(() => {
    if (!ready) return
    if (!active) {
      attached.current = false
      void NativeComposer.hide({ id })
      return
    }
    void NativeComposer.update(JSON.parse(serialized) as NativeComposerState)
  }, [id, ready, active, serialized])

  useLayoutEffect(() => {
    const el = anchor.current
    if (!ready || !active || !el) return
    let frame = 0
    // The spacer's height transition resizes it every frame, but its bottom edge
    // (all UIKit reads) stays put. Re-sending the same anchor would make UIKit
    // re-lay out without animation in the middle of its own grow animation.
    let sent = ''
    let retries = 0
    let live = true
    // UIKit ignores a `layout` for any owner but the one its last `update`
    // configured, and a `hide` takes the editor out of the tree, which only
    // `update` puts back.
    // So the first anchor after mount, and after any hide, goes out behind an
    // `update` of its own instead of trusting the update effect to have run
    // first: this frame can beat React's passive effects, and then the one
    // layout UIKit gets is dropped (another chat still owns the editor) and the
    // composer stays hidden for good — `sent` dedupes every later measure.
    const measure = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        const rect = el.getBoundingClientRect()
        if (rect.width === 0) {
          sent = ''
          attached.current = false
          void NativeComposer.hide({ id })
          return
        }
        const keyboardHeight =
          Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--keyboard-height')) || 0
        const anchor = {
          id,
          x: rect.x,
          width: rect.width,
          bottom: window.innerHeight - rect.bottom,
          keyboardOpen: keyboardHeight > 0,
        }
        const key = JSON.stringify(anchor)
        if (key === sent) return
        sent = key
        // A dropped anchor must not stay in `sent`, or every later measure
        // dedupes against it and the composer stays hidden for good.
        const settle = (result: { applied?: boolean } | undefined) => {
          if (result?.applied !== false) {
            retries = 0
            return
          }
          if (!live || sent !== key) return
          sent = ''
          attached.current = false
          retries += 1
          if (retries <= MAX_LAYOUT_RETRIES) measure()
        }
        if (attached.current) {
          void NativeComposer.layout(anchor).then(settle).catch(console.error)
          return
        }
        attached.current = true
        void NativeComposer.update(JSON.parse(serializedRef.current) as NativeComposerState)
          .then(() => NativeComposer.layout(anchor))
          .then(settle)
          .catch(console.error)
      })
    }
    const observer = new ResizeObserver(measure)
    // Ancestors may move when the tab bar, safe area or keyboard changes without resizing the spacer.
    for (let parent: HTMLElement | null = el; parent; parent = parent.parentElement) observer.observe(parent)
    const mutations = new MutationObserver(measure)
    mutations.observe(document.documentElement, { attributes: true, attributeFilter: ['style'] })
    // A sliding panel moves the spacer without resizing it. UIKit lives outside
    // the panel, so its last measured position must follow the settled slide.
    const onTransitionFinish = (event: TransitionEvent) => {
      if (
        event.target instanceof Element &&
        event.target.contains(el) &&
        ['translate', 'transform'].includes(event.propertyName)
      )
        measure()
    }
    document.addEventListener('transitionend', onTransitionFinish)
    document.addEventListener('transitioncancel', onTransitionFinish)
    window.addEventListener('resize', measure)
    measure()
    return () => {
      live = false
      observer.disconnect()
      mutations.disconnect()
      cancelAnimationFrame(frame)
      document.removeEventListener('transitionend', onTransitionFinish)
      document.removeEventListener('transitioncancel', onTransitionFinish)
      window.removeEventListener('resize', measure)
    }
  }, [id, ready, active, height, serializedRef])

  // UIKit grows the editor over 0.2s ease-out when a new line is typed
  // (NativeComposerView.textViewDidChange). The spacer follows on the same curve,
  // so the transcript pinned above it slides up with the glass. Snapping here
  // moved the messages a few frames after the glass, which read as a shake.
  // `ease-out` is spelled out: Tailwind's differs from UIKit's .curveEaseOut.
  return (
    <div
      ref={anchor}
      data-native-composer
      aria-hidden
      className="transition-[height] duration-200 ease-[cubic-bezier(0,0,0.58,1)] motion-reduce:transition-none"
      style={{ height, width: '100%' }}
    >
      {icons.holder}
    </div>
  )
}

/** Reuses AI Elements' attachment validation, upload and duplicate-submit guard. */
export function NativePromptComposer(
  props: Omit<NativeChatComposerProps, 'onSubmit' | 'onFiles' | 'attachments' | 'submitting'>,
) {
  const attachments = usePromptInputAttachments()
  const submitting = usePromptInputSubmitting()
  const submit = usePromptInputSubmit()
  const [thumbs, setThumbs] = useState<Record<string, string>>({})
  const imageKey = attachments.files
    .filter((file) => file.mediaType?.startsWith('image/'))
    .map((file) => `${file.id}\n${file.url}`)
    .join('\n\n')
  useEffect(() => {
    let cancelled = false
    const images = imageKey ? imageKey.split('\n\n').map((entry) => entry.split('\n') as [string, string]) : []
    void Promise.all(images.map(async ([id, url]) => [id, await composerThumbnail(url)] as const)).then((entries) => {
      if (cancelled) return
      const next: Record<string, string> = {}
      for (const [id, thumb] of entries) if (thumb) next[id] = thumb
      setThumbs(next)
    })
    return () => {
      cancelled = true
    }
  }, [imageKey])
  const [previewId, setPreviewId] = useState<string | null>(null)
  const preview = attachments.files.find((file) => file.id === previewId)
  return (
    <>
      <NativeChatComposer
        {...props}
        submitting={submitting}
        onSubmit={submit}
        onFiles={(files) => attachments.add(files)}
        attachments={attachments.files.map((file) => ({
          id: file.id,
          title: file.filename ?? 'Attachment',
          ...(thumbs[file.id] ? { thumbnail: thumbs[file.id] } : {}),
        }))}
        onAction={(action) => {
          if (action.startsWith('preview:attachment:')) setPreviewId(action.slice('preview:attachment:'.length))
          else if (action.startsWith('attachment:')) attachments.remove(action.slice('attachment:'.length))
          else props.onAction?.(action)
        }}
      />
      {preview && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setPreviewId(null)
          }}
        >
          <ImageViewer src={preview.url} filename={preview.filename} />
        </Dialog>
      )}
    </>
  )
}
