import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useIntl } from 'react-intl'
import { toast } from 'sonner'
import {
  ArrowLeft,
  ArrowRight,
  Columns2,
  Minus,
  MonitorSmartphone,
  MoreHorizontal,
  Plus,
  RotateCcw,
  RotateCw,
  ScanLine,
  Send,
  SquareDashedMousePointer,
  Trash2,
  X,
} from 'lucide-react'
import { cn } from '@/lib/utils'
import { type WebviewInstance, type WebviewState } from './WebviewInstance'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { useAnnotationsStore, annotationsForInstance } from '@/stores/annotations-store'
import { useAnnotationSendStore } from '@/stores/annotation-send-store'
import { panelComposerTarget } from '@/stores/composer-scope'
import { displayUrl, normalizeUrl } from './url'

interface BrowserChromeProps {
  instance: WebviewInstance
  className?: string
}

/**
 * The raised surface every toolbar control sits on: a pill on the popover
 * surface with a hairline edge and the resting-card shadow, so the controls
 * read as floating chips over the page rather than icons on a strip.
 */
const PILL = 'h-8 rounded-full border border-border/50 bg-popover shadow-card dark:border-border/35'

/**
 * The browser toolbar, laid out like codex's: back / forward / reload share one
 * pill, every other control is a round chip of its own, and the address sits
 * in a wide pill between them, centred and without its scheme while at rest.
 */
