// Native (Capacitor / iOS) runtime bridge.
//
// The iOS app ships the *same* bundle as the browser client — `__APP_TARGET__`
// is still 'web', it still talks to the broker, it still renders MobileApp.
// This module is the whole seam: the few things a packaged app can do that a
// browser tab cannot (keychain, system keyboard metrics, APNs, opening an
// auth session) live behind these helpers, and every caller gates on
// `isNativeApp()`.
//
// `__APP_NATIVE__` is a compile-time constant, so in the browser build every
// one of these branches folds to `false` and the bodies are dropped.

import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core'

/** True only inside a packaged app (iOS or Android). */
export function isNativeApp(): boolean {
  return __APP_NATIVE__ && Capacitor.isNativePlatform()
}

/**
 * Which shell we're in. Most native code is platform-agnostic and should test
 * `isNativeApp()` instead — reach for this only where the platforms genuinely
 * differ (keyboard handling, status bar background, push token platform).
 */
export function nativePlatform(): 'ios' | 'android' | 'web' {
  if (!__APP_NATIVE__) return 'web'
  const platform = Capacitor.getPlatform()
  return platform === 'ios' || platform === 'android' ? platform : 'web'
}

/** The custom URL scheme the app registers, used for the OAuth callback. */
export const NATIVE_URL_SCHEME = 'operon'

/** Where the broker sends the browser back to after a native sign-in. */
export const NATIVE_REDIRECT_URI = `${NATIVE_URL_SCHEME}://auth/callback`

export interface NativeContextProject {
  id: number
  name: string
  workspaces: { id: number; name: string }[]
  specs?: {
    id: number
    name: string
  }[]
  /** Another machine of the account the project is on (absent: this one). */
  nodeId?: string
  /** The machine's name, set on every project once there are other machines: the sheet groups by it. */
  machine?: string
}

// ---- keychain ----

/**
 * Thin bridge to `SecureStoragePlugin.swift` in the iOS target.
 *
 * Deliberately hand-rolled instead of pulling in a community secure-storage
 * package: the surface is three methods over the iOS keychain, and a login
 * credential is the last place to take on an unaudited transitive dependency.
 *
 * Long-lived refresh credentials and remote E2EE private keys live here rather
 * than in localStorage, which is readable by any script that runs in the web view.
 */
export interface SecureStoragePlugin {
  get(options: { key: string }): Promise<{ value: string | null }>
  set(options: { key: string; value: string }): Promise<void>
  remove(options: { key: string }): Promise<void>
}

const SecureStorage = registerPlugin<SecureStoragePlugin>('SecureStorage')

export async function secureGet(key: string): Promise<string | null> {
  if (!isNativeApp()) return null
  try {
    const { value } = await SecureStorage.get({ key })
    return value ?? null
  } catch {
    // A keychain miss must read as "signed out", never as a hard failure that
    // wedges the boot gate.
    return null
  }
}

export async function secureSet(key: string, value: string): Promise<void> {
  if (!isNativeApp()) return
  try {
    await SecureStorage.set({ key, value })
  } catch {
    // Losing the refresh token only costs the user a re-login later; failing
    // the sign-in that just succeeded would be worse.
  }
}

export async function secureRemove(key: string): Promise<void> {
  if (!isNativeApp()) return
  try {
    await SecureStorage.remove({ key })
  } catch {}
}

// ---- system auth session ----

/**
 * Thin bridge to `WebAuthPlugin.swift` (iOS only).
 *
 * `authenticate` opens an `ASWebAuthenticationSession` and resolves with the
 * callback URL it intercepted — the redirect never reaches the app as a deep
 * link, so on iOS there is nothing for an `appUrlOpen` listener to catch.
 *
 * `{ cancelled: true }` means the user dismissed the sheet: an outcome, not a
 * failure, and callers must not surface it as an error.
 */
export interface WebAuthPlugin {
  authenticate(options: { url: string; callbackScheme: string }): Promise<{ url?: string; cancelled?: boolean }>
}

