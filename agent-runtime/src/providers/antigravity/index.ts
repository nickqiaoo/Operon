import { defineProvider } from '../../runtime.js'
import type { RuntimeContext } from '../../context.js'
import type { AgentSession, ProviderDescriptor, ProviderInfo, RuntimeProviderFactory, SessionOptions } from '../../types.js'
import { AcpRuntimeSession, buildAcpDescriptor, probeAcpModels } from '../acp/index.js'
import { clearAcpModelProbe } from '../acp/discovery.js'
import { createAntigravityAuth, createAntigravityAuthStatus, type AntigravityAuthStatus } from './auth.js'
import { ANTIGRAVITY_CONFIG } from './config.js'
import { createAntigravityUsage, type AcpAccountUsage } from './usage.js'

export class AntigravityRuntimeProvider implements RuntimeProviderFactory {
  static readonly providerInfo: ProviderInfo = {
    id: 'antigravity',
    label: 'Antigravity',
    logo: 'antigravity',
  }

  readonly providerInfo = AntigravityRuntimeProvider.providerInfo

  constructor(private readonly ctx: RuntimeContext) {}

  private currentModelId = ANTIGRAVITY_CONFIG.defaultModelId
  private currentModeId = ANTIGRAVITY_CONFIG.defaultModeId

  async getDescriptor(): Promise<ProviderDescriptor> {
    const ctx = await probeAcpModels(this.ctx, ANTIGRAVITY_CONFIG)
    const discovery = ANTIGRAVITY_CONFIG.extractModels(ctx, this.currentModelId)
    this.currentModelId = discovery.currentModelId
    return buildAcpDescriptor(
      ANTIGRAVITY_CONFIG,
      { ...discovery, currentModeId: this.currentModeId },
      ctx,
    )
  }

  async createSession(params: SessionOptions): Promise<AgentSession> {
    if (params.model) this.currentModelId = params.model
    // A session's local bypass must never become the provider-wide fallback.
    if (params.mode && params.mode !== ANTIGRAVITY_CONFIG.hostBypassMode?.id) this.currentModeId = params.mode
    return new AcpRuntimeSession(params, ANTIGRAVITY_CONFIG, this.ctx)
  }
}

/** Modes known today; an ACP agent may announce others at runtime. */
export type AntigravityMode = 'default' | 'accept-edits' | 'auto' | 'plan' | 'bypassPermissions' | (string & {})

/** Antigravity extras that need no session. */
export interface AntigravityNative {
  auth: ReturnType<typeof createAntigravityAuth>
  /** Whether the agent is signed in, asked of a short-lived agent process. */
  authStatus(): Promise<AntigravityAuthStatus>
  /**
   * Account quota from `agy usage`. Returns null when unavailable by design
   * (e.g. signed out), and rejects on transient failures without a cached reading.
   */
  accountUsage(options?: { force?: boolean }): Promise<AcpAccountUsage | null>
}

/** Antigravity, driven over ACP (`agy acp`). */
export const antigravity = () =>
  defineProvider<'antigravity', { mode: AntigravityMode; effort: string; native: AntigravityNative }>({
    id: 'antigravity',
    info: AntigravityRuntimeProvider.providerInfo,
    create: (ctx) => new AntigravityRuntimeProvider(ctx),
    native: (ctx) => {
      const usage = createAntigravityUsage(ctx)
      return {
        auth: createAntigravityAuth(ctx, () => {
          usage.clear()
          clearAcpModelProbe(ctx, ANTIGRAVITY_CONFIG.providerId)
        }),
        authStatus: createAntigravityAuthStatus(ctx),
        accountUsage: (options) => usage.read(options),
      }
    },
  })
