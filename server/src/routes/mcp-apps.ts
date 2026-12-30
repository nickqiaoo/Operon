import {
  appExtensionMarket,
  changeAppExtension,
  installedAppExtensions,
} from '../services/operon-runtime/app-extensions.js'
import { AppFileWatches } from '../services/mcp-apps/file-watch.js'
import { streamSSE } from 'hono/streaming'
import { readAppFile, statAppFile, watchPath, writeAppFile } from '../services/mcp-apps/files.js'
import { dirname, isAbsolute, resolve, win32 } from 'node:path'
import type { ProjectStorageAdapter } from '../storage/interface.js'
import { Hono } from 'hono'
import { z } from 'zod'
import { AppRequestError, appInfo, callAppAction, readApp, callApp } from '../services/mcp-apps/host.js'
import { answerAppCall, claimAppCall, pendingAppCalls, subscribeAppCalls } from '../services/mcp-apps/app-calls.js'
import type { AppCallFrame } from '../../../shared/mcp-apps.js'
import { ensurePluginsLoaded, pluginLinkId, pluginManager } from '../services/operon-runtime/plugins.js'
import { hasMcpTokens } from '../services/operon-runtime/mcp-oauth.js'
import { pluginMcpMountName } from '../services/operon-runtime/plugin-mcp.js'
import { pluginLogo } from '../services/operon-runtime/plugin-logo.js'
import { createdApp, previewTarget } from '../services/mcp-apps/creator.js'

async function targets() {
  await ensurePluginsLoaded()
  return pluginManager
    .mcpServerExports(hasMcpTokens)
    .filter((t) => !t.requiresOAuth || (t.config.url && hasMcpTokens(t.runtimeName, t.config.url)))
}
export async function discoverInstalledApps() {
  const results = await Promise.allSettled(
    (await targets()).map(async (t) => {
      const plugin = pluginManager.get(t.pluginId)
      return {
        ...(await appInfo(t, pluginMcpMountName(t.runtimeName))),
        description: plugin?.manifest?.interface?.shortDescription ?? plugin?.manifest?.description,
        created: await createdApp(t.pluginId).catch(() => undefined),
        linkId: await pluginLinkId(t.pluginId).catch(() => undefined),
        icon: await pluginLogo(plugin?.root),
      }
    }),
  )
  return results.flatMap((r) => (r.status === 'fulfilled' && r.value.declaresApp ? [r.value] : []))
}
async function appTarget(id: string, chatId?: number) {
  if (id.startsWith('preview-')) return previewTarget(id, chatId)
  return (await targets()).find((t) => t.runtimeName === id)
}
const fileLocation = z
  .object({
    workspaceId: z.number().int().positive().optional(),
    path: z
      .string()
      .min(1)
      .refine((p) => !p.split(/[\\/]/).includes('..')),
  })
  .strict()
