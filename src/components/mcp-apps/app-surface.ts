import { Z_FULL_PAGE, Z_HOST_SURFACE } from '@/lib/z-index'

export interface AppSurfaceBounds {
  x: number
  y: number
  width: number
  height: number
}

const POINTER_EVENTS = ['pointerdown', 'pointermove', 'pointerup', 'pointercancel'] as const

/**
 * Body-level fixed overlay holding one app's view, placed over the panel it belongs to.
 *
 * The view stays outside the React tree: moving a `<webview>` or an `<iframe>` in the DOM reloads
 * it, and React removes its nodes before the app had time to save what it holds.
 */
export class AppSurface {
  readonly container: HTMLDivElement
  protected disposed = false
  protected bounds: AppSurfaceBounds = { x: 0, y: 0, width: 0, height: 0 }
  protected errored = false
  private visible = true
  private ready = false
  private fullscreen = false
  /** The pointer went down on Operon's own page and is still held, for example dragging a divider. */
  private pageDrag = false

  // The app's page would swallow the pointer as soon as a drag passes over it.
  private readonly trackPointer = (event: PointerEvent): void => {
    const held = event.type !== 'pointercancel' && event.buttons !== 0
    // A press inside the app never reaches this window, so its own drags are not affected.
    if (held === this.pageDrag || (held && event.type !== 'pointerdown')) return
    this.pageDrag = held
    this.applyLayout()
  }

  constructor(
    instanceId: string,
    readonly view: HTMLElement,
    colorScheme: 'light' | 'dark',
  ) {
    const container = document.createElement('div')
    container.dataset.mcpAppHost = instanceId
    Object.assign(container.style, {
      position: 'fixed',
      left: '0px',
      top: '0px',
      width: '0px',
      height: '0px',
      zIndex: String(Z_HOST_SURFACE),
      visibility: 'hidden',
      opacity: '0',
      pointerEvents: 'none',
      overflow: 'hidden',
    })
    Object.assign(view.style, { width: '100%', height: '100%', display: 'flex', border: '0', colorScheme })
    container.appendChild(view)
    document.body.appendChild(container)
    this.container = container
    for (const type of POINTER_EVENTS) window.addEventListener(type, this.trackPointer, true)
  }

  setBounds(bounds: AppSurfaceBounds): void {
    this.bounds = bounds
    this.applyLayout()
  }

  setVisible(visible: boolean): void {
    this.visible = visible
    this.applyLayout()
  }

  setReady(ready: boolean): void {
    this.ready = ready
    this.applyLayout()
  }

  setErrored(errored: boolean): void {
    this.errored = errored
    this.applyLayout()
  }

  setFullscreen(fullscreen: boolean): void {
    this.fullscreen = fullscreen
    this.applyLayout()
  }

  setColorScheme(colorScheme: 'light' | 'dark'): void {
    this.view.style.colorScheme = colorScheme
  }

  /** A layout that replaces the visible one. */
  protected overrideLayout(): Partial<CSSStyleDeclaration> | undefined {
    return undefined
  }

  /** A layout for a view that is not on screen, instead of hiding it. */
  protected backgroundLayout(): Partial<CSSStyleDeclaration> | undefined {
    return undefined
  }

  protected applyLayout(): void {
    if (this.disposed) return
    const hasArea = this.bounds.width > 0 && this.bounds.height > 0
    const shown =
      this.visible && hasArea && !this.errored
        ? {
            left: `${Math.round(this.bounds.x)}px`,
            top: `${Math.round(this.bounds.y)}px`,
            width: `${Math.round(this.bounds.width)}px`,
            height: `${Math.round(this.bounds.height)}px`,
            zIndex: String(this.fullscreen ? Z_FULL_PAGE + 2 : Z_HOST_SURFACE),
            visibility: 'visible',
            // While starting, keep the view laid out at its real size under the loading cover.
            opacity: this.ready ? '1' : '0',
            pointerEvents: this.ready && !this.pageDrag ? 'auto' : 'none',
          }
        : undefined
    Object.assign(
      this.container.style,
      this.overrideLayout() ??
        shown ??
        this.backgroundLayout() ?? { visibility: 'hidden', opacity: '0', pointerEvents: 'none' },
    )
  }

  /** Closed for the user, but kept running while the app saves what it holds. */
  retire(): void {
    this.setVisible(false)
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    for (const type of POINTER_EVENTS) window.removeEventListener(type, this.trackPointer, true)
    this.container.remove()
  }
}

/**
 * What an app's page may do in a browser. It shares Operon's address, so it must never get
 * `allow-same-origin`: with that it could read Operon's page and sign-in, and lift this sandbox.
 * An app that has to keep data in the browser needs a separate domain first.
 */
export const APP_FRAME_SANDBOX = 'allow-scripts allow-forms'

/** An app in a sandboxed `<iframe>`, for windows without Electron's `<webview>`. */
export class ManagedAppFrame extends AppSurface {
  readonly frame: HTMLIFrameElement

  constructor(instanceId: string, title: string, colorScheme: 'light' | 'dark') {
    const frame = document.createElement('iframe')
    frame.setAttribute('sandbox', APP_FRAME_SANDBOX)
    frame.setAttribute('allow', 'clipboard-write *')
    frame.title = title
    super(instanceId, frame, colorScheme)
    this.frame = frame
  }
}
