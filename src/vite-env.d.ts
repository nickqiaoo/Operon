/// <reference types="vite/client" />
/// <reference types="vite-plugin-pwa/client" />

import type { OpenInIdeRequest, OpenInIdeResult } from "@/types/open-in-ide"
import type { OpenWithApp, OpenWithRequest, OpenWithResult } from "@/types/open-with"
import type { LocalServerProbe } from "@/types/local-server"
import type { MobilePairingSummary } from "@/types/mobile"
import type { DesktopNotification, TrayCommand } from "@/types/tray"
import type { AppCsp } from "@shared/mcp-apps"

type UpdateStatus =
  | { event: 'checking' }
  | { event: 'available'; version: string }
  | { event: 'not-available'; manual?: boolean; version?: string }
  | { event: 'progress'; percent: number }
  | { event: 'downloaded'; version: string }
  | { event: 'error'; message: string }

interface ElectronAPI {
  readRemoteAttachment: (url: string, kind: "image" | "text") => Promise<{ mime: string; bytes: ArrayBuffer }>
  getServerPort: () => Promise<number>
  getServerToken: () => Promise<string | null>
  selectFolder: () => Promise<string | null>
  checkForUpdate: () => Promise<unknown>
  installUpdate: () => void
  onUpdateStatus: (callback: (status: UpdateStatus) => void) => () => void
  onTrayCommand?: (callback: (command: TrayCommand) => void) => () => void
  takePendingTrayCommand?: () => Promise<TrayCommand | null>
  openInIde: (payload: OpenInIdeRequest) => Promise<OpenInIdeResult>
  listOpenWith: () => Promise<OpenWithApp[]>
  openWith: (payload: OpenWithRequest) => Promise<OpenWithResult>
  probeLocalServers: (ports: number[]) => Promise<LocalServerProbe[]>
  onAppEscape: (callback: () => void) => () => void
  onAppLink: (callback: (url: string) => void) => () => void
  openExternal: (url: string) => Promise<void>
  syncAnalyticsId: (distinctId: string, optedOut: boolean) => Promise<void>
  getLogging: () => Promise<{ enabled: boolean; path: string }>
  setLogging: (enabled: boolean) => Promise<void>
  setThemeSource?: (source: 'light' | 'dark' | 'system') => Promise<void>
  revealLogFile: () => Promise<void>
  readLogTail: () => Promise<string>
  /** Approve a pending device pairing. IPC-only by design — see electron/main.ts. */
  approveRemotePairing: (pairingId: string) => Promise<MobilePairingSummary>
  showNotification: (payload: DesktopNotification) => Promise<void>
  isWindowFocused: () => Promise<boolean>
  annotationEditor: {
    show: (bounds: { x: number; y: number; width: number; height: number }) => Promise<void>
    hide: () => Promise<void>
  }
  browser: {
    screenshotToClipboard: (dataUrl: string) => Promise<boolean>
    clearData: (partition: string, kinds: Array<'cookies' | 'cache'>) => Promise<void>
    /** Browser Use: map instanceId → guest webContents so the IAB backend can drive it via CDP. */
    registerTab: (instanceId: string, webContentsId: number, owner?: string) => Promise<void>
    unregisterTab: (instanceId: string) => Promise<void>
    /** Browser Use: main asks the renderer to open/close browser tabs (tabs store lives here). */
    onRequest: (
      handler: (req: { id: number; action: string; payload: unknown }) => void
    ) => () => void
    respond: (res: { id: number; ok: boolean; result?: unknown; error?: string }) => void
  }
  mcpApp?: {
    registerDocument: (payload: {
      appId?: string
      html: string
      csp?: AppCsp
    }) => Promise<{ docId: string; partition: string; hostUrl: string; contentOrigin: string }>
    unregisterDocument: (docId: string) => Promise<void>
    registerTab: (
      instanceId: string,
      webContentsId: number,
      meta: { owner?: string; appId?: string; title?: string; url?: string },
    ) => Promise<void>
    unregisterTab: (instanceId: string) => Promise<void>
    onControlRequest: (
      handler: (req: { id: number; action: string; payload: unknown }) => void,
    ) => () => void
    respondControl: (res: { id: number; ok: boolean; result?: unknown; error?: string }) => void
  }
}

declare global {
  // Build target injected by vite `define` (see vite.config.ts). 'web' = browser
  // client talking to the cloud broker; 'electron' = desktop talking to localhost.
  const __APP_TARGET__: 'electron' | 'web'

  // True only in the Capacitor iOS build. Implies `__APP_TARGET__ === 'web'` —
  // the native shell is the web client packaged locally, not a third target.
  // Prefer `isNativeApp()` from `@/lib/native` over reading this directly.
  const __APP_NATIVE__: boolean

  interface ImportMetaEnv {
    /** Cloud broker base URL for the web target, e.g. https://broker.example.com */
    readonly VITE_BROKER_URL?: string
  }

  interface Window {
    electronAPI: ElectronAPI
  }
}

export { }