const relativePath = (p: string) => !/^[a-z]:/i.test(p) && !isAbsolute(p) && !win32.isAbsolute(p)
const watchKey = z.object({ connectionId: z.string().uuid(), watchId: z.string().uuid() }).strict()
const appCallOutcome = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), data: z.record(z.string(), z.unknown()) }).strict(),
  z.object({ ok: z.literal(false), error: z.string().min(1).max(2000) }).strict(),
])
export function mcpAppRoutes(storage: Pick<ProjectStorageAdapter, 'getWorkspace'>) {
  const router = new Hono()
  /** A path inside the named workspace, or the absolute path of a file in none, held to its own folder. */
  function locate({ workspaceId, path }: z.infer<typeof fileLocation>) {
    if (workspaceId === undefined) {
      if (!isAbsolute(path)) throw new AppRequestError(400, 'Expected an absolute path')
      return { root: dirname(path), path }
    }
    if (!relativePath(path)) throw new AppRequestError(400, 'Expected a path inside the workspace')
    const root = storage.getWorkspace(workspaceId)?.worktreePath
    if (!root) throw new AppRequestError(404, 'Unknown workspace')
    return { root, path: resolve(root, path) }
  }
  router.onError((error, c) => {
    if (error instanceof AppRequestError) return c.json({ error: error.message }, error.status)
    return c.json({ error: 'The plugin server could not complete the request.' }, 502)
  })
  router.get('/app-calls/stream', (c) =>
    streamSSE(c, async (stream) => {
      let finish!: () => void
      const closed = new Promise<void>((resolve) => {
        finish = resolve
      })
      stream.onAbort(finish)
      const sync: AppCallFrame = { type: 'sync', calls: pendingAppCalls() }
      await stream.writeSSE({ data: JSON.stringify(sync) }).catch(finish)
      const off = subscribeAppCalls((frame) => {
        void stream.writeSSE({ data: JSON.stringify(frame) }).catch(finish)
      })
      try {
        await closed
      } finally {
        off()
      }
    }),
  )
  router.post('/app-calls/:id/claim', (c) =>
    claimAppCall(c.req.param('id')) ? c.json({ ok: true }) : c.json({ error: 'Another window has this call' }, 409),
  )
  router.post('/app-calls/:id', async (c) => {
    const body = appCallOutcome.safeParse(await c.req.json().catch(() => null))
    if (!body.success) return c.json({ error: 'Invalid app call answer' }, 400)
    return answerAppCall(c.req.param('id'), body.data)
      ? c.json({ ok: true })
      : c.json({ error: 'This call already finished' }, 404)
  })
  router.get('/extensions/market', async (c) => c.json(await appExtensionMarket()))
  router.get('/extensions/installed', async (c) => c.json(await installedAppExtensions()))
  router.post('/extensions/:id/:action', async (c) => {
    const action = z.enum(['install', 'uninstall']).safeParse(c.req.param('action'))
    if (!action.success) return c.json({ error: 'Unknown extension action' }, 400)
    try {
      await changeAppExtension(c.req.param('id'), action.data)
      return c.json({ ok: true })
    } catch (error) {
      return c.json({ error: error instanceof Error ? error.message : 'App extension operation failed' }, 400)
    }
  })
  const watches = new AppFileWatches()
  router.get('/workspace-file/watch-events', (c) =>
    streamSSE(c, async (stream) => {
      const closed = new Promise<void>((resolve) => stream.onAbort(resolve))
      const id = watches.connect(
        (notice) => stream.writeSSE({ data: JSON.stringify(notice) }),
        () => stream.abort(),
      )
      try {
        await stream.writeSSE({ data: JSON.stringify({ connectionId: id }) })
        await closed
      } finally {
        await watches.close(id)
      }
    }),
  )
  router.post('/workspace-file/watch', async (c) => {
    const request = fileLocation.extend(watchKey.shape).safeParse(await c.req.json().catch(() => null))
    if (!request.success) return c.json({ error: 'Invalid file subscription' }, 400)
    const { workspaceId, path, connectionId, watchId } = request.data
    const location = locate({ workspaceId, path })
    const file = await watchPath(location.root, location.path).catch(() => null)
    if (!file) return c.json({ error: 'Expected a workspace file in an existing directory' }, 400)
    if (!(await watches.subscribe(connectionId, watchId, file, path)))
      return c.json({ error: 'Invalid connection or duplicate watch' }, 409)
    return c.json({ ok: true })
  })
  router.post('/workspace-file/unwatch', async (c) => {
    const request = watchKey.safeParse(await c.req.json().catch(() => null))
    if (!request.success) return c.json({ error: 'Invalid subscription' }, 400)
    await watches.unwatch(request.data.connectionId, request.data.watchId)
    return c.json({ ok: true })
  })
  // Only the authenticated shell supplies filesystem paths. The iframe bridge binds its
  // opaque URI to the selected file and rejects any other URI.
  router.post('/workspace-file/:action', async (c) => {
    const schema = fileLocation
      .extend({
        representation: z.enum(['blob', 'text']).optional(),
        text: z.string().optional(),
        blob: z.string().optional(),
        ifMatch: z.string().min(1).optional(),
      })
      .strict()
    const parsed = schema.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) return c.json({ error: 'Invalid file request' }, 400)
    const { text, blob, ifMatch, representation } = parsed.data
    const { root, path } = locate(parsed.data)
    if (c.req.param('action') === 'stat') return c.json(await statAppFile(root, path))
    if (c.req.param('action') === 'read') return c.json(await readAppFile(root, path, representation))
    if (c.req.param('action') !== 'write' || (text === undefined) === (blob === undefined))
      return c.json({ error: 'Invalid file write' }, 400)
    return c.json(
      await writeAppFile(root, path, text !== undefined ? Buffer.from(text) : Buffer.from(blob!, 'base64'), ifMatch),
    )
  })
  router.get('/', async (c) => c.json(await discoverInstalledApps()))
  router.post('/:app/actions/:action', async (c) => {
    const target = (await targets()).find((t) => t.runtimeName === c.req.param('app'))
    if (!target) return c.json({ error: 'Unknown plugin server' }, 404)
    const action = z.enum(['search', 'settings', 'updateSettings']).safeParse(c.req.param('action'))
    const args = z.record(z.string(), z.unknown()).safeParse(await c.req.json().catch(() => null))
    if (!action.success || !args.success) return c.json({ error: 'Invalid app action' }, 400)
    return c.json(await callAppAction(target, action.data, args.data))
  })
  router.post('/:app/resources/read', async (c) => {
    const body = z
      .object({ uri: z.string(), chatId: z.number().int().positive().optional() })
      .safeParse(await c.req.json().catch(() => null))
    if (!body.success) return c.json({ error: 'Invalid resource request' }, 400)
    const target = await appTarget(c.req.param('app'), body.data.chatId)
    if (!target) return c.json({ error: 'Unknown plugin server' }, 404)
    return c.json(await readApp(target, body.data.uri))
  })
  router.post('/:app/tools/call', async (c) => {
    const body = z
      .object({
        uri: z.string(),
        grant: z.string(),
        filePath: z.string().optional(),
        chatId: z.number().int().positive().optional(),
        name: z.string(),
        arguments: z.record(z.string(), z.unknown()),
      })
      .strict()
      .safeParse(await c.req.json().catch(() => null))
    if (!body.success) return c.json({ error: 'Invalid tool request' }, 400)
    const { uri, grant, name, arguments: args, filePath, chatId } = body.data
    const target = await appTarget(c.req.param('app'), chatId)
    if (!target) return c.json({ error: 'Unknown plugin server' }, 404)
    return c.json(await callApp(target, uri, grant, name, args, filePath, chatId))
  })
  return router
}