export function BrowserChrome({ instance, className }: BrowserChromeProps) {
  const intl = useIntl()
  const [state, setState] = useState<WebviewState>(() => instance.getState())
  const [draft, setDraft] = useState(state.url)
  const [editing, setEditing] = useState(false)
  const inputRef = useRef<HTMLInputElement | null>(null)
  const annotationCount = useAnnotationsStore((s) => annotationsForInstance(s.items, instance.instanceId).length)
  const requestSend = useAnnotationSendStore((s) => s.requestSend)

  useEffect(() => {
    setState(instance.getState())
    setDraft(instance.getState().url)
    return instance.subscribe((next) => {
      setState(next)
      if (document.activeElement !== inputRef.current) {
        setDraft(next.url)
      }
    })
  }, [instance])

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault()
    const url = normalizeUrl(draft)
    if (url.length === 0) return
    instance.navigate(url)
    inputRef.current?.blur()
  }

  return (
    <div
      className={cn(
        // Canvas colour like the other bars; the border does the dividing.
        'flex h-12 shrink-0 items-center gap-1.5 border-b border-border/40 bg-background px-2 dark:border-border/35',
        className,
      )}
    >
      <div className={cn(PILL, 'flex shrink-0 items-center px-0.5')}>
        <GroupButton
          ariaLabel={intl.formatMessage({ id: 'browser.back', defaultMessage: 'Back' })}
          disabled={!state.canGoBack}
          onClick={() => instance.back()}
        >
          <ArrowLeft className="h-4 w-4" />
        </GroupButton>
        <GroupButton
          ariaLabel={intl.formatMessage({ id: 'browser.forward', defaultMessage: 'Forward' })}
          disabled={!state.canGoForward}
          onClick={() => instance.forward()}
        >
          <ArrowRight className="h-4 w-4" />
        </GroupButton>
        <span className="mx-0.5 h-4 w-px shrink-0 bg-border/60" aria-hidden />
        <GroupButton
          ariaLabel={
            state.isLoading
              ? intl.formatMessage({ id: 'browser.stop', defaultMessage: 'Stop' })
              : intl.formatMessage({ id: 'browser.reload', defaultMessage: 'Reload' })
          }
          onClick={() => (state.isLoading ? instance.stop() : instance.reload())}
        >
          {state.isLoading ? <X className="h-4 w-4" /> : <RotateCw className="h-4 w-4" />}
        </GroupButton>
      </div>
      <ChipButton
        ariaLabel={
          state.commentMode
            ? intl.formatMessage({ id: 'browser.exitCommentMode', defaultMessage: 'Exit comment mode' })
            : intl.formatMessage({ id: 'browser.addComment', defaultMessage: 'Add a comment' })
        }
        active={state.commentMode}
        onClick={() => instance.setCommentMode(!state.commentMode)}
      >
        <SquareDashedMousePointer className="h-4 w-4" />
      </ChipButton>
      <form onSubmit={handleSubmit} className="min-w-0 flex-1">
        <input
          ref={inputRef}
          type="text"
          value={editing ? draft : displayUrl(state.url)}
          onChange={(e) => setDraft(e.target.value)}
          onFocus={(e) => {
            // Edit the full address; show the short one again on blur.
            setEditing(true)
            setDraft(state.url)
            const input = e.currentTarget
            requestAnimationFrame(() => input.select())
          }}
          onBlur={() => {
            setEditing(false)
            setDraft(state.url)
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') e.currentTarget.blur()
          }}
          spellCheck={false}
          aria-label={intl.formatMessage({ id: 'browser.address', defaultMessage: 'Address' })}
          className={cn(
            PILL,
            'w-full px-4 text-[13px] text-foreground outline-none transition-colors placeholder:text-muted-foreground focus:border-border/60',
            editing ? 'text-left' : 'text-center',
          )}
          placeholder={intl.formatMessage({
            id: 'browser.address.placeholder',
            defaultMessage: 'Search or enter a URL',
          })}
        />
      </form>
      {state.commentMode && annotationCount > 0 ? (
        <div className={cn(PILL, 'flex shrink-0 items-center px-0.5')}>
          <GroupButton
            ariaLabel={
              state.designPreviewAll
                ? intl.formatMessage({ id: 'browser.showOriginal', defaultMessage: 'Show original' })
                : intl.formatMessage({ id: 'browser.showChanges', defaultMessage: 'Show changes' })
            }
            active={state.designPreviewAll}
            onClick={() => instance.setDesignPreviewAll(!state.designPreviewAll)}
          >
            <Columns2 className="h-4 w-4" />
          </GroupButton>
          <GroupButton
            ariaLabel={intl.formatMessage({ id: 'browser.clearAnnotations', defaultMessage: 'Clear all annotations' })}
            onClick={() => useAnnotationsStore.getState().clearInstance(instance.instanceId)}
          >
            <Trash2 className="h-4 w-4" />
          </GroupButton>
          <GroupButton
            ariaLabel={intl.formatMessage({
              id: 'browser.sendAnnotations',
              defaultMessage: 'Send annotations to chat',
            })}
            className="w-auto gap-1 px-2"
            onClick={() => {
              const { workspaceId, nodeId } = panelComposerTarget()
              requestSend(workspaceId, nodeId ?? null)
            }}
          >
            <Send className="h-4 w-4" />
            <span className="text-[11px] font-medium tabular-nums">{annotationCount}</span>
          </GroupButton>
        </div>
      ) : null}
      <ChipButton
        ariaLabel={intl.formatMessage({ id: 'browser.screenshot', defaultMessage: 'Capture screenshot to clipboard' })}
        onClick={async () => {
          const ok = await instance.screenshotToClipboard()
          toast[ok ? 'success' : 'error'](
            ok
              ? intl.formatMessage({ id: 'browser.screenshotSuccess', defaultMessage: 'Screenshot saved to clipboard' })
              : intl.formatMessage({ id: 'browser.screenshotFailed', defaultMessage: 'Screenshot failed' }),
          )
        }}
      >
        <ScanLine className="h-4 w-4" />
      </ChipButton>
      <BrowserMenu instance={instance} state={state} />
    </div>
  )
}

