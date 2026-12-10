import { defineProvider } from '../../runtime.js'
import type { RuntimeContext } from '../../context.js'
import type { AgentSession, ProviderDescriptor, ProviderInfo, RuntimeProviderFactory, SessionOptions } from '../../types.js'
import { AcpRuntimeSession, buildAcpDescriptor, probeAcpModels } from '../acp/index.js'
import { GROK_CONFIG } from './config.js'
import type { AcpAccountUsage } from '../antigravity/usage.js'
import { createGrokUsage } from './usage.js'

export class GrokRuntimeProvider implements RuntimeProviderFactory {
  static readonly providerInfo: ProviderInfo = {
    id: 'grok',
    label: 'Grok',
    logo: 'grok',
  }

  readonly providerInfo = GrokRuntimeProvider.providerInfo

  constructor(private readonly ctx: RuntimeContext) {}

  private currentModelId = GROK_CONFIG.defaultModelId
  private currentModeId = GROK_CONFIG.defaultModeId

  async getDescriptor(): Promise<ProviderDescriptor> {
    const ctx = await probeAcpModels(this.ctx, GROK_CONFIG)
    const { models, currentModelId } = GROK_CONFIG.extractModels(ctx, this.currentModelId)
    this.currentModelId = currentModelId
    return buildAcpDescriptor(
      GROK_CONFIG,
      { models, currentModelId, currentModeId: this.currentModeId },
      ctx,
    )
  }

  async createSession(params: SessionOptions): Promise<AgentSession> {
    if (params.model) this.currentModelId = params.model
    if (params.mode) this.currentModeId = params.mode
    return new AcpRuntimeSession(params, GROK_CONFIG, this.ctx)
  }
}

/** Modes known today; an ACP agent may announce others at runtime. */
export type GrokMode = 'default' | 'auto' | 'plan' | 'bypassPermissions' | (string & {})

/** Grok extras that need no session. */
export interface GrokNative {
  /**
   * Account quota from the agent's `x.ai/billing`; null when there is none to
   * show. Re-read only while a Grok process is running (see ./usage.ts).
   */
  accountUsage(options?: { force?: boolean }): Promise<AcpAccountUsage | null>
}

/** Grok, driven over ACP. */
export const grok = () =>
  defineProvider<'grok', { mode: GrokMode; effort: string; native: GrokNative }>({
    id: 'grok',
    info: GrokRuntimeProvider.providerInfo,
    create: (ctx) => new GrokRuntimeProvider(ctx),
    native: (ctx) => {
      const usage = createGrokUsage(ctx)
      return { accountUsage: (options) => usage.read(options) }
    },
  })
