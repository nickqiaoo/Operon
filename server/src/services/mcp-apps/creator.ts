import { randomUUID } from 'node:crypto'
import { rmSync } from 'node:fs'
import { copyFile, lstat, mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { z } from 'zod'
import { creatorPluginId, type CreatedApp, type CreatorPreview } from '../../../../shared/app-creator.js'
import type { PluginMcpServerExport } from '../operon-runtime/codex-plugin-apps.js'
import { creatorAssets } from '../operon-runtime/builtin-creator.js'
import { OPERON_DATA_DIR } from '../operon-runtime/paths.js'
import { pluginLaunchConfig } from '../operon-runtime/plugin-launch.js'
import { ensurePluginsLoaded, pluginManager, registerCreatedApp } from '../operon-runtime/plugins.js'
import { requestHostElicitation } from '../ai/host-approval-broker.js'
import { requestAppCall } from './app-calls.js'
import { PreviewLogs } from './creator-logs.js'
import { appId, type draftArgs, packApp, readSource, template, writeSource, type Source } from './creator-package.js'
import { appInfo, callCatalogTool, invalidateServerCatalog } from './host.js'

export interface CreatorStorage {
  getChatMeta(chatId: number): { workspaceId?: number } | undefined
  getWorkspace(id: number): { worktreePath: string } | null
}

type Draft = { chatId: number; workspaceId: number; id: string; path: string; root: string }
type Preview = {
  draft: Draft
  info: CreatorPreview
  target: PluginMcpServerExport
  logs: PreviewLogs
  root: string
  hash: string
  backend?: string
  base?: string
}
const versions = (id: string) => join(OPERON_DATA_DIR, 'created-apps', id)
/** The saved source of an installed version. The data folder itself may be behind a link; nothing below it may. */
const savedSource = async (id: string, revision: string) =>
  readSource(join(await realpath(OPERON_DATA_DIR), 'created-apps', id, revision, 'source'), id)
const keyOf = (draft: Draft) => draft.chatId + ':' + draft.id
const previews = new Map<string, Preview>()
const busy = new Set<string>()

// A window can quit with preview tabs still mounted. Only these private temp directories are disposable.
if (process.versions.electron)
  process.once('exit', () => {
    for (const preview of previews.values()) {
      try {
        rmSync(preview.root, { recursive: true, force: true })
      } catch {
        /* Best effort during shutdown. */
      }
    }
  })

async function exclusive<T>(key: string, operation: () => Promise<T>) {
  if (busy.has(key)) throw Error('This app is updating. Try again shortly.')
  busy.add(key)
  try {
    return await operation()
  } finally {
    busy.delete(key)
  }
}

async function revisionInfo(root: string) {
  const schema = z.object({ previous: z.string().uuid().optional(), hash: z.string() })
  return schema.parse(JSON.parse(await readFile(join(root, 'creator.json'), 'utf8')))
}

export async function createdApp(pluginId: string): Promise<CreatedApp | undefined> {
  if (!pluginId.startsWith('local-')) return
  const id = pluginId.slice(6)
  const record = pluginManager.get(pluginId)
  if (!record || !appId.safeParse(id).success || dirname(record.root) !== versions(id)) return
  const revision = z.string().uuid().parse(basename(record.root))
  const { previous, hash } = await revisionInfo(record.root)
  return { id, revision, previous, hash, version: record.manifest?.version ?? '' }
}

export async function draftFor(storage: CreatorStorage, chatId: number, id: string): Promise<Draft> {
  appId.parse(id)
  const workspaceId = storage.getChatMeta(chatId)?.workspaceId
  const workspace = workspaceId && storage.getWorkspace(workspaceId)
  if (!workspace || !workspaceId) throw Error('Open a local project chat to build an app.')
  const project = await realpath(workspace.worktreePath)
  const parent = join(project, 'operon-apps')
  await mkdir(parent, { recursive: true })
  if ((await realpath(parent)) !== parent) throw Error('Use a local operon-apps directory, without symlinks.')
  const path = 'operon-apps/' + id + '-' + chatId
  return { id, chatId, workspaceId, path, root: join(project, path) }
}

export async function startDraft(draft: Draft, { name, description }: z.infer<typeof draftArgs>) {
  const { id, root: directory } = draft
  const next =
    'Inspect the files before editing ui/index.html (body only), ui/style.css and ui/app.js (ES module). The host supplies operon.load(defaultValue), operon.save(value) and operon.call(name, args). Use app_preview, then take a screenshot and test the main interaction with CUA on mcpapps. Use app_logs for backend issues.'
  const existing = await lstat(directory).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error
  })
  // Keep unsaved work even when a newer version was installed from another chat.
  if (existing) {
    if (!existing.isDirectory() || (await realpath(directory)) !== directory)
      throw Error('Use a local draft directory without symlinks.')
    return { id, directory, source: 'draft', resumed: true, next }
  }

  await ensurePluginsLoaded()
  const pluginId = 'local-' + id
  const installed = await createdApp(pluginId)
  let files: Source['files']
  if (installed) {
    files = (await savedSource(id, installed.revision)).files
  } else {
    if (pluginManager.get(pluginId)) throw Error('Another plugin already uses this id. Choose another id.')
    if (!name) throw Error('No draft or installed app found. Check the id or provide a name to create a new app.')
    files = await template({ id, name, description })
  }
  await writeSource(directory, files)
  return {
    id,
    directory,
    source: installed ? 'installed' : 'template',
    resumed: false,
    files: Object.keys(files),
    next,
  }
}

