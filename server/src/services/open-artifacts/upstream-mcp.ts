import { spawn, spawnSync, type ChildProcessByStdio } from 'node:child_process'
import { lstatSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import type { Readable, Writable } from 'node:stream'
import { openArtifactsAssets, openArtifactsScriptPath } from '../operon-runtime/builtin-open-artifacts.js'

export const VIEW_URI = 'ui://open-artifacts/view.html'
export const MCP_APP_EXTENSION = 'io.modelcontextprotocol/ui'
export const MCP_APP_MIME = 'text/html;profile=mcp-app'
export const SEARCH_TOOL = 'operon_search_artifacts'
export const BIND_TOOL = 'operon_bind_artifact'
export const HARNESS_NAME = 'operon'
export const OPERON_SESSION_META = 'operon/sessionId'
export const OPERON_SESSION_SCOPED = 'operon/sessionScoped'

export interface DaemonInfo {
  url: string
  token: string
}

export interface MentionItem {
  type: 'resource_link'
  name: string
  uri: string
  description?: string
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

export const APP_ONLY_TOOLS = [
  {
    name: SEARCH_TOOL,
    description: 'Search local Open Artifacts for composer mentions.',
    inputSchema: {
      type: 'object' as const,
      properties: {
        query: { type: 'string', description: 'Optional search text to filter artifacts.' },
      },
      additionalProperties: false,
    },
    annotations: { title: 'Search Open Artifacts', readOnlyHint: true, openWorldHint: false },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: BIND_TOOL,
    description: 'Prepare and bind the currently viewed Open Artifact to Operon.',
    inputSchema: {
      type: 'object' as const,
      properties: {
        url: { type: 'string', description: 'Artifact URL: open-artifacts://artifact/<id>.' },
        draftSession: { type: 'string', description: 'Optional draft chat tab identifier before a chatId exists.' },
        fromDraftSession: {
          type: 'string',
          description: 'Previous draft chat tab identifier when promoting ownership to a persisted chatId.',
        },
      },
      required: ['url'],
      additionalProperties: false,
    },
    annotations: { title: 'Bind Open Artifact', readOnlyHint: false, openWorldHint: false },
    _meta: { ui: { visibility: ['app'] } },
  },
]

/**
 * Minimal injection into upstream `view.html`:
 * 1. Hides the redundant outer bar and pads below window controls when the sidebar is collapsed.
 * 2. Routes `openai/deepLink` updates to `#page`.
 * 3. Syncs `shell_hello` / `home_hello` to Operon's composer chip (`ui/update-model-context`)
 *    and calls `operon_bind_artifact` (which prepares blank Data and binds non-empty unowned
 *    artifacts to the current chat session).
 *
 * Wakes, `host.open`, and `session.start` are handled directly over the built-in TS
 * `/__harness` WebSocket + Operon's event stream (no long-polling loop needed).
 */
export const OPERON_VIEW_ENHANCEMENT = `<style>
.bar{display:none!important}
body{height:100vh;box-sizing:border-box;padding-top:var(--operon-titlebar-height,0px)}
.stage{min-height:0}
</style>
<script>
(function(){
  var nextId=900000,pending={},lastKey='',boundUrl='',draftSession='',lastDeepLink='';
  function rpc(method,params){
    var id=nextId++;
    window.parent.postMessage({jsonrpc:'2.0',id:id,method:method,params:params||{}},'*');
    return new Promise(function(ok,fail){pending[id]={ok:ok,fail:fail};});
  }
  function bindArtifact(url,fromDraft){
    var args={url:url};
    if(draftSession)args.draftSession=draftSession;
    if(fromDraft)args.fromDraftSession=fromDraft;
    rpc('tools/call',{name:'${BIND_TOOL}',arguments:args}).catch(function(){});
  }
  function applyHostContext(ctx){
    if(ctx.safeAreaInsets || ctx.displayMode==='fullscreen'){
      var covered=ctx.displayMode!=='fullscreen' && ctx.safeAreaInsets && ctx.safeAreaInsets.left>0;
      document.body.style.setProperty('--operon-titlebar-height',covered?'40px':'0px');
    }
    if(Object.prototype.hasOwnProperty.call(ctx,'operon/draftSession')){
      var nextDraft=typeof ctx['operon/draftSession']==='string'?ctx['operon/draftSession']:'';
      if(nextDraft!==draftSession){
        var prevDraft=draftSession;
        draftSession=nextDraft;
        if(boundUrl)bindArtifact(boundUrl,prevDraft);
      }
    }
    handleDeepLink(ctx);
  }
  function handleDeepLink(ctx){
    var dl=ctx&&ctx['openai/deepLink']&&ctx['openai/deepLink'].url;
    if(typeof dl!=='string'||!dl||dl===lastDeepLink)return;
    var match=/^\\/(?:a|artifacts)\\/(art_[0-9a-z]+)/.exec(dl);
    if(!match)return;
    lastDeepLink=dl;
    var artUrl='open-artifacts://artifact/'+match[1];
    rpc('tools/call',{name:'ShowArtifact',arguments:{url:artUrl}}).then(function(res){
      var sc=res&&res.structuredContent;
      var page=document.getElementById('page');
      if(page&&sc&&typeof sc.view_url==='string'&&sc.view_url){
        if(lastDeepLink!==dl)return;
        var view=new URL(sc.view_url);
        view.hash=dl.includes('#')?dl.slice(dl.indexOf('#')):'';
        page.setAttribute('src',view.href);
      }
    }).catch(function(){});
  }
  window.addEventListener('message',function(e){
    if(e.source===window.parent){
      var m=e.data;
      if(m&&m.jsonrpc==='2.0'){
        if(m.method===undefined){
          if(m.result&&m.result.hostContext)applyHostContext(m.result.hostContext);
          if(pending[m.id]){
            var p=pending[m.id];delete pending[m.id];
            if(m.error)p.fail(m.error);else p.ok(m.result);
          }
        }else if(m.method==='ui/notifications/host-context-changed'&&m.params){
          applyHostContext(m.params);
        }
      }
      return;
    }
    var f=document.getElementById('page');
    if(!f||e.source!==f.contentWindow)return;
    var msg=e.data;
    if(!msg||typeof msg.openArtifacts!=='string')return;
    if(msg.openArtifacts==='shell_hello'&&typeof msg.id==='string'&&/^art_[0-9a-z]+$/.test(msg.id)){
      var url='open-artifacts://artifact/'+msg.id;
      var title=typeof msg.title==='string'&&msg.title.trim()?msg.title.trim():msg.id;
      var type=typeof msg.type==='string'&&msg.type.trim()?msg.type.trim():'artifact';
      var key=url+'|'+title+'|'+type;
      if(key!==lastKey){
        lastKey=key;
        rpc('ui/update-model-context',{
          content:[{
            type:'text',
            text:'Currently viewing Open Artifact "'+title+'" ('+type+', '+url+'). Use Artifact, ArtifactData, or ArtifactComments with this url when the user asks about it.',
            _meta:{'openai/group':{title:title}}
          }]
        }).catch(function(){});
      }
      if(boundUrl!==url){
        boundUrl=url;
        bindArtifact(url,'');
      }
    }else if(msg.openArtifacts==='home_hello'){
      if(!lastKey&&!boundUrl)return;
      lastKey='';
      boundUrl='';
      rpc('ui/update-model-context',{content:[]}).catch(function(){});
    }
  });
})();
</script>`

const OPERON_LINK_NOTE =
  'When linking to an Open Artifact in your Operon chat reply, prefer an Operon deep link ' +
  '`operon://plugins/open-artifacts/app/ShowArtifact?path=/a/<artifact_id>` instead of the raw ' +
  '`http://127.0.0.1:...` view_url so clicking it opens directly in Operon\'s Open Artifacts panel rather than an external browser.'

export function enhanceInstructions(existingInstructions?: string): string {
  const existing = typeof existingInstructions === 'string' ? existingInstructions : ''
  if (existing.includes('operon://plugins/open-artifacts/')) return existing
  return [existing, OPERON_LINK_NOTE].filter(Boolean).join('\n\n')
}

export function enhanceToolsListResult<T extends Record<string, unknown>>(result: T): T {
  if (!isRecord(result) || !Array.isArray(result.tools)) return result
  let hasShowArtifact = false
  const tools = result.tools.map((tool) => {
    if (!isRecord(tool) || tool.name !== 'ShowArtifact') return tool
    hasShowArtifact = true
    const meta = isRecord(tool._meta) ? tool._meta : {}
    const openaiUi = isRecord(meta['openai/ui']) ? meta['openai/ui'] : {}
    return {
      ...tool,
      _meta: {
        ...meta,
        'openai/ui': {
          ...openaiUi,
          entrypoints: [{ type: 'global' }, { type: 'thread' }],
        },
      },
    }
  })
  if (hasShowArtifact) {
    for (const def of APP_ONLY_TOOLS) {
      if (!tools.some((t) => isRecord(t) && t.name === def.name)) {
        tools.push(def)
      }
    }
  }
  return { ...result, tools }
}

function enhanceViewMeta(meta: unknown): Record<string, unknown> {
  const base = isRecord(meta) ? meta : {}
  const openaiUi = isRecord(base['openai/ui']) ? base['openai/ui'] : {}
  return {
    ...base,
    'openai/ui': {
      ...openaiUi,
      availableDisplayModes: ['inline', 'fullscreen'],
    },
  }
}

export function enhanceResourcesListResult<T extends Record<string, unknown>>(result: T): T {
  if (!isRecord(result) || !Array.isArray(result.resources)) return result
  return {
    ...result,
    resources: result.resources.map((res) =>
      isRecord(res) && res.uri === VIEW_URI ? { ...res, _meta: enhanceViewMeta(res._meta) } : res,
    ),
  }
}

export function enhanceResourceReadResult<T extends Record<string, unknown>>(result: T): T {
  if (!isRecord(result) || !Array.isArray(result.contents)) return result
  return {
    ...result,
    contents: result.contents.map((item) => {
      if (!isRecord(item) || item.uri !== VIEW_URI) return item
      let text = item.text
      if (typeof text === 'string' && !text.includes(BIND_TOOL)) {
        const idx = text.lastIndexOf('</body>')
        text =
          idx >= 0 ? text.slice(0, idx) + OPERON_VIEW_ENHANCEMENT + text.slice(idx) : text + OPERON_VIEW_ENHANCEMENT
      }
      return {
        ...item,
        ...(typeof text === 'string' ? { text } : {}),
        _meta: enhanceViewMeta(item._meta),
      }
    }),
  }
}

export function extractMentionItems(toolResult: unknown, query?: string): MentionItem[] {
  const q = typeof query === 'string' ? query.trim().toLowerCase() : ''
  const resultRec = isRecord(toolResult) ? toolResult : null
  let payload = isRecord(resultRec?.structuredContent) ? resultRec.structuredContent : null
  if (!payload && Array.isArray(resultRec?.content)) {
    const text = resultRec.content
      .filter((block): block is Record<string, unknown> => isRecord(block) && block.type === 'text' && typeof block.text === 'string')
      .map((block) => block.text as string)
      .join('\n')
    try {
      const parsed: unknown = JSON.parse(text)
      if (isRecord(parsed)) payload = parsed
    } catch {
      // Upstream returned non-JSON text; fall back to empty list.
    }
  }
  const rows = Array.isArray(payload?.artifacts)
    ? payload.artifacts
    : Array.isArray(payload?.items)
      ? payload.items
      : []
  const items: MentionItem[] = []
  for (const row of rows) {
    if (!isRecord(row)) continue
    const id = typeof row.id === 'string' ? row.id : ''
    const url = typeof row.url === 'string' ? row.url : id ? `open-artifacts://artifact/${id}` : ''
    if (!url) continue
    const title = typeof row.title === 'string' && row.title.trim() ? row.title.trim() : id || url
    const type = typeof row.type === 'string' && row.type.trim() ? row.type.trim() : ''
    const haystack = `${title} ${type} ${id} ${url}`.toLowerCase()
    if (q && !haystack.includes(q)) continue
    items.push({
      type: 'resource_link',
      name: title,
      uri: url,
      ...(type ? { description: type } : {}),
    })
    if (items.length >= 30) break
  }
  return items
}

export function resolveOpenArtifactsHome(env: NodeJS.ProcessEnv = process.env): string {
  const expand = (p: string) => resolve(p === '~' ? homedir() : p.startsWith('~/') ? join(homedir(), p.slice(2)) : p)
  if (env.OPEN_ARTIFACTS_HOME) return expand(env.OPEN_ARTIFACTS_HOME)
  try {
    const legacy = expand('~/.agents/open-artifact')
    if (lstatSync(legacy).isDirectory() && !lstatSync(legacy).isSymbolicLink()) return legacy
  } catch {
    // ignore
  }
  return expand('~/.agents/open-artifacts')
}

export function readDaemonInfo(env: NodeJS.ProcessEnv = process.env): DaemonInfo | null {
  try {
    const raw = readFileSync(join(resolveOpenArtifactsHome(env), 'daemon.json'), 'utf8')
    const state: unknown = JSON.parse(raw)
    if (isRecord(state) && typeof state.url === 'string' && typeof state.token === 'string') {
      return { url: state.url, token: state.token }
    }
  } catch {
    // daemon not running yet
  }
  return null
}

export function callerSession(meta: unknown): string | undefined {
  const id = isRecord(meta) ? meta[OPERON_SESSION_META] : undefined
  return typeof id === 'number' && Number.isSafeInteger(id) && id > 0 ? `operon-session-${id}` : undefined
}

export function draftSessionName(raw: unknown): string | undefined {
  return typeof raw === 'string' && /^[A-Za-z0-9._:-]{1,128}$/.test(raw) ? `operon-draft-${raw}` : undefined
}

export function withCallerSession(params: Record<string, unknown>, session?: string): Record<string, unknown> {
  if (!session) return params
  const meta = isRecord(params._meta) ? params._meta : {}
  if (meta.sessionId || meta.threadId || meta.conversationId) return params
  return { ...params, _meta: { ...meta, sessionId: session } }
}

/**
 * Stops a stale daemon whose vendor directory was removed after an app update
 * (detected by `/_open-artifacts/home/library/` returning non-2xx).
 */
export async function stopStaleDaemonIfNeeded(
  scriptPath: string,
  env: NodeJS.ProcessEnv,
  fetchImpl: typeof fetch = fetch,
  stopImpl?: () => void,
): Promise<boolean> {
  const info = readDaemonInfo(env)
  if (!info) return false
  try {
    const resp = await fetchImpl(new URL('/_open-artifacts/home/library/', info.url), {
      method: 'GET',
      signal: AbortSignal.timeout(1500),
    })
    await resp.body?.cancel().catch(() => {})
    if (resp.ok) return false
  } catch {
    return false
  }
  if (stopImpl) {
    stopImpl()
  } else {
    try {
      spawnSync(process.execPath, [scriptPath, 'daemon', 'stop'], {
        env: {
          ...env,
          ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}),
        },
        timeout: 5000,
        stdio: 'ignore',
      })
    } catch {
      // ignore; upstream bridge will handle startup
    }
  }
  return true
}