const WebAuth = registerPlugin<WebAuthPlugin>('WebAuth')

export type NativeAuthResult =
  | { kind: 'url'; url: string }
  | { kind: 'cancelled' }
  /** No native session available — the caller falls back to the browser sheet. */
  | { kind: 'unavailable' }

/**
 * Run the OAuth round-trip in a system auth session.
 *
 * iOS only, and `unavailable` is a normal answer everywhere else: Android has
 * no such plugin registered, and it does not need one — Chrome Custom Tabs hand
 * a redirect to a custom scheme back to the app, which is exactly what
 * `SFSafariViewController` refuses to do. So Android keeps the
 * `Browser.open` + `appUrlOpen` path.
 */
export async function nativeAuthenticate(url: string, callbackScheme: string): Promise<NativeAuthResult> {
  if (!isNativeApp() || nativePlatform() !== 'ios') return { kind: 'unavailable' }
  try {
    const result = await WebAuth.authenticate({ url, callbackScheme })
    if (result.cancelled) return { kind: 'cancelled' }
    if (result.url) return { kind: 'url', url: result.url }
    return { kind: 'unavailable' }
  } catch {
    // An older build of the shell without the plugin would reject here. Falling
    // back keeps the JS bundle forward- and backward-compatible with the native
    // side, which ships on a different cadence (App Store review).
    return { kind: 'unavailable' }
  }
}

// ---- native shell (system tab bar) ----

/** One row of {@link NativeShellPlugin.presentPickerSheet}. */
export interface NativePickerItem {
  id: string
  label: string
  /** Muted second line (up to two lines). */
  detail?: string
  /**
   * Leading glyph: an SF Symbol or iOS asset name. Android draws the ones
   * `PickerSheet.kt` maps to its lucide drawables and leaves the slot empty
   * for the rest.
   */
  symbol?: string
  /** `#rrggbb`, drawn as a dot in the glyph's place. */
  dot?: string
  /** Consecutive rows with the same group share a card under its name. */
  group?: string
  /** Provider logo for the group's header row (see `providerLogoName`). */
  logo?: string
  disabled?: boolean
}

export interface NativePickerOptions {
  title: string
  items: NativePickerItem[]
  selectedId?: string
  /** Shown instead of the rows when there are none (or none match the search). */
  emptyText: string
  /** Adds a search field that filters by label / id / detail. */
  searchPlaceholder?: string
}

/** The installed shell can predate the web bundle. */
export interface NativeShellFeatures {
  insetSheets?: boolean
  liveAgentPicker?: boolean
  navigationSearch?: boolean
  shareText?: boolean
  pageTransition?: boolean
  floatingControls?: boolean
  /** `armMessageMenu` and `copyText` (iOS). */
  messageMenu?: boolean
}

export interface NativeAgentSheet {
  title: string
  emptyText: string
  agents: { id: string; label: string; logo?: string; enabled: boolean; loading?: boolean }[]
}

/**
 * Thin bridge to the native shell: `NativeShellPlugin.swift` on iOS,
 * `NativeShellPlugin.kt` on Android.
 *
 * Both packaged apps draw the bottom tab bar and the top bar natively — a
 * `UITabBarController` bar (Liquid Glass on iOS 26) and a Material 3
 * navigation bar respectively — over the web view; the web app stays the
 * source of truth for which tab is active and just mirrors it over this
 * plugin. Titles are sent from JS so they follow the app's locale.
 * `tabBarInset` is how much of the web view's bottom the bar covers, which the
 * shell pads its content by.
 *
 * The contract is deliberately platform-neutral. Where the two shells cannot
 * behave identically they say so at the method that differs, rather than
 * growing a platform branch here.
 */
