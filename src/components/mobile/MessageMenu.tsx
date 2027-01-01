import {
  createContext,
  useContext,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
  type TouchEvent,
} from 'react'
import { createPortal } from 'react-dom'
import { useIntl } from 'react-intl'
import { AnimatePresence, motion } from 'motion/react'
import { Copy, TextSelect } from 'lucide-react'
import { toast } from 'sonner'
import { MessageResponse, PHONE_REPLY_TEXT_MD } from '@/components/ai-elements/message'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { useBackHandler } from '@/hooks/useAndroidBackButton'
import { useNativeShellOverlay } from '@/hooks/useNativeShellOverlay'
import { NativeShell } from '@/lib/native'
import { registerSelectionAsk } from '@/lib/selection-ask'
import { MobileSheet } from './MobileSheet'
import { NativeFeaturesContext } from './useMobileTabs'

/** Quotes a passage of a reply in the next message. Unset where the system's selection menu offers no Ask. */
export const QuoteReplyContext = createContext<((text: string) => void) | undefined>(undefined)

/** Just under the system's own half second, so a browser's long press does not get there first. */
const HOLD_MS = 450
/** A finger that moved this far is scrolling. */
const SLOP = 10
/** The menu's two rows, its padding and its gap to the message. */
const MENU_ROOM = 116

type Box = Record<'left' | 'top' | 'width' | 'height', number>

interface Lifted {
  /** A copy of the bubble, drawn above the dimmed page where the real one is. */
  copy: Node
  box: Box
  /** What the menu opens beside: the bubble, or the finger where a long one leaves no room around it. */
  anchor: Box
}

interface MessageMenuProps {
  /** What Copy takes; without any the bubble has no menu. */
  text: string
  from: 'user' | 'assistant'
  /** The message, with its bubble (`ui/bubble`) inside. */
  children: ReactNode
}

/**
 * Hold a message on a phone: it lifts off the dimmed page with Copy and Select
 * text beside it. On iOS that is the system context menu (`MessageMenu.swift`),
 * which this only tells where the message is; elsewhere the page draws it.
 *
 * Holding therefore no longer selects text in the bubble itself: Select text
 * opens the words in a sheet where it does.
 */