interface PendingRequest {
  resolve: (value: unknown) => void
  reject: (err: Error) => void
  timer: ReturnType<typeof setTimeout>
}

export interface UpstreamOpenArtifactsMcpOptions {
  command?: string
  args?: string[]
  cwd?: string
  env?: NodeJS.ProcessEnv
  skipDaemonCheck?: boolean
}

/**
 * Manages the single shared upstream `@openartifactsai/cli` MCP stdio process.
 * Started lazily on first request; automatically restarts if the child exits.
 */
export class UpstreamOpenArtifactsMcp {
  private readonly options: UpstreamOpenArtifactsMcpOptions
  private child: ChildProcessByStdio<Writable, Readable, null> | null = null
  private startPromise: Promise<void> | null = null
  private seq = 1
  private pending = new Map<number, PendingRequest>()
  private cachedInstructions = ''
  private closed = false

  constructor(options: UpstreamOpenArtifactsMcpOptions = {}) {
    this.options = options
  }

  get instructions(): string {
    return enhanceInstructions(this.cachedInstructions)
  }

  async ensureStarted(): Promise<void> {
    if (this.closed) throw new Error('Open Artifacts upstream MCP is closed')
    if (this.child && !this.child.killed && this.startPromise) {
      return this.startPromise
    }
    if (this.startPromise) return this.startPromise
    this.startPromise = this.launch().catch((err) => {
      this.startPromise = null
      throw err
    })
    return this.startPromise
  }