/** The 3-dot browser menu: reload, device toolbar, zoom, clear data. */
function BrowserMenu({ instance, state }: { instance: WebviewInstance; state: WebviewState }) {
  const intl = useIntl()
  const zoomPct = Math.round(state.zoom * 100)
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={intl.formatMessage({ id: 'browser.menu', defaultMessage: 'Browser menu' })}
          title={intl.formatMessage({ id: 'browser.menu', defaultMessage: 'Browser menu' })}
          className={cn(
            PILL,
            'flex w-8 shrink-0 items-center justify-center text-muted-foreground transition-colors hover:bg-accent-hover hover:text-foreground',
          )}
        >
          <MoreHorizontal className="h-4 w-4" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        <DropdownMenuItem onSelect={() => instance.forceReload()}>
          <RotateCw className="h-3.5 w-3.5" />
          {intl.formatMessage({ id: 'browser.forceReload', defaultMessage: 'Force reload' })}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => instance.setDeviceToolbar(!state.deviceToolbar)}>
          <MonitorSmartphone className="h-3.5 w-3.5" />
          {state.deviceToolbar
            ? intl.formatMessage({ id: 'browser.hideDeviceToolbar', defaultMessage: 'Hide device toolbar' })
            : intl.formatMessage({ id: 'browser.showDeviceToolbar', defaultMessage: 'Show device toolbar' })}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        {/* Zoom row — kept open while adjusting (onSelect preventDefault). */}
        <div className="flex items-center justify-between px-2 py-1.5 text-sm">
          <span>{intl.formatMessage({ id: 'browser.zoom', defaultMessage: 'Zoom' })}</span>
          <div className="flex items-center gap-0.5">
            <button
              type="button"
              aria-label={intl.formatMessage({ id: 'browser.zoomOut', defaultMessage: 'Zoom out' })}
              onClick={() => instance.setZoom(state.zoom - 0.1)}
              className="flex h-6 w-6 items-center justify-center rounded text-muted-foreground hover:bg-accent-hover hover:text-foreground"
            >
              <Minus className="h-3.5 w-3.5" />
            </button>
            <span className="w-11 text-center text-xs tabular-nums">{zoomPct}%</span>
            <button
              type="button"
              aria-label={intl.formatMessage({ id: 'browser.zoomIn', defaultMessage: 'Zoom in' })}
              onClick={() => instance.setZoom(state.zoom + 0.1)}
              className="flex h-6 w-6 items-center justify-center rounded text-muted-foreground hover:bg-accent-hover hover:text-foreground"
            >
              <Plus className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              aria-label={intl.formatMessage({ id: 'browser.resetZoom', defaultMessage: 'Reset zoom' })}
              onClick={() => instance.setZoom(1)}
              className="flex h-6 w-6 items-center justify-center rounded text-muted-foreground hover:bg-accent-hover hover:text-foreground"
            >
              <RotateCcw className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          onSelect={async () => {
            await instance.clearData(['cookies'])
            toast.success(
              intl.formatMessage({ id: 'browser.cookiesCleared', defaultMessage: 'Browser cookies cleared' }),
            )
          }}
        >
          {intl.formatMessage({ id: 'browser.clearCookies', defaultMessage: 'Clear browser cookies' })}
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={async () => {
            await instance.clearData(['cache'])
            toast.success(intl.formatMessage({ id: 'browser.cacheCleared', defaultMessage: 'Browser cache cleared' }))
          }}
        >
          {intl.formatMessage({ id: 'browser.clearCache', defaultMessage: 'Clear browser cache' })}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

interface ToolbarButtonProps {
  ariaLabel: string
  disabled?: boolean
  active?: boolean
  onClick: () => void
  children: React.ReactNode
  className?: string
}

const toneClass = (active: boolean | undefined) =>
  active
    ? 'bg-primary/15 text-primary hover:bg-primary/25'
    : 'text-muted-foreground hover:bg-row-hover hover:text-foreground'

const DISABLED_CLASS =
  'disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-muted-foreground'

/** A button inside a shared pill (back / forward / reload, the annotation actions). */
function GroupButton({ ariaLabel, disabled, active, onClick, children, className }: ToolbarButtonProps) {
  return (
    <button
      type="button"
      aria-label={ariaLabel}
      title={ariaLabel}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        'flex h-7 w-7 items-center justify-center rounded-full transition-colors',
        className,
        toneClass(active),
        DISABLED_CLASS,
      )}
    >
      {children}
    </button>
  )
}

/** A control with a round pill of its own. */
function ChipButton({ ariaLabel, disabled, active, onClick, children, className }: ToolbarButtonProps) {
  return (
    <button
      type="button"
      aria-label={ariaLabel}
      title={ariaLabel}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        PILL,
        'flex w-8 shrink-0 items-center justify-center transition-colors',
        className,
        active
          ? 'border-primary/30 bg-primary/15 text-primary hover:bg-primary/25'
          : 'text-muted-foreground hover:bg-accent-hover hover:text-foreground',
        DISABLED_CLASS,
      )}
    >
      {children}
    </button>
  )
}