export function MessageMenu({ text, from, children }: MessageMenuProps) {
  const intl = useIntl()
  const { messageMenu: native } = useContext(NativeFeaturesContext)
  const hold = useRef<{ x: number; y: number; timer?: number } | null>(null)
  const [lifted, setLifted] = useState<Lifted | null>(null)
  const [open, setOpen] = useState(false)
  const [selecting, setSelecting] = useState(false)
  useNativeShellOverlay(open)
  useBackHandler(open, () => setOpen(false))

  const release = () => {
    if (!hold.current) return
    clearTimeout(hold.current.timer)
    hold.current = null
    if (native) void NativeShell.disarmMessageMenu().catch(() => {})
  }
  const releaseOnUnmount = useEffectEvent(release)
  useEffect(() => () => releaseOnUnmount(), [])

  if (!text.trim()) return children

  const copyLabel = intl.formatMessage({ id: 'common.copy', defaultMessage: 'Copy' })
  const selectLabel = intl.formatMessage({ id: 'message.menu.selectText', defaultMessage: 'Select text' })

  const copy = async () => {
    try {
      if (native) await NativeShell.copyText({ text })
      else await navigator.clipboard.writeText(text)
    } catch {
      toast.error(intl.formatMessage({ id: 'common.copyFailed', defaultMessage: 'Could not copy' }))
    }
  }

  const armNative = async (bubble: HTMLElement) => {
    const { left: x, top: y, width, height } = bubble.getBoundingClientRect()
    const radius = parseFloat(getComputedStyle(bubble.firstElementChild ?? bubble).borderTopLeftRadius) || 0
    const { id } = await NativeShell.armMessageMenu({
      x,
      y,
      width,
      height,
      radius,
      items: [
        { id: 'copy', title: copyLabel, symbol: 'doc.on.doc' },
        { id: 'select', title: selectLabel, symbol: 'selection.pin.in.out' },
      ],
    })
    if (id === 'copy') await copy()
    if (id === 'select') setSelecting(true)
  }

  const lift = (bubble: HTMLElement, x: number, y: number) => {
    release()
    const { left, top, right, bottom, width, height } = bubble.getBoundingClientRect()
    const box = { left, top, width, height }
    const fits = window.innerHeight - bottom > MENU_ROOM || top > MENU_ROOM
    setLifted({
      copy: bubble.cloneNode(true),
      box,
      anchor: fits ? box : { left: Math.min(Math.max(x, left), right), top: y, width: 0, height: 0 },
    })
    setOpen(true)
  }

  const onTouchStart = (event: TouchEvent<HTMLDivElement>) => {
    release()
    const touch = event.touches[0]
    const bubble = bubbleAt(event.target)
    if (!bubble || event.touches.length !== 1) return
    const { clientX: x, clientY: y } = touch
    hold.current = { x, y }
    if (native) {
      void armNative(bubble).catch(() => {})
      return
    }
    hold.current.timer = window.setTimeout(() => {
      navigator.vibrate?.(10)
      lift(bubble, x, y)
    }, HOLD_MS)
  }

  const onTouchMove = (event: TouchEvent<HTMLDivElement>) => {
    const touch = event.touches[0]
    if (!hold.current || !touch) return
    if (Math.hypot(touch.clientX - hold.current.x, touch.clientY - hold.current.y) > SLOP) release()
  }

  const onContextMenu = (event: MouseEvent<HTMLDivElement>) => {
    const bubble = bubbleAt(event.target)
    if (!bubble || native) return
    event.preventDefault()
    if (!open) lift(bubble, event.clientX, event.clientY)
  }

  return (
    <>
      <div
        className="contents [-webkit-touch-callout:none] [@media(hover:none)]:select-none"
        onTouchStart={onTouchStart}
        onTouchMove={onTouchMove}
        onTouchEnd={(event) => {
          release()
          // The finger that opened the menu lifts: not a tap on a link under it.
          if (open) event.preventDefault()
        }}
        onTouchCancel={release}
        onContextMenu={onContextMenu}
      >
        {children}
      </div>
      {lifted && (
        <DropdownMenu open={open} onOpenChange={setOpen}>
          {createPortal(
            <>
              <AnimatePresence onExitComplete={() => setLifted(null)}>
                {open && (
                  <motion.div
                    aria-hidden
                    data-testid="lifted-message"
                    className="fixed inset-0 z-50 bg-scrim"
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    exit={{ opacity: 0 }}
                    transition={{ duration: 0.2 }}
                  >
                    <div
                      ref={(el) => el?.replaceChildren(lifted.copy)}
                      inert
                      className="absolute rounded-xl shadow-float"
                      style={{ ...lifted.box, width: Math.ceil(lifted.box.width) }}
                    />
                  </motion.div>
                )}
              </AnimatePresence>
              <DropdownMenuTrigger asChild>
                <span aria-hidden className="pointer-events-none fixed" style={lifted.anchor} />
              </DropdownMenuTrigger>
            </>,
            document.body,
          )}
          <DropdownMenuContent
            align={from === 'user' ? 'end' : 'start'}
            sideOffset={8}
            collisionPadding={12}
            className="min-w-52"
            onCloseAutoFocus={(event) => event.preventDefault()}
          >
            <DropdownMenuItem className={ROW} onSelect={() => void copy()}>
              <Copy />
              {copyLabel}
            </DropdownMenuItem>
            <DropdownMenuItem className={ROW} onSelect={() => setSelecting(true)}>
              <TextSelect />
              {selectLabel}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      <MobileSheet open={selecting} onClose={() => setSelecting(false)} title={selectLabel} bodyClassName="px-5">
        <SelectableText text={text} from={from} onDone={() => setSelecting(false)} />
      </MobileSheet>
    </>
  )
}

const ROW = "h-11 gap-3 px-3 text-[17px] [&_svg:not([class*='size-'])]:size-5"

const bubbleAt = (target: EventTarget) =>
  target instanceof Element ? target.closest<HTMLElement>('[data-slot="bubble"]') : null

/** The message's words, free to select: the system's menu then offers Copy, Look Up and, in a reply, Ask. */
function SelectableText({ text, from, onDone }: Omit<MessageMenuProps, 'children'> & { onDone: () => void }) {
  const body = useRef<HTMLDivElement>(null)
  const quote = useContext(QuoteReplyContext)
  const ask = useEffectEvent((passage: string) => {
    onDone()
    quote?.(passage)
  })
  const canAsk = from === 'assistant' && !!quote
  useEffect(() => {
    if (!canAsk) return
    return registerSelectionAsk({
      container: () => body.current,
      targetSelector: '[data-selectable-reply]',
      onAsk: (passage) => ask(passage),
    })
  }, [canAsk])

  return (
    // Dragging a selection handle down must not pull the sheet with it.
    <div ref={body} data-sheet-no-drag className="select-text pb-3 text-[17px] leading-[1.4]">
      {from === 'assistant' ? (
        <div data-selectable-reply>
          <MessageResponse className={PHONE_REPLY_TEXT_MD} mode="static">
            {text}
          </MessageResponse>
        </div>
      ) : (
        <p className="wrap-break-word whitespace-pre-wrap">{text}</p>
      )}
    </div>
  )
}
