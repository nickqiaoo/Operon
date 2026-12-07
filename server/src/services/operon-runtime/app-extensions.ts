import { createHash, randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve, sep } from 'node:path'
import { z } from 'zod'
import { appExtensionDir, isAppExtensionRoot } from './app-extension-path.js'
import { readZip } from './extensions.js'
import { ensurePluginsLoaded, installPlugin, pluginManager, removePlugin, setPluginEnabled } from './plugins.js'

const idSchema = z.string().regex(/^[a-z][a-z0-9-]{0,63}$/)
const manifest = z.object({
  id: idSchema,
  kind: z.literal('mcp-app'),
  name: z.string().min(1),
  version: z.string().min(1),
  description: z.string(),
  /** Package-relative PNG/SVG path, e.g. `assets/logo.png`. */
  icon: z.string().regex(/^[\w./-]+\.(png|svg)$/).optional(),
  /** Package-relative skills directory, e.g. `skills`. */
  skills: z
    .string()
    .regex(/^[\w./-]+$/)
    .refine((value) => !value.startsWith('/') && !value.split('/').includes('..'))
    .optional(),
})
const artifact = manifest.extend({
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  size: z
    .number()
    .int()
    .positive()
    .max(128 * 1024 * 1024),
  file: z.string().regex(/^[\w.-]+\.zip$/),
  // The catalog inlines each logo so the list renders without a second fetch.
  icon: z
    .string()
    .regex(/^data:image\/(png|svg\+xml);base64,[A-Za-z0-9+/=]+$/)
    .max(256 * 1024)
    .optional(),
})
const origin = () =>
  (process.env.OPERON_APP_EXTENSION_MARKET_URL || 'https://operon-app-extensions.nickqiaoo.workers.dev').replace(
    /\/$/,
    '',
  )
async function download(file: string, timeoutMs = 30000) {
  const response = await fetch(origin() + '/' + file, { signal: AbortSignal.timeout(timeoutMs) })
  if (!response.ok) throw Error('App extension marketplace returned HTTP ' + response.status)
  return response
}
export async function appExtensionMarket() {
  return z.object({ extensions: z.array(artifact) }).parse(await (await download('index.json')).json()).extensions
}
async function installed(id: string) {
  const entry = artifact.parse(JSON.parse(await readFile(join(appExtensionDir, id, 'installed.json'), 'utf8')))
  if (entry.id !== id) throw Error('Invalid app extension metadata')
  const root = join(appExtensionDir, id, entry.sha256)
  const record = pluginManager.get(id)
  return {
    entry,
    root,
    loaded: record?.root === root && record.enabled,
  }
}
export async function installedAppExtensions() {
  await ensurePluginsLoaded()
  const dirs = await readdir(appExtensionDir, { withFileTypes: true }).catch((error) => {
    if (error.code === 'ENOENT') return []
    throw error
  })
  const rows = await Promise.all(
    dirs
      .filter((d) => d.isDirectory() && idSchema.safeParse(d.name).success)
      .map(async (d) => {
        try {
          const { entry, loaded } = await installed(d.name)
          return { ...entry, loaded }
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
          throw error
        }
      }),
  )
  return rows.filter((row) => row !== undefined)
}

