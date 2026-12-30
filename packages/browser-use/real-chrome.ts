/**
 * One tab of a real headless Chrome behind the real backend and SDK. Tests only.
 *
 * The chain is SDK -> IabBackend -> this driver -> Chrome; production has an
 * Electron webview in the last place and nothing else is different.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { acquireChromeE2eLock, releaseChromeE2eLock } from './chrome-e2e-lock.ts'
import { IabBackend, type CdpDriver, type CdpEvent } from './IabBackend.ts'
import { setupBrowserRuntime, type Browser, type Tab } from './sdk/index.ts'
import { BUILD_FLAVOR_ENV } from './wire.ts'

export const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const FLAVOR = 'operon-real-chrome'

export interface RealChrome {
  tab: Tab
  browser: Browser
  /** Where the pages are, once as 127.0.0.1 and once as localhost: two sites. */
  origin: string
  otherOrigin: string
  /** Evaluate in the page without going through the SDK. */
  evaluate<T>(expression: string): Promise<T>
  close(): Promise<void>
}

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

async function poll<T>(what: string, read: () => Promise<T | undefined> | T | undefined): Promise<T> {
  for (let i = 0; i < 100; i += 1) {
    try {
      const value = await read()
      if (value !== undefined) return value
    } catch {
      /* Not up yet. */
    }
    await delay(100)
  }
  throw new Error(`headless Chrome: ${what} did not appear`)
}

/** `page(path, origins)` returns the HTML of each path. */
export async function openRealChrome(
  page: (path: string, origins: { origin: string; otherOrigin: string }) => string,
): Promise<RealChrome> {
  await acquireChromeE2eLock()
  const userDir = fs.mkdtempSync(path.join(os.tmpdir(), 'real-chrome-'))
  const socketDir = fs.mkdtempSync(path.join(os.tmpdir(), 'real-chrome-sockets-'))
  let chrome: ChildProcess | undefined
  let ws: WebSocket | undefined
  let server: http.Server | undefined
  let backend: IabBackend | undefined
  const close = async (): Promise<void> => {
    ws?.close()
    await backend?.close().catch(() => {})
    chrome?.kill('SIGKILL')
    server?.closeAllConnections()
    server?.close()
    fs.rmSync(userDir, { recursive: true, force: true, maxRetries: 5 })
    fs.rmSync(socketDir, { recursive: true, force: true })
    releaseChromeE2eLock()
  }
  try {
    chrome = spawn(
      CHROME,
      [
        '--headless=new',
        '--remote-debugging-port=0',
        `--user-data-dir=${userDir}`,
        '--site-per-process',
        '--window-size=1000,800',
        '--no-first-run',
        '--no-default-browser-check',
        'about:blank',
      ],
      { stdio: 'ignore' },
    )
    const port = await poll(
      'its port',
      () => Number(fs.readFileSync(path.join(userDir, 'DevToolsActivePort'), 'utf8').split('\n')[0]) || undefined,
    )
    const debuggerUrl = await poll('a page', async () => {
      const list = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()) as Array<{
        type: string
        webSocketDebuggerUrl: string
      }>
      return list.find((target) => target.type === 'page')?.webSocketDebuggerUrl
    })

    const socket = new WebSocket(debuggerUrl)
    ws = socket
    await new Promise<void>((resolve, reject) => {
      socket.onopen = () => resolve()
      socket.onerror = () => reject(new Error('cannot connect to CDP'))
    })
    let nextId = 0
    const pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>()
    const listeners = new Set<(event: CdpEvent) => void>()
    socket.onmessage = ({ data }) => {
      const message = JSON.parse(String(data)) as {
        id?: number
        error?: { message: string }
        result?: unknown
        method?: string
        params?: unknown
        sessionId?: string
      }
      if (message.id == null) {
        const source = { tabId: 1, ...(message.sessionId != null ? { sessionId: message.sessionId } : {}) }
        for (const listener of listeners) listener({ source, method: message.method ?? '', params: message.params })
        return
      }
      const call = pending.get(message.id)
      pending.delete(message.id)
      if (message.error != null) call?.reject(new Error(message.error.message))
      else call?.resolve(message.result)
    }
    const cdp = (method: string, params: unknown = {}, sessionId?: string) =>
      new Promise<unknown>((resolve, reject) => {
        const id = ++nextId
        pending.set(id, { resolve, reject })
        socket.send(JSON.stringify({ id, method, params, ...(sessionId != null ? { sessionId } : {}) }))
      })

    const origins = { origin: '', otherOrigin: '' }
    server = http.createServer((request, response) => {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      response.end(page(request.url ?? '/', origins))
    })
    const listening = server
    await new Promise<void>((resolve) => listening.listen(0, () => resolve()))
    const { port: pagePort } = server.address() as net.AddressInfo
    origins.origin = `http://127.0.0.1:${pagePort}`
    origins.otherOrigin = `http://localhost:${pagePort}`

    const info = { id: 1, title: '', url: 'about:blank', active: true }
    const driver: CdpDriver = {
      onCdpEvent: (listener) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
      attach: async () => {},
      detach: async () => {},
      listTabs: async () => [info],
      createTab: async () => info,
      closeTab: async () => {},
      sendCommand: async (_tabId, method, params, sessionId) => await cdp(method, params, sessionId),
    }
    backend = new IabBackend({ driver, socketDir, buildFlavor: FLAVOR })
    await backend.listen()

    ;(globalThis as Record<string, unknown>).nodeRepl = {
      nativePipe: {
        createConnection: (socketPath: string) =>
          new Promise((resolve, reject) => {
            const connection = net.createConnection(socketPath)
            connection.once('connect', () => resolve(connection))
            connection.once('error', reject)
          }),
      },
      requestMeta: { 'x-codex-turn-metadata': { session_id: 'REAL-CHROME', turn_id: 'T1' } },
      env: { [BUILD_FLAVOR_ENV]: FLAVOR },
      config: {
        readRequirements: async () => ({ requirements: { network: { enabled: true } } }),
        read: async () => ({}),
        readToml: async () => ({ approval_mode: 'never_ask' }),
        writeToml: async () => {},
      },
      createElicitation: async () => ({ action: 'accept' }),
    }
    const agent = await setupBrowserRuntime({ globals: {}, socketDir })
    const browser = await agent.browsers.get('iab')
    const tab = await browser.tabs.new()
    return {
      tab,
      browser,
      ...origins,
      evaluate: async <T>(expression: string): Promise<T> =>
        (
          (await cdp('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })) as {
            result: { value: T }
          }
        ).result.value,
      close,
    }
  } catch (error) {
    await close()
    throw error
  }
}