async function approve(draft: Draft, source: Source, install: boolean) {
  const { name, version, tools } = source.manifest
  const detail = [
    install && 'Available in all workspaces.',
    source.backend &&
      'Runs local Node.js code with your account permissions. Tools: ' + tools.map((t) => t.name).join(', '),
    install && source.files['SKILL.md'] && 'Adds an agent skill.',
    draft.path + ' · ' + source.hash.slice(0, 10),
  ]
    .filter(Boolean)
    .join(' ')
  const response = await requestHostElicitation(draft.chatId, {
    message: (install ? 'Install ' : 'Run the local backend for ') + name + ' ' + version + '?',
    meta: {
      connector_id: creatorPluginId,
      subtitle: detail,
      tool_name: install ? 'install_local_app' : 'run_app_backend',
      tool_params: { app: name, directory: draft.root, revision: source.hash },
    },
  })
  if (response.action !== 'accept') throw Error('User approval was not granted.')
}

export function currentPreview(chatId: number, id: string, runtimeName?: string) {
  const preview = previews.get(chatId + ':' + id)
  if (!preview || (runtimeName && runtimeName !== preview.info.runtimeName))
    throw Error('Preview expired. Use app_preview again.')
  return preview
}

async function checkedSource(preview: Preview) {
  const { draft, hash, info } = preview
  const source = await readSource(draft.root, draft.id)
  if (source.hash !== hash) throw Error('Source changed. Use app_preview to load the latest version.')
  currentPreview(draft.chatId, draft.id, info.runtimeName)
  return source
}

export async function latestPreview(draft: Draft) {
  const preview = currentPreview(draft.chatId, draft.id)
  await checkedSource(preview)
  return preview
}

export function previewTarget(runtimeName: string, chatId?: number) {
  for (const preview of previews.values())
    if (preview.draft.chatId === chatId && preview.info.runtimeName === runtimeName) return preview.target
}

async function dispose(preview: Preview) {
  invalidateServerCatalog(preview.info.runtimeName)
  await rm(preview.root, { recursive: true, force: true }).catch(() => {})
}

export async function closePreview(chatId: number, id: string, runtimeName: string) {
  const preview = previews.get(chatId + ':' + id)
  if (preview && preview.info.runtimeName === runtimeName) {
    previews.delete(keyOf(preview.draft))
    await dispose(preview)
  }
}

