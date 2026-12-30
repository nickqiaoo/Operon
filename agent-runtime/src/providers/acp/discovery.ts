import type * as acp from '@agentclientprotocol/sdk/unstable'
import type { RuntimeContext } from '../../context.js'
import { createRuntimeLogger } from '../../logger.js'
import type { Model, ProviderDescriptor, ThinkingLevel } from '../../types.js'
import { byEffort } from '../../utils/effort-level.js'
import { toSlashCommands } from './commands.js'
import { configValues, findConfigOption, thinkingConfig } from './config-options.js'
import { ACP_PROTOCOL_VERSION, AcpConnection } from './connection.js'
import type {
  AcpDiscoveryContext,
  AcpModelDiscovery,
  AcpModelEfforts,
  AcpNewSessionResponse,
  AcpProviderConfig,
} from './types.js'

const logger = createRuntimeLogger('acp-discovery')

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))
// cursor-agent currently publishes available_commands_update about 2.2s after
// session/new on a cold start. Keep enough headroom for startup variance; this
// runs only in the background discovery process and never blocks the app window.
const COMMAND_PROBE_TIMEOUT_MS = 5000
/** How long the descriptor waits on `session/new` before falling back to static models. */
const NEW_SESSION_TIMEOUT_MS = 12000
const MODEL_EFFORTS_TIMEOUT_MS = 3000
/**
 * How long a probe whose `session/new` outlived the descriptor wait is kept alive.
 *
 * A slow `session/new` is usually the agent waiting on an interactive sign-in:
 * an agent may open a browser login page when its stored credentials are
 * rejected, with the OAuth callback landing on a local listener inside that very
 * process. Killing it at the descriptor timeout made the login impossible to
 * finish — and the next probe opened yet another page.
 */
const LOGIN_GRACE_MS = 10 * 60_000
/** Stderr lines kept per probe, replayed in the log when the probe fails. */
const STDERR_TAIL_LINES = 20

/** Probes parked while their agent waits on a sign-in, by provider id. */
const pendingLogins = new Map<string, AcpConnection>()

// A slow session can still return a usable list. Hand it to the next retry once.
interface LateProbe {
  result?: AcpDiscoveryContext
  expiresAt: number
}
function lateProbe(ctx: RuntimeContext, id: string) {
  return ctx.shared<LateProbe>('acp:late-models:' + id, () => ({ expiresAt: 0 }))
}

export function clearAcpModelProbe(ctx: RuntimeContext, id: string) {
  delete lateProbe(ctx, id).result
  const pending = pendingLogins.get(id)
  pendingLogins.delete(id)
  void pending?.dispose()
}

function disposePendingLogins(): void {
  for (const [providerId, connection] of pendingLogins) {
    pendingLogins.delete(providerId)
    void connection.dispose()
  }
}

/**
 * Keep a probe whose `session/new` is still pending alive until it settles, so
 * a sign-in it started can complete. Once it does, the credentials are on disk
 * and the next descriptor refresh probes cleanly.
 */
function parkForLogin(
  providerId: string,
  connection: AcpConnection,
  pendingSession: Promise<AcpNewSessionResponse>,
  onSession: (session: AcpNewSessionResponse) => void,
  stderrTail: string[],
): void {
  pendingLogins.set(providerId, connection)
  const tail = stderrTail.length > 0 ? `\n${stderrTail.join('\n')}` : ''
  logger.warn(
    `${providerId} newSession still pending after ${NEW_SESSION_TIMEOUT_MS}ms; ` +
      `keeping the probe alive for up to ${LOGIN_GRACE_MS / 60_000} min${tail}`,
  )

  let settled = false
  const finish = (outcome: string): void => {
    if (settled) return
    settled = true
    clearTimeout(timer)
    if (pendingLogins.get(providerId) === connection) pendingLogins.delete(providerId)
    void connection.dispose()
    logger.info(`${providerId} parked probe ${outcome}`)
  }
  const timer = setTimeout(() => finish(`gave up after ${LOGIN_GRACE_MS / 60_000} min`), LOGIN_GRACE_MS)
  timer.unref?.()
  pendingSession.then(
    (session) => {
      if (!settled && pendingLogins.get(providerId) === connection) onSession(session)
      finish('completed newSession')
    },
    (error: unknown) => finish(`failed: ${error instanceof Error ? error.message : String(error)}`),
  )
}

export function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms)
    promise.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error) => {
        clearTimeout(timer)
        reject(error)
      },
    )
  })
}

/**
 * Run a one-shot handshake to discover a provider's model list, going only as
 * deep as `config.modelProbe` requires, then tear the process down. Returns an
 * empty context on failure so callers fall back to static defaults.
 */
