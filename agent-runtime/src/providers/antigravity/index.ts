import { defineProvider } from '../../runtime.js'
import type { RuntimeContext } from '../../context.js'
import type { AgentSession, ProviderDescriptor, ProviderInfo, RuntimeProviderFactory, SessionOptions } from '../../types.js'
import { AcpRuntimeSession, buildAcpDescriptor, getAcpAccountUsage, probeAcpModels, type AcpAccountUsage } from '../acp/index.js'
import { createAntigravityAuth, createAntigravityAuthStatus, type AntigravityAuthStatus } from './auth.js'
import { ANTIGRAVITY_CONFIG } from './config.js'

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
    const { models, currentModelId } = ANTIGRAVITY_CONFIG.extractModels(ctx, this.currentModelId)
    this.currentModelId = currentModelId
    return buildAcpDescriptor(
      ANTIGRAVITY_CONFIG,
      { models, currentModelId, currentModeId: this.currentModeId },
      ctx,
    )
  }

  async createSession(params: SessionOptions): Promise<AgentSession> {
    if (params.model) this.currentModelId = params.model
    if (params.mode) this.currentModeId = params.mode
    return new AcpRuntimeSession(params, ANTIGRAVITY_CONFIG, this.ctx)
  }
}

/** Modes known today; an ACP agent may announce others at runtime. */
export type AntigravityMode = 'default' | 'auto_edit' | 'yolo' | (string & {})

/** Antigravity extras that need no session. */
export interface AntigravityNative {
  auth: ReturnType<typeof createAntigravityAuth>
  /** Inspect local Antigravity sign-in state without starting the ACP server. */
  authStatus(): Promise<AntigravityAuthStatus>
  /**
   * Account quota from the agent's `/usage` report; null before the first
   * reading. Fresh only while an Antigravity process is running — reading it
   * never starts one (see `providers/acp/account-usage.ts`).
   */
  accountUsage(options?: { force?: boolean }): Promise<AcpAccountUsage | null>
}

/** Antigravity, driven over ACP (`agy_acp_server`). */
export const antigravity = () =>
  defineProvider<'antigravity', { mode: AntigravityMode; effort: string; native: AntigravityNative }>({
    id: 'antigravity',
    info: AntigravityRuntimeProvider.providerInfo,
    create: (ctx) => new AntigravityRuntimeProvider(ctx),
    native: (ctx) => ({
      auth: createAntigravityAuth(ctx),
      authStatus: createAntigravityAuthStatus(ctx),
      accountUsage: (options) => getAcpAccountUsage(ANTIGRAVITY_CONFIG, options),
    }),
  })
