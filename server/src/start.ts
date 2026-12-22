import { coordinatorInbox } from './services/coordinator/lifecycle.js'
import { configuredWslCli } from './services/cli-path-config.js'
import { refreshLoginShellEnv } from './services/adapter/login-shell-env.js'
import { serve } from '@hono/node-server'
import { getOperonHome } from '../../shared/operon-home.js'
import {
  createServer as httpCreateServer,
  type Server as HttpServer,
  type ServerOptions as HttpServerOptions,
  type RequestListener,
} from 'node:http'
import type { Socket } from 'node:net'
import fs from 'fs'
import path from 'path'
import { SqliteStorage } from './storage/sqlite.js'
import { migrateAssistantMemory } from './services/migrate-assistant.js'
import { migrateInlineAttachmentsOnce } from './services/attachment-migration.js'
import { startCronjobScheduler } from './services/cronjob-scheduler.js'
import { startCliAutoUpdateScheduler } from './services/cli-auto-update.js'
import { createApp } from './app.js'
import { getProviders, warmAllProviders } from './services/ai.js'
import { getEmbeddingConfig } from './services/vector/embeddings.js'
import { SqliteVecStore } from './services/vector/sqlite-vec-store.js'
import { getLocalLLM } from './services/vector/local-llm.js'
import { MemoryService } from './services/memory/index.js'
import { startMemoryMaintenanceScheduler } from './services/memory-maintenance/scheduler.js'
import { startSaasRuntime } from './services/saas-runtime.js'
import { startDirectLink } from './services/direct-link.js'
import { initTelemetry } from './services/analytics/telemetry.js'
import { isApiTokenAuthDisabled, publishApiToken } from './services/api-token.js'
import type { RemoteE2EEMode } from '@shared/e2ee/protocol'
import type { MobilePairingSummary } from './types/mobile.js'
import type { SshPasswordEncryption } from './services/ssh-environments.js'

declare const __ENABLE_MEMORY__: boolean

export interface StartServerOptions {
  dbPath: string
  migrationsDir: string
  port: number
  hostname?: string
  /** Analytics sink (backed by the main-process posthog-node). Omitted in headless/test runs. */
  captureAnalytics?: (event: string, properties: Record<string, unknown>) => void
  /** App version, attached to analytics events for per-release regression attribution. */
  appVersion?: string
  /** Remote clients require E2EE unless an unpackaged developer explicitly opts out. */
  remoteE2eeMode?: RemoteE2EEMode
  sshPasswordEncryption?: SshPasswordEncryption
  /**
   * Set by hosts that can approve a device pairing over a channel no same-user
   * HTTP caller can reach (Electron IPC). Closes the HTTP approve route.
   */
  secureApprovalChannel?: boolean
  /** Host-side echo of a confirmed pairing, for an OS-level notification. */
  onDevicePaired?: (pairing: MobilePairingSummary) => void
}

export interface ServerInstance {
  port: number
  storage: SqliteStorage
  closeOpenArtifacts: () => void
}

interface PublishedServerInfo {
  port: number
  url: string
  pid: number
  updatedAt: string
}

const discoveryFilePath = path.join(getOperonHome(), 'plugin-server.json')

function publishServerInfo(port: number, hostname: string) {
  const host = hostname === '0.0.0.0' ? '127.0.0.1' : hostname
  const payload: PublishedServerInfo = {
    port,
    url: `http://${host}:${port}`,
    pid: process.pid,
    updatedAt: new Date().toISOString(),
  }

  fs.mkdirSync(path.dirname(discoveryFilePath), { recursive: true })
  fs.writeFileSync(discoveryFilePath, JSON.stringify(payload, null, 2))
}

/**
 * One-time tightening of secret-bearing files written 644 by earlier builds
 * (their writers now create them 0600, but only a write fixes an existing
 * file). The db files are handled by SqliteStorage itself.
 */
function tightenLegacyFileModes() {
  for (const p of [
    path.join(getOperonHome(), 'saas.json'),
    path.join(process.env.OPERON_DATA_DIR || path.join(getOperonHome(), 'data'), 'mcp-servers.json'),
  ]) {
    try {
      fs.chmodSync(p, 0o600)
    } catch {
      // absent — nothing to tighten
    }
  }
}