export async function probeAcpModels(ctx: RuntimeContext, config: AcpProviderConfig): Promise<AcpDiscoveryContext> {
  const empty: AcpDiscoveryContext = { initialize: null, session: null, commands: null }
  // Commands only exist inside a session, so wanting them forces the deeper probe.
  const needsSession = config.modelProbe === 'session' || config.probeCommands === true
  if (config.modelProbe === 'none' && !config.probeCommands) return empty

  const cliPath = ctx.resolveBinary(config.cliId) ?? config.fallbackCommand
  if (!cliPath) return empty

  const late = lateProbe(ctx, config.providerId)
  const result = late.result
  delete late.result
  if (result && late.expiresAt > Date.now()) return result

  // An earlier probe is still waiting on a sign-in: spawning another would only
  // open a second login page. Fall back to static models until it settles.
  if (pendingLogins.has(config.providerId)) {
    logger.debug(`${config.providerId} probe skipped: an earlier probe is waiting for sign-in`)
    return empty
  }
  ctx.shared('acp:pending-login-probes', () => ({ dispose: disposePendingLogins }))

  const stderrTail: string[] = []

  // The push can in principle beat the newSession response, so capture it from
  // the first notification rather than starting to listen once newSession returns.
  let commands: acp.AvailableCommand[] | null = null
  let onCommands: (() => void) | null = null
  const commandsPushed = new Promise<void>((resolve) => {
    onCommands = resolve
  })

  let connection: AcpConnection | null = null
  try {
    connection = new AcpConnection({
      providerId: config.providerId,
      command: cliPath,
      args: config.agentArgs,
      cwd: process.cwd(),
      env: config.patchEnv ? await config.patchEnv(ctx.env()) : ctx.env(),
      // A throwaway probe keeps its own process rather than borrowing a shared
      // one: it runs before any conversation exists and is disposed immediately.
      callbacks: {
        onStderr: (line) => {
          stderrTail.push(line)
          if (stderrTail.length > STDERR_TAIL_LINES) stderrTail.shift()
        },
      },
      onProcessExit: () => {
        if (connection && pendingLogins.get(config.providerId) === connection) {
          pendingLogins.delete(config.providerId)
        }
      },
    })
    const initialize = await withTimeout(
      connection.agent.request('initialize', {
        protocolVersion: ACP_PROTOCOL_VERSION,
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      }),
      8000,
      `${config.providerId} initialize`,
    )
    let session: AcpDiscoveryContext['session'] = null
    if (needsSession) {
      const pendingSession = connection.agent.request('session/new', { cwd: process.cwd(), mcpServers: [] })
      const settled = await Promise.race([
        pendingSession.then((value) => ({ value })),
        delay(NEW_SESSION_TIMEOUT_MS).then(() => null),
      ])
      if (!settled) {
        // Hand the process over instead of killing it in `finally`.
        parkForLogin(
          config.providerId,
          connection,
          pendingSession,
          (session) => {
            const option = findConfigOption(session.configOptions ?? [], 'model')
            if (!session.models?.availableModels?.length && !(option && configValues(option).length)) return
            late.result = { initialize, session, commands }
            late.expiresAt = Date.now() + LOGIN_GRACE_MS
          },
          stderrTail,
        )
        connection = null
        return empty
      }
      session = settled.value
      // Commands can be pushed in the same tick `session/new` is answered; the
      // connection buffers those and replays them on registration.
      connection.registerSession(session.sessionId, {
        onSessionUpdate: (params) => {
          if (params.update.sessionUpdate === 'config_option_update') {
            if (session) session.configOptions = params.update.configOptions
            return
          }
          if (params.update.sessionUpdate !== 'available_commands_update') return
          commands = params.update.availableCommands
          onCommands?.()
        },
        onRequestPermission: async () => ({ outcome: { outcome: 'cancelled' } }),
        onExit: () => {},
      })
    }
    if (config.probeCommands && commands === null) {
      // The ceiling is only there so an agent that never pushes cannot keep the
      // descriptor probe alive forever. Missing commands degrade to the static
      // list — never fail the probe over them.
      await Promise.race([commandsPushed, delay(COMMAND_PROBE_TIMEOUT_MS)])
      if (commands === null) {
        logger.warn(`${config.providerId} advertised no commands within ${COMMAND_PROBE_TIMEOUT_MS}ms`)
      }
    }
    if (session && config.probeModelEfforts) {
      // Selecting models changes the session's options (and pushes updates for
      // them); the descriptor reports the ones it opened with.
      const opened = { ...session }
      const modelEfforts = await probeModelEfforts(connection, opened)
      return { initialize, session: opened, commands, modelEfforts }
    }
    return { initialize, session, commands }
  } catch (error) {
    const tail = stderrTail.length > 0 ? `\n${stderrTail.join('\n')}` : ''
    logger.warn(
      `Failed to probe ${config.providerId} models: ${error instanceof Error ? error.message : String(error)}${tail}`,
    )
    return empty
  } finally {
    await connection?.dispose()
  }
}