/** Build a fresh isolated snapshot. Background UI refreshes can never grant new execution rights. */
export function previewApp(draft: Draft, mode: 'preview' | 'reload' | 'watch', signal?: AbortSignal) {
  const key = keyOf(draft)
  return exclusive(key, async () => {
    const before = previews.get(key)
    const source = await readSource(draft.root, draft.id)
    if (before?.hash === source.hash && mode !== 'reload') return before.info
    if (source.backend && source.backend !== before?.backend) {
      if (mode === 'watch') throw Error('Backend changed. Ask the agent to reload for approval.')
      await approve(draft, source, false)
    }
    signal?.throwIfAborted()
    await ensurePluginsLoaded()
    const installed = await createdApp('local-' + draft.id)
    const runtimeName = 'preview-' + randomUUID()
    const root = await mkdtemp(join(tmpdir(), 'operon-preview-'))
    const { name, version, tools } = source.manifest
    const logs = new PreviewLogs(root, !!source.backend)
    const target = {
      onToolError: logs.onToolError,
      pluginId: creatorPluginId,
      pluginName: name,
      runtimeName,
      server: runtimeName,
      requiresOAuth: false,
      config: pluginLaunchConfig(
        { transport: 'stdio', command: 'node', cwd: '.', args: ['runtime.mjs', '--preview'] },
        root,
        process.execPath,
        !!process.versions.electron,
      ),
    }
    const info: CreatorPreview = {
      id: draft.id,
      name,
      version,
      hash: source.hash,
      runtimeName,
      uri: 'ui://local-' + draft.id + '/index.html',
      workspaceId: draft.workspaceId,
      path: draft.path,
      tools: tools.map((t) => t.name),
      skill: !!source.files['SKILL.md'],
      installed: installed?.version,
    }
    const preview = {
      draft,
      root,
      target,
      logs,
      info,
      hash: source.hash,
      backend: source.backend,
      base: installed?.revision,
    }
    try {
      await packApp(root, source, { preview: true })
      if (source.backend) await copyFile(join(creatorAssets(), 'preview-logs.mjs'), join(root, 'preview-logs.mjs'))
      const catalog = await appInfo(target, runtimeName)
      if (!catalog.entrypoints.some((e) => e.type === 'thread' && e.uri === info.uri))
        throw Error('Missing preview entry.')
      signal?.throwIfAborted()
      if (mode === 'watch' && previews.get(key) !== before) throw Error('The preview was closed.')
    } catch (error) {
      await dispose(preview)
      throw error
    }
    previews.set(key, preview)
    if (before) await dispose(before)
    return info
  })
}

export async function showPreview(chatId: number, preview: CreatorPreview, signal: AbortSignal) {
  const outcome = await requestAppCall(
    {
      chatId,
      pluginId: creatorPluginId,
      name: 'app_status',
      arguments: {},
      preview,
    },
    signal,
  )
  if (!outcome.ok) throw Error(outcome.error)
  return { id: preview.id, name: preview.name, tools: preview.tools, view: outcome.data }
}

export async function callPreview(draft: Draft, tool: string, args: Record<string, unknown>, signal: AbortSignal) {
  const preview = await latestPreview(draft)
  return callCatalogTool(preview.target, tool, args, signal, draft.chatId)
}

export async function installPreview(preview: Preview, from: 'agent' | 'button', signal?: AbortSignal) {
  const { draft, info } = preview
  return exclusive('install:' + draft.id, async () => {
    const source = await checkedSource(preview)
    if (from === 'agent') await approve(draft, source, true)
    signal?.throwIfAborted()
    currentPreview(draft.chatId, draft.id, info.runtimeName)
    const pluginId = 'local-' + draft.id
    const previous = await createdApp(pluginId)
    if (pluginManager.get(pluginId) && !previous) throw Error('Another plugin already uses this id.')
    if (preview.base !== previous?.revision) throw Error('Installed version changed. Reload before updating.')
    const revision = randomUUID()
    const root = join(versions(draft.id), revision)
    await packApp(root, source, { previous: previous?.revision })
    await registerCreatedApp(root)
    preview.base = revision
    info.installed = info.version
    return { id: draft.id, revision, version: info.version }
  })
}

export function restoreCreatedApp(id: string, revision: string) {
  return exclusive('install:' + id, async () => {
    await ensurePluginsLoaded()
    const current = await createdApp('local-' + id)
    if (!current?.previous || current.revision !== revision) throw Error('No previous version available.')
    const root = join(versions(id), current.previous)
    // Reconstruct the trusted launch settings instead of executing an editable package config.
    const source = await savedSource(id, current.previous)
    const metadata = await revisionInfo(root)
    if (source.hash !== metadata.hash) throw Error('Saved version changed.')
    const restored = join(versions(id), randomUUID())
    await packApp(restored, source, { previous: metadata.previous })
    await registerCreatedApp(restored)
    return { version: source.manifest.version }
  })
}