  private async launch(): Promise<void> {
    const pluginDir = this.options.cwd ?? openArtifactsAssets()
    const scriptPath = openArtifactsScriptPath()
    const command = this.options.command ?? process.execPath
    const args = this.options.args ?? [scriptPath, 'mcp', '--harness', HARNESS_NAME]
    const baseEnv = this.options.env ?? process.env
    const env: NodeJS.ProcessEnv = {
      ...baseEnv,
      OPEN_ARTIFACTS_PLUGIN_DIR: baseEnv.OPEN_ARTIFACTS_PLUGIN_DIR || pluginDir,
      // Only a newly spawned daemon inherits this. Let it check for other
      // clients and open pages itself instead of stopping a shared daemon.
      OPEN_ARTIFACTS_IDLE_MS: baseEnv.OPEN_ARTIFACTS_IDLE_MS ?? baseEnv.OPEN_ARTIFACT_IDLE_MS ?? '60000',
      ...(process.versions.electron && command === process.execPath ? { ELECTRON_RUN_AS_NODE: '1' } : {}),
    }

    if (!this.options.skipDaemonCheck) {
      await stopStaleDaemonIfNeeded(scriptPath, env).catch(() => false)
    }
    if (this.closed) throw new Error('Open Artifacts upstream MCP is closed')

    const child = spawn(command, args, {
      cwd: this.options.cwd ?? dirname(scriptPath),
      env,
      stdio: ['pipe', 'pipe', 'inherit'],
    })
    this.child = child

    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })
    lines.on('line', (line) => {
      const trimmed = line.trim()
      if (!trimmed) return
      let msg: unknown
      try {
        msg = JSON.parse(trimmed)
      } catch {
        return
      }
      if (!isRecord(msg) || typeof msg.id !== 'number') return
      const entry = this.pending.get(msg.id)
      if (!entry) return
      this.pending.delete(msg.id)
      clearTimeout(entry.timer)
      if (isRecord(msg.error)) {
        const message = typeof msg.error.message === 'string' ? msg.error.message : 'Upstream MCP error'
        entry.reject(new Error(message))
      } else {
        entry.resolve(msg.result)
      }
    })

    child.on('exit', () => {
      if (this.child === child) {
        this.child = null
        this.startPromise = null
      }
      for (const entry of this.pending.values()) {
        clearTimeout(entry.timer)
        entry.reject(new Error('Open Artifacts upstream MCP exited'))
      }
      this.pending.clear()
    })

    const initResult = await this.rawRequest('initialize', {
      protocolVersion: '2025-11-25',
      capabilities: {
        extensions: {
          [MCP_APP_EXTENSION]: { mimeTypes: [MCP_APP_MIME] },
        },
      },
      clientInfo: { name: 'Operon', version: '1.0.0' },
    })
    if (isRecord(initResult) && typeof initResult.instructions === 'string') {
      this.cachedInstructions = initResult.instructions
    }
    this.rawNotify('notifications/initialized', {})
  }

  private rawNotify(method: string, params: Record<string, unknown>): void {
    if (!this.child || !this.child.stdin.writable) return
    this.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n')
  }

  private rawRequest(method: string, params: Record<string, unknown>, timeoutMs = 60_000): Promise<unknown> {
    if (!this.child || !this.child.stdin.writable) {
      return Promise.reject(new Error('Open Artifacts upstream MCP not running'))
    }
    const id = this.seq++
    return new Promise((resolveReq, rejectReq) => {
      const timer = setTimeout(() => {
        if (this.pending.delete(id)) {
          rejectReq(new Error(`Open Artifacts MCP ${method} timeout`))
        }
      }, timeoutMs)
      timer.unref?.()
      this.pending.set(id, { resolve: resolveReq, reject: rejectReq, timer })
      this.child!.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
    })
  }

  async request(method: string, params: Record<string, unknown> = {}, timeoutMs = 60_000): Promise<unknown> {
    await this.ensureStarted()
    return this.rawRequest(method, params, timeoutMs)
  }

  close(): void {
    this.closed = true
    this.startPromise = null
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer)
      entry.reject(new Error('Open Artifacts upstream MCP closed'))
    }
    this.pending.clear()
    if (this.child) {
      try {
        this.child.kill()
      } catch {
        // ignore
      }
      this.child = null
    }
  }
}