export interface NativeShellPlugin {
  /**
   * iPhone edge swipe: a snapshot of the page follows the finger. Without `preview` the web has
   * nothing to show under it before the swipe is done, and the plain background stands in.
   */
  setChatSwipeTarget(options: { id: string | null; preview?: boolean }): Promise<void>
  finishChatSwipe(options: { gesture: string }): Promise<void>
  capturePage(): Promise<{ captured: boolean }>
  revealPage(options: { direction: 'push' | 'pop' }): Promise<void>
  addListener(
    eventName: 'chatSwipe',
    listener: (event: { id: string; gesture: string; phase: 'begin' | 'cancel' | 'commit' }) => void,
  ): Promise<PluginListenerHandle>
  configure(options: { tabs: { id: string; title: string; badge?: number }[] }): Promise<{
    tabBarInset: number
    /** As last laid out; 0 before the bar has shown, and unset in older shells. */
    topBarHeight?: number
    workbenchTabs?: boolean
    nativeRootHeaders?: boolean
    features?: NativeShellFeatures
  }>
  selectTab(options: { tab: string }): Promise<void>
  setTabBarVisible(options: { visible: boolean }): Promise<void>
  /**
   * The navigation bar. `context` = project › workspace title + inbox bell
   * (list screens), `back` = a lone back button (open conversation),
   * `assistant` = the assistant's name/status capsule + Activity button (iOS
   * only, see {@link hasNativeAssistantBar}), `header` = a list screen's whole
   * top row, described by `header` (see {@link hasNativeHeaderBar}),
   * `hidden`.
   */
  setTopBar(options: {
    mode: NativeTopBarMode
    title: string
    subtitle?: string
    unread: boolean
    /** False while a web overlay is up: the bar stays put but stops taking taps. */
    interactive: boolean
    /** `assistant`: working — the capsule shows the status (`subtitle`) instead of the name. */
    busy?: boolean
    /** `header`: what the row holds. */
    header?: NativeTopBarHeader
    /** `back`: buttons on the trailing edge; a tap comes back as `action:<id>`. */
    actions?: NativeTopBarHeader['actions']
  }): Promise<void>
  addListener(eventName: 'tabSelected', listener: (event: { tab: string }) => void): Promise<PluginListenerHandle>
  addListener(eventName: 'layout', listener: (event: { tabBarInset: number }) => void): Promise<PluginListenerHandle>
  addListener(
    eventName: 'topBarAction',
    listener: (event: { action: NativeTopBarAction }) => void,
  ): Promise<PluginListenerHandle>
  /** The navigation bar's height, sent when it changes while showing (iOS). */
  addListener(eventName: 'topBarLayout', listener: (event: { height: number }) => void): Promise<PluginListenerHandle>
  /**
   * Project → workspace picker as a system sheet. Resolves once the sheet is
   * up; the pick arrives as `contextPicked`, every dismissal as
   * `contextSheetDismissed`.
   */
  presentContextSheet(options: {
    title: string
    emptyText: string
    projects: NativeContextProject[]
    /** The current workspace's machine, when it is another one. */
    activeNodeId?: string
    activeProjectId?: number
    activeWorkspaceId?: number
    activeSpecId?: number
  }): Promise<void>
  addListener(
    eventName: 'contextPicked',
    listener: (event: {
      projectId: number
      workspaceId?: number
      specId?: number
      chatId?: number
      title?: string
      nodeId?: string
    }) => void,
  ): Promise<PluginListenerHandle>
  addListener(eventName: 'contextSheetDismissed', listener: () => void): Promise<PluginListenerHandle>
  /**
   * "New chat" agent picker as a system sheet. The pick arrives as
   * `agentPicked { id }`; `logo` is an imageset name in the iOS asset catalog
   * (see `providerLogoName`).
   */
  presentAgentSheet(options: NativeAgentSheet): Promise<void>
  updateAgentSheet(options: NativeAgentSheet): Promise<void>
  dismissAgentSheet(): Promise<void>
  addListener(eventName: 'agentPicked', listener: (event: { id: string }) => void): Promise<PluginListenerHandle>
  addListener(eventName: 'agentSheetDismissed', listener: () => void): Promise<PluginListenerHandle>
  /**
   * The one native list picker (PickerSheet.swift / PickerSheet.kt). Resolves
   * once the sheet is gone: the picked row's id, or null when it was dismissed
   * without a pick. Use {@link pickNative} rather than calling this directly.
   */
  presentPickerSheet(options: NativePickerOptions): Promise<{ id: string | null }>
  /** Read-only stats (context window, subscription quotas) as a system sheet. */
  presentInfoSheet(options: { title: string; caption?: string; sections: NativeInfoSection[] }): Promise<void>
  /**
   * Live inbox as a system sheet. Controls come back as `inboxAction`; keep
   * it current with `updateInboxSheet` until `inboxSheetDismissed`.
   */
  presentInboxSheet(options: { labels: NativeInboxLabels; state: NativeInboxState }): Promise<void>
  updateInboxSheet(options: { state: NativeInboxState }): Promise<void>
  dismissInboxSheet(): Promise<void>
  addListener(
    eventName: 'inboxAction',
    listener: (event: {
      action: 'open' | 'archive' | 'markAllRead' | 'filter' | 'loadMore'
      id?: number
      filter?: string
    }) => void,
  ): Promise<PluginListenerHandle>
  addListener(eventName: 'inboxSheetDismissed', listener: () => void): Promise<PluginListenerHandle>
  /** The optional popover anchor is relative to the WebView's visible bounds. */
  shareText(options: { text: string; x?: number; y?: number }): Promise<void>
  /**
   * The finger is on a message: if it stays, the system context menu lifts
   * `rect` (CSS pixels, as on screen) off the page with these actions. Resolves
   * with the picked one, or null once it is clear there is none. iOS only, see
   * {@link NativeShellFeatures.messageMenu}.
   */
  armMessageMenu(options: {
    x: number
    y: number
    width: number
    height: number
    radius: number
    items: { id: string; title: string; symbol?: string }[]
  }): Promise<{ id: string | null }>
  /** The finger lifted or moved on. A menu already open stays. */
  disarmMessageMenu(): Promise<void>
  /** For a copy the page did not get a tap for (WebKit refuses `navigator.clipboard` then). */
  copyText(options: { text: string }): Promise<void>
  /** System alert with one text field. `value` is null on cancel or empty input. */
  promptText(options: {
    title: string
    message?: string
    placeholder: string
    confirmLabel: string
    cancelLabel: string
  }): Promise<{ value: string | null }>
  /**
   * Light / dark for the native bars and sheets, following the app theme, not
   * the OS. `system: true` means the app theme is "System": iOS then drops its
   * override so the OS (and the web view's `prefers-color-scheme`) stay live.
   */
  setAppearance(options: { dark: boolean; system?: boolean }): Promise<void>
}

