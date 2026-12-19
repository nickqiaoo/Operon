/**
 * Account-scoped Codex rate limits, independent of any conversation.
 *
 * The mirror of `providers/claude/usage-probe.ts`, and it exists for the same
 * reason: the quota belongs to the signed-in account, so the UI wants it
 * whether or not a Codex chat happens to be open.
 *
 * Where Claude needs a dedicated process, Codex does not. `account/rateLimits/read`
 * is a plain request on the thread-multiplexed app-server, so this reuses a
 * connection some conversation already opened, or opens that same shared
 * connection before the first conversation.
 */

import type { RuntimeContext } from '../../context.js'
import { createRuntimeLogger } from '../../logger.js'
import type { AppServerLease } from './sdk/client-registry.js'
import type { AccountRateLimitsReadResult } from './sdk/protocol/index.js'

import { quotaKey } from '../quota-key.js'
import { codexAccounts, type CodexIdentity } from './accounts.js'

const logger = createRuntimeLogger('codex-usage')

/**
 * The probe's lease on the shared connection, held as long as the runtime lives
 * once taken, rather than acquired and released per read: releasing the last
 * lease disposes the server, so a per-read lease would spawn and kill a process
 * on every poll. Disposed with the runtime (`RuntimeContext.disposeShared`).
 */
class CodexUsageProbe {
  private lease: AppServerLease | null = null

  constructor(private readonly ctx: RuntimeContext) {}

  private generation = -1
  client(): AppServerLease['client'] | undefined {
    const accounts = codexAccounts(this.ctx)
    if (this.generation !== accounts.generation) this.dispose()
    this.generation = accounts.generation
    if (!this.lease) {
      const codexPath = this.ctx.resolveBinary('codex')
      if (!codexPath) {
        logger.info('Codex CLI not available, skipping usage probe')
        return undefined
      }
      this.lease = accounts.acquire({ codexPath, env: this.ctx.env() })
      logger.info('Usage probe connection opened')
    }

    return this.lease.client
  }

  dispose(): void {
    const lease = this.lease
    this.lease = null
    lease?.release()
  }
}

/**
 * Every rate-limit bucket on the account, or null when Codex cannot answer
 * (no CLI, signed out, or the read failed — the caller shows nothing either way).
 *
 * `maxAgeMs` is how stale a cached read may be. The default suits polling; a
 * manual refresh passes 0, because a user who presses the button has just been
 * told a number they do not believe, and serving them the cached copy of that
 * same number is the one answer the press cannot mean.
 */
export async function getCodexAccountUsage(
  ctx: RuntimeContext,
  maxAgeMs?: number,
): Promise<AccountRateLimitsReadResult | null> {
  const client = ctx.shared('codex:usage-probe', () => new CodexUsageProbe(ctx)).client()
  if (!client) return null

  try {
    const generation = codexAccounts(ctx).generation
    const limits = await client.readRateLimits(maxAgeMs)
    if (!limits) return null
    // Ask the same app-server, without enumerating or refreshing other logins.
    // Older CLIs may return limits but no workspace identity.
    const identity = await client.request<CodexIdentity>('account/read', {}, 2_000).catch(() => null)
    if (generation !== codexAccounts(ctx).generation) return null
    const user = identity?.userId?.trim() || identity?.account?.email?.trim().toLowerCase()
    const workspace = identity?.workspaceRouting?.chatgptAccountId?.trim()
    return user && workspace ? { ...limits, quotaKey: quotaKey('codex', user, workspace) } : limits
  } catch (error) {
    logger.info(`usage read failed: ${error instanceof Error ? error.message : String(error)}`)
    return null
  }
}