export async function startServer(options: StartServerOptions): Promise<ServerInstance> {
  const { dbPath, migrationsDir, port, hostname = '127.0.0.1', secureApprovalChannel, onDevicePaired } = options

  // One telemetry service for the process: the framework projects agent events into it and
  // cache-monitor reports through it; both reach PostHog via the host's consent-gated sink.
  if (options.captureAnalytics) {
    initTelemetry(options.captureAnalytics, options.appVersion)
  }

  // Agent runtimes identify themselves to the CLIs they drive (codex's app-server
  // handshake reports it as our user agent). They live in a separate package with no
  // handle on the Electron app, so the version reaches them through the environment.
  if (options.appVersion) {
    process.env.OPERON_VERSION = options.appVersion
  }

  await refreshLoginShellEnv()
  tightenLegacyFileModes()
  const storage = new SqliteStorage(dbPath, { migrationsDir })
  try {
    migrateAssistantMemory(storage)
  } catch (error) {
    console.warn('[startup] Assistant memory import will retry on next launch:', error)
  }

  // Pull inline attachment bytes out of old transcripts. Deferred rather than
  // awaited: it only ever runs to completion once, and a transcript it hasn't
  // reached yet still renders from its data URL — so there's no reason to hold
  // the port closed for it.
  setImmediate(() => {
    try {
      migrateInlineAttachmentsOnce(storage.getDatabase(), storage)
    } catch (err) {
      // Never fatal — the pre-migration representation still works.
      console.warn('[attachments] inline migration failed:', err)
    }
  })

  const remoteE2eeMode = options.remoteE2eeMode
    ?? (process.env.OPERON_REMOTE_E2EE === 'off' ? 'off' : 'required')
  const { app, injectWebSocket, scheduledMessages, closeOpenArtifacts } = await createApp({
    storage, remoteE2eeMode, secureApprovalChannel, onDevicePaired,
    sshPasswordEncryption: options.sshPasswordEncryption,
  })

  if (__ENABLE_MEMORY__) {
    try {
      const ec = getEmbeddingConfig()
      if (ec?.enabled) {
        SqliteVecStore.init()
        const llm = getLocalLLM()
        llm.pullModels().catch((err) => {
          console.error('[Startup] Model download failed:', err)
        })
      }
    } catch {
      // vector search optional
    }
    try {
      MemoryService.init(storage.getDatabase())
      console.log('[Startup] MemoryService initialized')
    } catch (err) {
      console.error('[Startup] MemoryService init failed:', err)
    }
  }

  // Start cronjob scheduler
  startCronjobScheduler(storage)
  startCliAutoUpdateScheduler()

  if (__ENABLE_MEMORY__) {
    startMemoryMaintenanceScheduler(storage)
  }

  return new Promise<ServerInstance>((resolve) => {
    // Custom createServer so we hold the exact http.Server instance and can
    // attach clientError handling before the WebSocket wrapper is injected.
    const customCreateServer = (opts: HttpServerOptions, listener?: RequestListener): HttpServer => {
      const srv = httpCreateServer(opts, listener)
      srv.on('clientError', (err: NodeJS.ErrnoException & { rawPacket?: Buffer }, socket: Socket) => {
        // Benign disconnects: the client cancelled an in-flight request (e.g.
        // React Query aborting on unmount/refetch). No rawPacket, nothing to
        // diagnose — skip the noise but still close the socket cleanly.
        const benign = err.code === 'ECONNRESET' || err.code === 'EPIPE' || err.code === 'ECONNABORTED'
        if (!benign) {
          const raw = err.rawPacket ? err.rawPacket.toString('latin1').slice(0, 200) : '(none)'
          console.error(`[http clientError] code=${err.code} msg=${err.message} raw=${JSON.stringify(raw)}`)
        }
        if (!socket.destroyed && socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\n\r\n')
      })
      return srv
    }

    const server = serve(
      {
        fetch: app.fetch,
        port,
        hostname,
        // Codex's Rust `rmcp` HTTP client emits a request Node's strict llhttp
        // parser rejected; the lenient parser accepts it. Safe: we bind 127.0.0.1.
        serverOptions: { insecureHTTPParser: true },
        createServer: customCreateServer as typeof httpCreateServer,
      },
      (info) => {
        // Expose actual port so MCP URL in ai.ts resolves correctly (port may be 0 / dynamic)
        process.env.OPERON_PORT = String(info.port)
        publishServerInfo(info.port, hostname)
        // The discovery file is world-readable on purpose (the port is not a
        // secret); the token goes to ~/.operon/run (0700) for out-of-process
        // local consumers: the standalone tunnel agent and the Chrome-extension
        // native host.
        if (!isApiTokenAuthDisabled()) {
          try {
            publishApiToken()
          } catch (err) {
            console.warn('[auth] failed to publish api token file:', err)
          }
        }
        console.log(`OPERON server running on http://${hostname}:${info.port}`)
        // If the user has already signed in to the SaaS, bring the tunnel up now.
        startSaasRuntime()
        // And, if turned on, the direct listener for paired machines on the tailnet.
        if (process.env.NODE_ENV !== 'test') startDirectLink()
        server.once('close', () => scheduledMessages.stop())
        server.once('close', closeOpenArtifacts)
        coordinatorInbox(storage.coordinators)?.resumeInterrupted()
        resolve({ port: info.port, storage, closeOpenArtifacts })
        // The Electron main window is created after startServer() resolves.
        // Defer provider warm-up to the next event-loop turn so model discovery
        // cannot extend the startup logo or delay the first window.
        if (process.env.NODE_ENV !== 'test') {
          setImmediate(() => {
            const availableProviderIds = getProviders()
              // Warming a WSL provider would start its distribution at login.
              .filter((provider) => provider.available && !configuredWslCli(provider.id))
              .map((provider) => provider.id)
            void warmAllProviders(availableProviderIds)
          })
        }
      },
    )
    injectWebSocket(server as any)
  })
}