export interface NativeInfoSection {
  header?: string
  value?: string
  /** 0…1 */
  progress?: number
  tone?: 'normal' | 'warn' | 'error'
  /** Bar fill level; falls back to `tone` when omitted (and on older app builds). */
  barTone?: 'ok' | 'warn' | 'error'
  footer?: string
  rows?: { label: string; value?: string; detail?: string; color?: string; indent?: boolean }[]
}

export interface NativeInboxLabels {
  title: string
  filters: { id: string; label: string }[]
  markAllRead: string
  empty: string
  loading: string
  loadMore: string
}

export interface NativeInboxState {
  filter: string
  items: {
    id: number
    title: string
    body?: string
    time: string
    symbol: string
    action: boolean
    unread: boolean
    /** Offer swipe-to-dismiss (sent back as `archive`). Absent means yes. */
    dismissible?: boolean
  }[]
  loading: boolean
  loadingMore: boolean
  hasMore: boolean
  unreadCount: number
}

export type NativeTopBarMode = 'hidden' | 'context' | 'back' | 'assistant' | 'header'
/** `segment:<id>`, `menu:<id>`, `action:<id>` and `footer:<id>` come from a `header` bar's contents. */
export type NativeTopBarAction =
  | 'context'
  | 'inbox'
  | 'back'
  | 'assistantProfile'
  | `search:${string}`
  | `segment:${string}`
  | `menu:${string}`
  | `action:${string}`
  | `footer:${string}`