async function install(id: string) {
  const local = await installed(id).catch(() => undefined)
  const market = await appExtensionMarket().catch((error) => {
    // Offline: the package already on disk is still good to run.
    if (local) return undefined
    throw error
  })
  if (!market) return
  const entry = market.find((item) => item.id === id)
  if (!entry) {
    if (local) return
    throw Error('Unknown app extension')
  }
  if (local?.entry.sha256 === entry.sha256) return
  const response = await download(entry.file, 180000)
  const reader = response.body?.getReader()
  if (!reader) throw Error('Empty app extension archive')
  const chunks: Uint8Array[] = []
  let length = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      length += value.byteLength
      if (length > entry.size) throw Error('App extension archive exceeds declared size')
      chunks.push(value)
    }
  } finally {
    await reader.cancel()
  }
  const bytes = Buffer.concat(chunks, length)
  if (bytes.length !== entry.size || createHash('sha256').update(bytes).digest('hex') !== entry.sha256)
    throw Error('App extension archive verification failed')
  const dir = join(appExtensionDir, id)
  await mkdir(dir, { recursive: true })
  const temp = await mkdtemp(join(dir, '.install-'))
  try {
    for (const { name, data } of readZip(bytes)) {
      const target = resolve(temp, name)
      if (!target.startsWith(temp + sep)) throw Error('Invalid archive path')
      if (name.endsWith('/')) {
        await mkdir(target, { recursive: true })
        continue
      }
      await mkdir(dirname(target), { recursive: true })
      await writeFile(target, data, { flag: 'wx' })
    }
    const info = manifest.parse(JSON.parse(await readFile(join(temp, 'manifest.json'), 'utf8')))
    if (info.id !== id || info.version !== entry.version) throw Error('App extension manifest mismatch')
    // Adapt the app package to the shared MCP runtime only after verifying it.
    // changeAppExtension registers it with the runtime right after this returns.
    await writeFile(
      join(temp, 'agents.plugin.json'),
      JSON.stringify({
        name: id,
        version: info.version,
        description: info.description,
        interface: { displayName: info.name, ...(info.icon && { logo: './' + info.icon }) },
        mcpServers: './.mcp.json',
        ...(info.skills && { skills: './' + info.skills.replace(/^\.?\//, '').replace(/\/+$/, '') + '/' }),
      }),
      { flag: 'wx' },
    )
    await rename(temp, join(dir, entry.sha256)).catch((error) => {
      if (error.code !== 'ENOTEMPTY' && error.code !== 'EEXIST') throw error
    })
    const pointer = join(dir, '.installed-' + randomUUID())
    await writeFile(pointer, JSON.stringify(entry))
    await rename(pointer, join(dir, 'installed.json'))
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
}

const pending = new Map<string, Promise<void>>()
/**
 * Two user actions: Install downloads, verifies and registers the extension (also used to
 * update to a newer catalog build), Uninstall removes the registration and the local package.
 * Diagrams or other data an extension keeps in the user's own folders are left alone.
 */
export type AppExtensionAction = 'install' | 'uninstall'
export async function changeAppExtension(id: string, action: AppExtensionAction) {
  idSchema.parse(id)
  const change = async () => {
    await ensurePluginsLoaded()
    const existing = pluginManager.get(id)
    if (action === 'install') {
      if (existing && !isAppExtensionRoot(existing.root))
        throw Error('A plugin with this ID is already installed. Remove it from Plugins first.')
      await install(id)
      const { root } = await installed(id)
      if (existing && existing.root !== root) await removePlugin(id, { keepAppExtensionDir: true })
      if (pluginManager.get(id)?.root !== root) await installPlugin(root)
      if (!pluginManager.get(id)?.enabled) await setPluginEnabled(id, true)
      // Drop the packages an update left behind; the loaded one is the only one in use.
      for (const entry of await readdir(join(appExtensionDir, id), { withFileTypes: true }))
        if (entry.isDirectory() && /^[0-9a-f]{64}$/.test(entry.name) && join(appExtensionDir, id, entry.name) !== root)
          await rm(join(appExtensionDir, id, entry.name), { recursive: true, force: true })
      return
    }
    if (isAppExtensionRoot(existing?.root)) await removePlugin(id)
    await rm(join(appExtensionDir, id), { recursive: true, force: true })
  }
  const operation = (pending.get(id) ?? Promise.resolve()).catch(() => {}).then(change)
  pending.set(id, operation)
  try {
    await operation
  } finally {
    if (pending.get(id) === operation) pending.delete(id)
  }
}
