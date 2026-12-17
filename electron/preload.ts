import { contextBridge, ipcRenderer } from 'electron'
import type { OpenInIdeRequest, OpenInIdeResult } from '../src/types/open-in-ide.ts'
import type { OpenWithApp, OpenWithRequest, OpenWithResult } from '../src/types/open-with.ts'
import type { LocalServerProbe } from '../src/types/local-server.ts'
import type { MobilePairingSummary } from '../src/types/mobile.ts'
import type { DesktopNotification, TrayCommand } from '../src/types/tray.ts'
import type { AppCsp } from '../shared/mcp-apps.ts'

contextBridge.exposeInMainWorld('electronAPI', {
  // Server port discovery (needed to bootstrap HTTP client)
  getServerPort: () => ipcRenderer.invoke('server:get-port'),

  // Startup api token for the local server; null when auth is disabled.
  getServerToken: () => ipcRenderer.invoke('server:get-token'),

  readRemoteAttachment: (url: string, kind: 'image' | 'text') =>
    ipcRenderer.invoke('attachment:read-remote', url, kind),

  onAppEscape: (callback: () => void) => {
    const listener = () => callback()
    ipcRenderer.send('app-frame:fullscreen', true)
    ipcRenderer.on('app-frame:escape', listener)
    return () => {
      ipcRenderer.removeListener('app-frame:escape', listener)
      ipcRenderer.send('app-frame:fullscreen', false)
    }
  },
  onAppLink: (callback: (url: string) => void) => {
    let live = true
    const take = async () => {
      const url = await ipcRenderer.invoke('app-link:take')
      if (live && typeof url === 'string') callback(url)
    }
    ipcRenderer.on('app-link:available', take)
    void take()
    return () => {
      live = false
      ipcRenderer.removeListener('app-link:available', take)
    }
  },

  // Native folder picker dialog (cannot migrate to HTTP)
  selectFolder: () => ipcRenderer.invoke('fs:select-folder'),

  // Open in IDE (Electron only)
  openInIde: (payload: OpenInIdeRequest): Promise<OpenInIdeResult> =>
    ipcRenderer.invoke('system:open-in-ide', payload),

  // "Open with…" — list installed editors/terminals + open the target in one
  listOpenWith: (): Promise<OpenWithApp[]> =>
    ipcRenderer.invoke('system:list-open-with'),
  openWith: (payload: OpenWithRequest): Promise<OpenWithResult> =>
    ipcRenderer.invoke('system:open-with', payload),

  // Probe known local ports (from browsing history) for liveness + title
  probeLocalServers: (ports: number[]): Promise<LocalServerProbe[]> =>
    ipcRenderer.invoke('system:probe-local-servers', ports),

  // Open external URL in system browser
  openExternal: (url: string) => ipcRenderer.invoke('system:open-external', url),

  // Analytics: report consent + distinct_id to the main process, which holds its
  // own events until it hears this (see captureNodeEvent in main.ts).
  syncAnalyticsId: (distinctId: string, optedOut: boolean) =>
    ipcRenderer.invoke('analytics:sync-id', distinctId, optedOut),

  // Appearance: the app's Light / Dark / System choice, for what the OS draws.
  setThemeSource: (source: 'light' | 'dark' | 'system') => ipcRenderer.invoke('theme:set-source', source),

  // Logging
  getLogging: () => ipcRenderer.invoke('logging:get') as Promise<{ enabled: boolean; path: string }>,
  setLogging: (enabled: boolean) => ipcRenderer.invoke('logging:set', enabled),
  revealLogFile: () => ipcRenderer.invoke('logging:reveal'),
  readLogTail: () => ipcRenderer.invoke('logging:read-tail') as Promise<string>,

  // Auto-updater
  checkForUpdate: () => ipcRenderer.invoke('updater:check'),
  installUpdate: () => ipcRenderer.invoke('updater:install'),
  onUpdateStatus: (callback: (status: unknown) => void) => {
    const listener = (_event: unknown, status: unknown) => callback(status)
    ipcRenderer.on('updater:status', listener)
    return () => ipcRenderer.removeListener('updater:status', listener)
  },

  // Menu-bar (tray) clicks. takePendingTrayCommand collects one that was
  // clicked while the window was still loading, before anyone was listening.
  onTrayCommand: (callback: (command: TrayCommand) => void) => {
    const listener = (_event: unknown, command: TrayCommand) => callback(command)
    ipcRenderer.on('tray:command', listener)
    return () => ipcRenderer.removeListener('tray:command', listener)
  },
  takePendingTrayCommand: () => ipcRenderer.invoke('tray:take-pending-command') as Promise<TrayCommand | null>,

  // Device-pairing approval. Routed over IPC rather than the local HTTP server
  // on purpose: approving a device mints a persistent, internet-reachable
  // credential, and the api-token gate does not stop a same-user process.
  approveRemotePairing: (pairingId: string): Promise<MobilePairingSummary> =>
    ipcRenderer.invoke('e2ee:approve-pairing', pairingId),

  // Notifications
  showNotification: (payload: DesktopNotification) =>
    ipcRenderer.invoke('notification:show', payload),
  isWindowFocused: () => ipcRenderer.invoke('notification:is-focused') as Promise<boolean>,

  // Annotation editor: a single persistent frameless child window the renderer
  // drives (position + reveal / hide) so it never flashes at creation.
  annotationEditor: {
    show: (bounds: { x: number; y: number; width: number; height: number }) =>
      ipcRenderer.invoke('annotation-editor:show', bounds),
    hide: () => ipcRenderer.invoke('annotation-editor:hide'),
  },

  // Browser toolbar helpers (screenshot → clipboard, clear cookies/cache) +
  // Browser Use tab registration (maps our instanceId → guest webContents so the
  // IAB backend can drive it over CDP; see electron/browser-use-driver.ts).
  browser: {
    screenshotToClipboard: (dataUrl: string): Promise<boolean> =>
      ipcRenderer.invoke('browser:screenshot-to-clipboard', dataUrl),
    clearData: (partition: string, kinds: Array<'cookies' | 'cache'>): Promise<void> =>
      ipcRenderer.invoke('browser:clear-data', partition, kinds),
    registerTab: (instanceId: string, webContentsId: number, owner?: string): Promise<void> =>
      ipcRenderer.invoke('browser:register-tab', instanceId, webContentsId, owner),
    unregisterTab: (instanceId: string): Promise<void> =>
      ipcRenderer.invoke('browser:unregister-tab', instanceId),
    // Browser Use: main asks the renderer to open/close browser tabs (the tabs
    // store lives here, not in main). Reply on the same id.
    onRequest: (
      handler: (req: { id: number; action: string; payload: unknown }) => void
    ): (() => void) => {
      const listener = (_e: unknown, req: { id: number; action: string; payload: unknown }) =>
        handler(req)
      ipcRenderer.on('browser-use:request', listener)
      return () => ipcRenderer.removeListener('browser-use:request', listener)
    },
    respond: (res: { id: number; ok: boolean; result?: unknown; error?: string }): void => {
      ipcRenderer.send('browser-use:response', res)
    },
  },

  // Isolated MCP App <webview> sandbox + CDP target registration (`mcpapps` backend).
  mcpApp: {
    registerDocument: (payload: {
      appId?: string
      html: string
      csp?: AppCsp
    }): Promise<{ docId: string; partition: string; hostUrl: string; contentOrigin: string }> =>
      ipcRenderer.invoke('mcp-app:register-document', payload),
    unregisterDocument: (docId: string): Promise<void> =>
      ipcRenderer.invoke('mcp-app:unregister-document', docId),
    registerTab: (
      instanceId: string,
      webContentsId: number,
      meta: { owner?: string; appId?: string; title?: string; url?: string },
    ): Promise<void> => ipcRenderer.invoke('mcp-app:register-tab', instanceId, webContentsId, meta),
    unregisterTab: (instanceId: string): Promise<void> =>
      ipcRenderer.invoke('mcp-app:unregister-tab', instanceId),
    onControlRequest: (
      handler: (req: { id: number; action: string; payload: unknown }) => void,
    ): (() => void) => {
      const listener = (_e: unknown, req: { id: number; action: string; payload: unknown }) =>
        handler(req)
      ipcRenderer.on('mcp-app:control-request', listener)
      return () => ipcRenderer.removeListener('mcp-app:control-request', listener)
    },
    respondControl: (res: { id: number; ok: boolean; result?: unknown; error?: string }): void => {
      ipcRenderer.send('mcp-app:control-response', res)
    },
  },
})