export interface NativeTopBarFooterAction {
  id: string
  label: string
  symbol?: string
  badge?: string
  muted?: boolean
}

export interface NativeTopBarFooter {
  caption?: string
  actions: NativeTopBarFooterAction[]
}

/**
 * A list screen's one top row (`header` mode — see {@link hasNativeHeaderBar}):
 * context or a segmented switch leading; a pull-down menu (sections, submenus,
 * ticks), the page's actions (SF Symbol names) and the bell trailing.
 */
export interface NativeTopBarHeader {
  /** A pushed Spec page: back on the leading edge, no inbox button. */
  back?: boolean
  /** False drops the inbox bell (it lives on the Chats tab only). Default true. */
  bell?: boolean
  leading:
    | { kind: 'context' | 'title'; title: string; subtitle?: string }
    | { kind: 'search'; placeholder: string; query: string }
    | { kind: 'segments'; items: { id: string; title: string }[]; selected: string }
  /** A pull-down (an SF Symbol button); a pick comes back as `menu:<item id>`. */
  menu?: { symbol: string; label: string; nodes: NativeMenuNode[] }
  actions: { id: string; symbol: string; label: string }[]
  /** Floating native segmented switch below a navigation title bar (iOS). */
  accessorySegments?: { items: { id: string; title: string; added?: string; removed?: string }[]; selected: string }
  /** Floating native Liquid Glass bottom action bar (iOS). */
  footer?: NativeTopBarFooter
}

/**
 * A menu choice (`selected` set) or command (no `selected`, never ticked), or a
 * group of them: a titled section (`inline`) or a submenu whose row shows `detail`.
 */
export type NativeMenuNode =
  | { kind: 'item'; id: string; title: string; selected?: boolean }
  | { kind: 'group'; id: string; title: string; inline: boolean; detail?: string; children: NativeMenuNode[] }

export const NativeShell = registerPlugin<NativeShellPlugin>('NativeShell')

/**
 * True when the packaged app draws the tab bar and top bar natively — iOS and
 * Android both do.
 *
 * Gated on the plugin being present rather than on the platform: the native
 * shells ship on their own cadence (App Store and Play review), so a build of
 * the web bundle can meet an older shell that has no `NativeShell` in it, and
 * must then fall back to the web bars.
 */
export function hasNativeTabBar(): boolean {
  return isNativeApp() && Capacitor.isPluginAvailable('NativeShell')
}

/**
 * A list picker as the system sheet, so it drags, snaps and springs like
 * every other sheet in the OS rather than like the web `MobileSheet`.
 * Resolves the picked id (null: dismissed). Rejects when there is no native
 * sheet — a browser, or a shell older than `presentPickerSheet` — and the
 * caller then opens its web sheet instead.
 */
export async function pickNative(options: NativePickerOptions): Promise<string | null> {
  if (!hasNativeTabBar()) throw new Error('No native shell')
  const { id } = await NativeShell.presentPickerSheet(options)
  return id
}

/**
 * True when the native top bar takes real space out of the web view instead of
 * floating over it — which is what the Android shell does.
 *
 * iOS floats its navigation bar and grows `env(safe-area-inset-top)` to match,
 * so content pads itself by that inset. Android has no equivalent hook, so its
 * shell moves the web view down instead; the space is already gone by the time
 * the page is laid out, and padding again would double it.
 */
export function nativeTopBarTakesSpace(): boolean {
  return hasNativeTabBar() && nativePlatform() === 'android'
}

/**
 * True when the assistant tab's header is the native bar (`assistant` mode) —
 * a real Liquid Glass capsule on iOS 26. Only the iOS shell has that mode; the
 * Android shell would reject it, so there the page keeps drawing its own.
 */
export function hasNativeAssistantBar(): boolean {
  return hasNativeTabBar() && nativePlatform() === 'ios'
}

/**
 * True when list screens' header row is the native bar (`header` mode) — both
 * packaged apps. In a browser the page draws the same row itself (MobileHeader).
 */
export function hasNativeHeaderBar(): boolean {
  return hasNativeTabBar()
}