async function probeModelEfforts(
  connection: AcpConnection,
  session: AcpNewSessionResponse,
): Promise<Map<string, AcpModelEfforts>> {
  const efforts = new Map<string, AcpModelEfforts>()
  const model = findConfigOption(session.configOptions ?? [], 'model')
  if (!model) return efforts
  const readAll = async () => {
    for (const { value } of configValues(model)) {
      const { configOptions } = await connection.agent.request('session/set_config_option', {
        sessionId: session.sessionId,
        configId: model.id,
        value,
      })
      efforts.set(value, thinkingConfig(configOptions))
    }
  }
  // Whatever was read by then still helps; never fail the model list over it.
  await withTimeout(readAll(), MODEL_EFFORTS_TIMEOUT_MS, 'reading model efforts').catch((error: unknown) => {
    logger.warn(`Failed to read every model's efforts: ${error instanceof Error ? error.message : String(error)}`)
  })
  return efforts
}

function modelEffortFields(
  efforts: AcpModelEfforts | undefined,
): Pick<Model, 'supportedEffortLevels' | 'defaultEffort'> {
  if (!efforts) return {}
  return {
    supportedEffortLevels: efforts.thinkingLevels.map((level) => level.id),
    defaultEffort: efforts.currentThinkingLevel,
  }
}

/** Every level some model offers; each model narrows it down to its own. */
function allThinkingLevels(efforts: ReadonlyMap<string, AcpModelEfforts>): ThinkingLevel[] {
  const levels = new Map(
    [...efforts.values()].flatMap((entry) => entry.thinkingLevels).map((level) => [level.id, level]),
  )
  return [...levels.values()].sort((a, b) => byEffort(a.id, b.id))
}

/**
 * Every ACP agent supports `/compact`; it is the floor used when an agent was
 * not probed for commands, or the probe came back empty.
 */
const FALLBACK_SLASH_COMMANDS: ProviderDescriptor['slashCommands'] = [
  { name: 'compact', description: 'Compact conversation history', type: 'command' },
]

/** Assemble a `ProviderDescriptor` from a provider config and resolved models. */
export function buildAcpDescriptor(
  config: AcpProviderConfig,
  resolved: AcpModelDiscovery & { currentModeId: string },
  ctx?: AcpDiscoveryContext,
): ProviderDescriptor {
  const discovered = toSlashCommands(config, ctx?.commands)
  const options = ctx?.session?.configOptions ?? []
  const option = findConfigOption(options, 'model')
  const model = option && configValues(option).length ? option : undefined
  const mode = findConfigOption(options, 'mode')
  const modes = mode
    ? configValues(mode).map(({ value, name, description }) => ({
        id: value,
        name,
        description: description ?? undefined,
      }))
    : config.modes
  const bypass = config.hostBypassMode
  // Unprobed, a session still says what its own model offers; the others stay unknown.
  const ownEfforts = findConfigOption(options, 'thought_level') ? thinkingConfig(options) : undefined
  return {
    id: config.providerId,
    label: config.label,
    logo: config.logo,
    ...(resolved.fallback && !model ? { modelsPending: true } : {}),
    models: model
      ? configValues(model).map((entry) => ({
          ...resolved.models.find((candidate) => candidate.id === entry.value),
          id: entry.value,
          name: entry.name,
          description: entry.description ?? undefined,
          providerId: config.providerId,
          providerLabel: config.label,
          providerLogo: config.logo,
          ...modelEffortFields(
            ctx?.modelEfforts?.get(entry.value) ?? (entry.value === model.currentValue ? ownEfforts : undefined),
          ),
        }))
      : resolved.models,
    modes: bypass && !modes.some((m) => m.id === bypass.id) ? [...modes, bypass] : modes,
    commands: [],
    slashCommands: discovered.length > 0 ? discovered : FALLBACK_SLASH_COMMANDS,
    currentModelId: model?.currentValue ?? resolved.currentModelId,
    currentModeId: mode?.currentValue ?? resolved.currentModeId,
    ...thinkingConfig(options),
    ...(ctx?.modelEfforts?.size ? { thinkingLevels: allThinkingLevels(ctx.modelEfforts) } : {}),
    // Every ACP session has a Session panel: its MCP servers come from what we
    // handed the agent (see `AcpRuntimeSession.native`), the context gauge from
    // `usage_update`.
    features: {
      ...config.features,
      steer: config.features.steer === true && config.steering !== undefined,
      followup: true,
      sessionPanel: true,
      ...(config.contextUsage ? { contextUsage: true } : {}),
      ...(options.length > 0 ? { dynamicSwitch: true } : {}),
    },
  }
}
