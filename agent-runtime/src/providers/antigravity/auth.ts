import { homedir } from 'node:os'
import type { InitializeResponse } from '@agentclientprotocol/sdk/unstable'
import type { RuntimeContext } from '../../context.js'
import { ACP_PROTOCOL_VERSION, AcpConnection } from '../acp/connection.js'
import { retireAcpConnections } from '../acp/connection-registry.js'
import { isAuthRequired } from '../acp/session.js'
import { ANTIGRAVITY_CONFIG as config } from './config.js'

const GOOGLE_OAUTH_METHOD_ID = 'oauth-personal'

export type AntigravityAuthAction = 'login' | 'logout' | 'switch'

export interface AntigravityAuthStatus {
  signedIn: boolean
}

/** Browser sign-in included. */
const ACCOUNT_TIMEOUT_MS = 600_000
const STATUS_TIMEOUT_MS = 30_000

/** Run one exchange on an agent process of its own, then take the process down. */
async function withAgent<T>(
  ctx: RuntimeContext,
  timeoutMs: number,
  run: (agent: AcpConnection['agent'], init: InitializeResponse) => Promise<T>,
): Promise<T> {
  const command = ctx.resolveBinary(config.cliId)
  if (!command) throw new Error('Install the Antigravity CLI (agy) first, or set its path.')
  const connection = new AcpConnection({
    providerId: config.providerId,
    command,
    args: config.agentArgs,
    cwd: homedir(),
    env: config.patchEnv ? await config.patchEnv(ctx.env()) : ctx.env(),
    callbacks: {},
  })
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const exchange = async () =>
      run(
        connection.agent,
        await connection.agent.request('initialize', { protocolVersion: ACP_PROTOCOL_VERSION, clientCapabilities: {} }),
      )
    return await Promise.race([
      exchange(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Antigravity account request timed out.')), timeoutMs)
      }),
    ])
  } finally {
    clearTimeout(timer)
    await connection.dispose()
  }
}

/**
 * Whether the agent has a usable sign-in, asked of the agent itself.
 *
 * `session/list` needs a sign-in but creates nothing: signed out it answers
 * ACP's `auth_required` at once, without opening a login page. Where the
 * credentials live (Keychain, file, environment) stays the agent's business.
 */
export function createAntigravityAuthStatus(ctx: RuntimeContext) {
  return (): Promise<AntigravityAuthStatus> =>
    withAgent(ctx, STATUS_TIMEOUT_MS, async (agent) => {
      try {
        await agent.request('session/list', {})
        return { signedIn: true }
      } catch (error) {
        if (isAuthRequired(error)) return { signedIn: false }
        throw error
      }
    })
}

/**
 * Sign in and out through the agent. The sign-in is the `agy` CLI's own, so
 * either one also applies to `agy` in a terminal.
 */
export function createAntigravityAuth(ctx: RuntimeContext, onAccountChanged: () => void = () => {}) {
  function accountChanged() {
    retireAcpConnections(config.providerId)
    onAccountChanged()
  }

  let changing = false
  return async (action: AntigravityAuthAction, methodId = GOOGLE_OAUTH_METHOD_ID): Promise<void> => {
    if (changing) throw new Error('An Antigravity account operation is in progress.')
    changing = true
    try {
      await withAgent(ctx, ACCOUNT_TIMEOUT_MS, async (agent, init) => {
        if (action !== 'logout' && !init.authMethods?.some((method) => method.id === methodId)) {
          throw new Error('This sign-in method is unavailable in the installed Antigravity CLI.')
        }
        if (action !== 'login') {
          if (init.agentCapabilities?.auth?.logout == null)
            throw new Error('The installed Antigravity CLI does not support signing out.')
          await agent.request('logout', {})
          accountChanged()
        }
        if (action !== 'logout') {
          try {
            await agent.request('authenticate', { methodId })
          } catch (error) {
            if (action !== 'switch') throw error
            throw new Error(`Signed out. Sign-in failed: ${error instanceof Error ? error.message : String(error)}`)
          }
          accountChanged()
        }
      })
    } finally {
      changing = false
    }
  }
}
