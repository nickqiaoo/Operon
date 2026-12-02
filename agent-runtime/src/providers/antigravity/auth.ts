import { execFile } from 'node:child_process'
import { access, readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { RuntimeContext } from '../../context.js'
import { ACP_PROTOCOL_VERSION, AcpConnection } from '../acp/connection.js'
import { retireAcpConnections } from '../acp/connection-registry.js'
import { clearAcpAccountUsage } from '../acp/account-usage.js'
import { ANTIGRAVITY_CONFIG as config } from './config.js'

const execFileAsync = promisify(execFile)

const GOOGLE_OAUTH_METHOD_ID = 'oauth-personal'

export type AntigravityAuthAction = 'login' | 'logout' | 'switch'

export interface AntigravityAuthStatus {
  signedIn: boolean
  authType: string | null
}

function resolveGeminiHome(env: Record<string, string>): string {
  const configured = env.GEMINI_HOME?.trim()
  if (!configured) return join(homedir(), '.gemini')
  if (configured === '~') return homedir()
  if (configured.startsWith('~/') || configured.startsWith('~\\')) {
    return join(homedir(), configured.slice(2))
  }
  return configured
}

async function readConfiguredAuthType(settingsPath: string): Promise<string | null> {
  let raw: string
  try {
    raw = await readFile(settingsPath, 'utf8')
  } catch {
    return null
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') return null
    const auth = (parsed as { auth?: unknown }).auth
    if (!auth || typeof auth !== 'object') return null
    const type = (auth as { type?: unknown }).type
    return typeof type === 'string' && type.trim() ? type.trim() : null
  } catch {
    return null
  }
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath)
    return true
  } catch {
    return false
  }
}

/**
 * Whether macOS Keychain, where the server keeps the token by default, holds
 * one. Without `-w` this looks up metadata only: it never reads the secret, so
 * macOS does not prompt.
 */
async function hasKeychainCredential(): Promise<boolean> {
  if (process.platform !== 'darwin') return false
  try {
    await execFileAsync(
      '/usr/bin/security',
      ['find-generic-password', '-s', 'gemini', '-a', 'antigravity-acp'],
      { timeout: 2000 },
    )
    return true
  } catch {
    return false
  }
}

/**
 * Inspect Antigravity's local sign-in state without spawning `agy_acp_server`.
 *
 * Signed in with Google means `auth.type` is `oauth-personal` in
 * `<GEMINI_HOME>/antigravity-acp/settings.json` (the server writes it on
 * `authenticate` and removes it on `logout`) and a token exists: either
 * `acp_token.json` next to it, or an entry in the macOS Keychain. Only
 * presence is checked; the token itself is never read.
 */
export async function readAntigravityAuthStatus(
  env: Record<string, string>,
  checkKeychain: () => Promise<boolean> = hasKeychainCredential,
): Promise<AntigravityAuthStatus> {
  const acpDir = join(resolveGeminiHome(env), 'antigravity-acp')
  const authType = await readConfiguredAuthType(join(acpDir, 'settings.json'))
  const signedIn = authType === GOOGLE_OAUTH_METHOD_ID
    && (await fileExists(join(acpDir, 'acp_token.json')) || await checkKeychain())
  return { signedIn, authType }
}

export function createAntigravityAuthStatus(ctx: RuntimeContext) {
  return (): Promise<AntigravityAuthStatus> => readAntigravityAuthStatus(ctx.env())
}

export function createAntigravityAuth(ctx: RuntimeContext) {
  function accountChanged() {
    retireAcpConnections(config.providerId)
    clearAcpAccountUsage(config.providerId)
  }

  let changing = false
  return async (action: AntigravityAuthAction, methodId = GOOGLE_OAUTH_METHOD_ID): Promise<void> => {
    const command = ctx.resolveBinary(config.cliId)
    if (!command) throw new Error('Install or configure the Antigravity ACP Server first.')
    if (changing) throw new Error('An Antigravity account operation is in progress.')
    changing = true
    let connection: AcpConnection | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      connection = new AcpConnection({
        providerId: config.providerId, command, args: config.agentArgs, cwd: process.cwd(),
        env: config.patchEnv ? await config.patchEnv(ctx.env()) : ctx.env(), callbacks: {},
      })
      const agent = connection.agent
      const run = async (): Promise<void> => {
        const init = await agent.request('initialize', { protocolVersion: ACP_PROTOCOL_VERSION, clientCapabilities: {} })
        if (action !== 'logout' && !init.authMethods?.some(method => method.id === methodId)) {
          throw new Error('This sign-in method is unavailable on the configured ACP server.')
        }
        if (action !== 'login') {
          if (init.agentCapabilities?.auth?.logout == null) throw new Error('This ACP server does not support signing out.')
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
      }
      return await Promise.race([run(), new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Antigravity account request timed out.')), 600_000)
      })])
    } finally {
      clearTimeout(timer)
      await connection?.dispose()
      changing = false
    }
  }
}
