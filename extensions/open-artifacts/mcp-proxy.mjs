#!/usr/bin/env node
/**
 * Thin zero-fork MCP stdio wrapper around the vendored `@openartifactsai/cli` bridge.
 *
 * Bridges upstream Open Artifacts (which speaks standard MCP Apps `io.modelcontextprotocol/ui`)
 * to Operon's OpenAI MCP Extensions host:
 *   - Adds `openai/ui.entrypoints` (`global` + `thread`) to `ShowArtifact`
 *   - Adds `openai/ui.availableDisplayModes` (`inline`, `fullscreen`) to `ui://open-artifacts/view.html`
 *   - Exposes `openai/mentions` (`operon_search_artifacts`) backed by upstream `Artifact { action: "list" }`
 *   - Attaches a lightweight `/__harness` WebSocket session on demand so every in-editor
 *     "Ask Agent" / comment send action wakes Operon's active chat via `ui/message`
 *   - Serves every session from one process (declares `operon/sessionScoped`): each call's
 *     `_meta['operon/sessionId']` becomes daemon session `operon-session-<id>`, both for the tools it
 *     forwards (`_meta.sessionId`) and for the harness bind / wake queues
 *   - Syncs the currently viewed artifact as a visible composer chip via `ui/update-model-context`
 */
import { spawn, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { lstatSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'

const VIEW_URI = 'ui://open-artifacts/view.html'
const SEARCH_TOOL = 'operon_search_artifacts'
const BIND_TOOL = 'operon_bind_artifact'
const POLL_WAKES_TOOL = 'operon_poll_wakes'
const SYNTHETIC_PREFIX = '__operon_proxy_'
const HARNESS_NAME = 'operon'
/** Operon names the calling session on every call (operon-agents/mcp-apps `MCP_APP_SESSION_META`). */
const OPERON_SESSION_META = 'operon/sessionId'
/**
 * Declared on initialize so Operon shares this one process across sessions
 * (operon-agents/mcp-apps `MCP_APP_SESSION_SCOPED`): each session gets its own daemon session instead.
 */
const OPERON_SESSION_SCOPED = 'operon/sessionScoped'
const HARNESS_SUBPROTOCOL = 'open-artifacts-harness'

const APP_ONLY_TOOLS = [
  {
    name: SEARCH_TOOL,
    description: 'Search local Open Artifacts for composer mentions.',
    inputSchema: {
      type: 'object',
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
    description: 'Bind the currently viewed Open Artifact to Operon so in-editor Ask Agent reaches this chat.',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'Artifact URL: open-artifacts://artifact/<id>.' },
      },
      required: ['url'],
      additionalProperties: false,
    },
    annotations: { title: 'Bind Open Artifact', readOnlyHint: false, openWorldHint: false },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: POLL_WAKES_TOOL,
    description: 'Wait for in-editor Ask Agent and comment requests to forward to the active Operon chat.',
    inputSchema: {
      type: 'object',
      properties: {
        timeoutMs: { type: 'number', description: 'Maximum wait time in milliseconds.' },
      },
      additionalProperties: false,
    },
    annotations: { title: 'Poll Open Artifacts Wakes', readOnlyHint: true, openWorldHint: false },
    _meta: { ui: { visibility: ['app'] } },
  },
]

/**
 * Injected right before `</body>` of upstream `view.html`:
 * 1. Slims down the duplicate outer bar and hides the redundant "Send comments" button
 *    (all in-editor Ask Agent / comment sends now route straight to Operon's chat).
 * 2. Sends spec-compliant `ui/update-model-context` requests (with JSON-RPC `id` and
 *    per-block `openai/group.title`) so the active artifact appears as a composer chip.
 * 3. Binds the viewed artifact and long-polls wakes to forward them via `ui/message`.
 */
const OPERON_VIEW_ENHANCEMENT = `<style>
.bar{display:none!important}
body{height:100vh}
.stage{min-height:0}
</style>
<script>
(function(){
  var nextId=900000,pending={},lastKey='',boundUrl='',lastDeepLink='',alive=true;
  function rpc(method,params){
    var id=nextId++;
    window.parent.postMessage({jsonrpc:'2.0',id:id,method:method,params:params||{}},'*');
    return new Promise(function(ok,fail){pending[id]={ok:ok,fail:fail};});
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
        page.setAttribute('src',sc.view_url);
      }
    }).catch(function(){});
  }
  window.addEventListener('message',function(e){
    if(e.source===window.parent){
      var m=e.data;
      if(m&&m.jsonrpc==='2.0'){
        if(m.method===undefined){
          if(m.result&&m.result.hostContext)handleDeepLink(m.result.hostContext);
          if(pending[m.id]){
            var p=pending[m.id];delete pending[m.id];
            if(m.error)p.fail(m.error);else p.ok(m.result);
          }
        }else if(m.method==='ui/notifications/host-context-changed'&&m.params){
          handleDeepLink(m.params);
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
        rpc('tools/call',{name:'${BIND_TOOL}',arguments:{url:url}}).catch(function(){});
      }
    }else if(msg.openArtifacts==='home_hello'){
      if(!lastKey)return;
      lastKey='';
      boundUrl='';
      rpc('ui/update-model-context',{content:[]}).catch(function(){});
    }
  });
  function forwardWakes(wakes){
    if(!Array.isArray(wakes))return;
    for(var i=0;i<wakes.length;i++){
      var w=wakes[i];
      if(!w||typeof w.text!=='string'||!w.text.trim())continue;
      rpc('ui/message',{
        role:'user',
        content:[{type:'text',text:w.text}],
        _meta:{'openai/message':{target:'active',send:true}}
      }).catch(function(){});
    }
  }
  function pollLoop(){
    if(!alive)return;
    rpc('tools/call',{name:'${POLL_WAKES_TOOL}',arguments:{timeoutMs:20000}})
      .then(function(res){
        var sc=res&&res.structuredContent;
        if(sc&&Array.isArray(sc.wakes)&&sc.wakes.length)forwardWakes(sc.wakes);
        if(alive)setTimeout(pollLoop,50);
      })
      .catch(function(){
        if(alive)setTimeout(pollLoop,2000);
      });
  }
  window.addEventListener('beforeunload',function(){alive=false;});
  setTimeout(pollLoop,400);
})();
</script>`

const isRecord = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)

const OPERON_LINK_NOTE =
  'When linking to an Open Artifact in your Operon chat reply, prefer an Operon deep link ' +
  '`operon://plugins/open-artifacts/app/ShowArtifact?path=/a/<artifact_id>` instead of the raw ' +
  '`http://127.0.0.1:...` view_url so clicking it opens directly in Operon\'s Open Artifacts panel rather than an external browser.'

export function enhanceInitializeResult(result) {
  if (!isRecord(result)) return result
  const caps = isRecord(result.capabilities) ? result.capabilities : {}
  const extensions = isRecord(caps.extensions) ? caps.extensions : {}
  const existingInstructions = typeof result.instructions === 'string' ? result.instructions : ''
  const instructions = existingInstructions.includes('operon://plugins/open-artifacts/')
    ? existingInstructions
    : [existingInstructions, OPERON_LINK_NOTE].filter(Boolean).join('\n\n')
  return {
    ...result,
    ...(instructions ? { instructions } : {}),
    capabilities: {
      ...caps,
      extensions: {
        ...extensions,
        'openai/mentions': {
          searchTool: SEARCH_TOOL,
          searchHint: 'artifacts',
        },
        [OPERON_SESSION_SCOPED]: {},
      },
    },
  }
}

export function enhanceToolsListResult(result) {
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

function enhanceViewMeta(meta) {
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

export function enhanceResourcesListResult(result) {
  if (!isRecord(result) || !Array.isArray(result.resources)) return result
  return {
    ...result,
    resources: result.resources.map((res) =>
      isRecord(res) && res.uri === VIEW_URI ? { ...res, _meta: enhanceViewMeta(res._meta) } : res,
    ),
  }
}

export function enhanceResourceReadResult(result) {
  if (!isRecord(result) || !Array.isArray(result.contents)) return result
  return {
    ...result,
    contents: result.contents.map((item) => {
      if (!isRecord(item) || item.uri !== VIEW_URI) return item
      let text = item.text
      if (typeof text === 'string' && !text.includes(POLL_WAKES_TOOL)) {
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

export function extractMentionItems(toolResult, query) {
  const q = typeof query === 'string' ? query.trim().toLowerCase() : ''
  let payload = isRecord(toolResult?.structuredContent) ? toolResult.structuredContent : null
  if (!payload && Array.isArray(toolResult?.content)) {
    const text = toolResult.content
      .filter((block) => isRecord(block) && block.type === 'text' && typeof block.text === 'string')
      .map((block) => block.text)
      .join('\n')
    try {
      const parsed = JSON.parse(text)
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
  const items = []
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

function resolveOpenArtifactsHome(env) {
  const expand = (p) => resolve(p === '~' ? homedir() : p.startsWith('~/') ? join(homedir(), p.slice(2)) : p)
  if (env.OPEN_ARTIFACTS_HOME) return expand(env.OPEN_ARTIFACTS_HOME)
  try {
    const legacy = expand('~/.agents/open-artifact')
    if (lstatSync(legacy).isDirectory() && !lstatSync(legacy).isSymbolicLink()) return legacy
  } catch {
    // ignore
  }
  return expand('~/.agents/open-artifacts')
}

function readDaemonInfo(env) {
  try {
    const raw = readFileSync(join(resolveOpenArtifactsHome(env), 'daemon.json'), 'utf8')
    const state = JSON.parse(raw)
    if (typeof state?.url === 'string' && typeof state?.token === 'string') {
      return { url: state.url, token: state.token }
    }
  } catch {
    // daemon not running yet
  }
  return null
}

/**
 * The daemon session for the Operon session a call came from, or `undefined` when Operon named
 * none (a global entrypoint, a mention search). One process serves every session, so this is what
 * keeps artifacts, Ask Agent wakes and bindings apart per session.
 */
export function callerSession(meta) {
  const id = isRecord(meta) ? meta[OPERON_SESSION_META] : undefined
  return Number.isSafeInteger(id) && id > 0 ? `operon-session-${id}` : undefined
}

/**
 * Names the caller's session in a forwarded `tools/call`. The daemon reads `_meta.sessionId`
 * (also `threadId` / `conversationId`); without it, it would fall back to guessing from the
 * parent process or the most recent session, which on a shared process is every session's.
 */
export function withCallerSession(params) {
  if (!isRecord(params)) return params
  const meta = isRecord(params._meta) ? params._meta : undefined
  const session = callerSession(meta)
  if (!session || meta.sessionId || meta.threadId || meta.conversationId) return params
  return { ...params, _meta: { ...meta, sessionId: session } }
}

/**
 * Lightweight client for Open Artifacts daemon's `/__harness` WebSocket.
 * Connected lazily only when the view panel binds an artifact or starts polling wakes,
 * so non-UI MCP connections never steal ownership.
 */
export class HarnessBridge {
  constructor(env) {
    this.env = env
    /** Used when a call names no chat. */
    this.defaultSession = `operon-${process.pid}-${randomUUID().slice(0, 8)}`
    this.ws = null
    this.readyPromise = null
    this.rpcSeq = 1
    this.pendingRpc = new Map()
    /** session → attach promise on the current socket (cleared when it closes). */
    this.attached = new Map()
    /** session → wakes not yet polled. */
    this.wakeQueues = new Map()
    /** session → open polls. */
    this.waiters = new Map()
    this.closed = false
  }

  pushWake(session, wake) {
    if (!wake || typeof wake.text !== 'string' || !wake.text.trim()) return
    const queue = this.wakeQueues.get(session) ?? []
    queue.push(wake)
    this.wakeQueues.set(session, queue)
    const waiters = this.waiters.get(session) ?? []
    while (waiters.length > 0 && queue.length > 0) {
      const resolveWaiter = waiters.shift()
      resolveWaiter(queue.splice(0))
    }
  }

  async ensureConnected() {
    if (this.closed) return false
    if (this.ws && this.ws.readyState === WebSocket.OPEN && this.readyPromise) {
      return this.readyPromise
    }
    if (this.readyPromise) return this.readyPromise

    this.readyPromise = this.#connect().catch(() => {
      this.readyPromise = null
      return false
    })
    return this.readyPromise
  }

  /** Connects, then attaches `session` once per socket; its waiting inbox lands in its queue. */
  async ensureSession(session) {
    if (!(await this.ensureConnected())) return false
    let attached = this.attached.get(session)
    if (!attached) {
      const chatId = /^operon-session-(\d+)$/.exec(session)?.[1]
      attached = this.#call('session.attach', {
        session,
        title: chatId ? `Operon chat ${chatId}` : 'Current Operon chat',
        status: 'idle',
      }).then(
        (result) => {
          if (Array.isArray(result?.inbox)) for (const item of result.inbox) this.pushWake(session, item)
          return true
        },
        () => {
          this.attached.delete(session)
          return false
        },
      )
      this.attached.set(session, attached)
    }
    return attached
  }

  async #connect() {
    const info = readDaemonInfo(this.env)
    if (!info || typeof WebSocket !== 'function') return false
    const wsUrl = new URL('/__harness', info.url)
    wsUrl.protocol = wsUrl.protocol === 'https:' ? 'wss:' : 'ws:'

    const ws = new WebSocket(wsUrl.href, HARNESS_SUBPROTOCOL)
    this.ws = ws

    await new Promise((resolveOpen, rejectOpen) => {
      const timer = setTimeout(() => rejectOpen(new Error('Harness connect timeout')), 5000)
      ws.addEventListener(
        'open',
        () => {
          clearTimeout(timer)
          resolveOpen()
        },
        { once: true },
      )
      ws.addEventListener(
        'error',
        () => {
          clearTimeout(timer)
          rejectOpen(new Error('Harness connect error'))
        },
        { once: true },
      )
    })

    ws.addEventListener('message', (event) => {
      let msg
      try {
        msg = JSON.parse(typeof event.data === 'string' ? event.data : String(event.data))
      } catch {
        return
      }
      if (!isRecord(msg)) return

      if (msg.method === undefined && msg.id !== undefined && this.pendingRpc.has(msg.id)) {
        const { ok, fail } = this.pendingRpc.get(msg.id)
        this.pendingRpc.delete(msg.id)
        if (msg.error) fail(new Error(msg.error.message || 'Harness RPC failed'))
        else ok(msg.result)
        return
      }

      if (msg.method === 'wake.deliver' && msg.id !== undefined) {
        const params = isRecord(msg.params) ? msg.params : {}
        const rawText = typeof params.text === 'string' ? params.text : ''
        const artId = typeof params.artifactId === 'string' ? params.artifactId : undefined
        const deepLinkHint =
          artId && rawText
            ? `\nWhen linking to this artifact in your reply, use operon://plugins/open-artifacts/app/ShowArtifact?path=/a/${artId} instead of the http://127.0.0.1 URL.`
            : ''
        const session = typeof params.session === 'string' && params.session ? params.session : this.defaultSession
        this.pushWake(session, {
          text: rawText + deepLinkHint,
          artifact: typeof params.artifact === 'string' ? params.artifact : undefined,
          artifactId: artId,
        })
        ws.send(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { status: 'delivered' } }))
      }
    })

    ws.addEventListener('close', () => {
      if (this.ws === ws) {
        this.ws = null
        this.readyPromise = null
        // The daemon forgets attachments with the socket; the next call attaches again.
        this.attached.clear()
      }
      for (const { fail } of this.pendingRpc.values()) {
        fail(new Error('Harness closed'))
      }
      this.pendingRpc.clear()
    })

    await this.#call('hello', {
      token: info.token,
      harness: HARNESS_NAME,
      protocols: { min: 1, max: 1 },
      caps: { wake: {} },
      profile: { title: 'Operon' },
    })
    return true
  }

  #call(method, params) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error('Harness not connected'))
    }
    const id = this.rpcSeq++
    return new Promise((ok, fail) => {
      const timer = setTimeout(() => {
        if (this.pendingRpc.delete(id)) fail(new Error(`Harness ${method} timeout`))
      }, 10000)
      this.pendingRpc.set(id, {
        ok: (v) => {
          clearTimeout(timer)
          ok(v)
        },
        fail: (e) => {
          clearTimeout(timer)
          fail(e)
        },
      })
      this.ws.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }))
    })
  }

  async bindArtifact(url, session = this.defaultSession) {
    const ok = await this.ensureSession(session)
    if (!ok) return { bound: false, error: 'Daemon harness unavailable' }
    try {
      await this.#call('tools.call', {
        name: 'Artifact',
        arguments: { action: 'adopt', url },
        session,
      })
      return { bound: true, session }
    } catch (err) {
      return { bound: false, error: err instanceof Error ? err.message : String(err) }
    }
  }

  async pollWakes(timeoutMs, session = this.defaultSession) {
    await this.ensureSession(session)
    const queue = this.wakeQueues.get(session)
    if (queue && queue.length > 0) {
      return queue.splice(0)
    }
    const wait = Math.min(25000, Math.max(500, Number(timeoutMs) || 20000))
    const waiters = this.waiters.get(session) ?? []
    this.waiters.set(session, waiters)
    return new Promise((resolveWait) => {
      const timer = setTimeout(() => {
        const idx = waiters.indexOf(onWake)
        if (idx >= 0) waiters.splice(idx, 1)
        resolveWait([])
      }, wait)
      const onWake = (wakes) => {
        clearTimeout(timer)
        resolveWait(wakes)
      }
      waiters.push(onWake)
    })
  }

  close() {
    this.closed = true
    for (const waiters of this.waiters.values()) while (waiters.length > 0) waiters.shift()([])
    if (this.ws) {
      try {
        this.ws.close()
      } catch {
        // ignore
      }
      this.ws = null
    }
  }
}

/**
 * When Operon updates the extension package, the previous sha256 directory is deleted.
 * A daemon started from that deleted directory stays alive with broken asset paths
 * (serving 404 for `/_open-artifacts/home/library/`). Detect that on startup and stop
 * the stale daemon so the new package launches a fresh one pointing at its own vendor/.
 */
export async function stopStaleDaemonIfNeeded(scriptPath, env, fetchImpl = fetch, stopImpl) {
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
        env,
        timeout: 5000,
        stdio: 'ignore',
      })
    } catch {
      // ignore; upstream bridge will handle startup
    }
  }
  return true
}

export function startProxy({
  upstreamCommand = process.execPath,
  upstreamArgs,
  upstreamCwd,
  upstreamEnv = process.env,
  input = process.stdin,
  output = process.stdout,
  onExit = (code) => process.exit(code),
  harness: customHarness,
  skipDaemonCheck = false,
} = {}) {
  const rootDir = dirname(fileURLToPath(import.meta.url))
  const cwd = upstreamCwd ?? rootDir
  const scriptPath = resolve(rootDir, 'skills/open-artifacts/scripts/open-artifacts.mjs')
  const args = upstreamArgs ?? [scriptPath, 'mcp', '--harness', HARNESS_NAME]
  const env = { ...upstreamEnv, OPEN_ARTIFACTS_PLUGIN_DIR: upstreamEnv.OPEN_ARTIFACTS_PLUGIN_DIR || rootDir }
  const harness = customHarness ?? new HarnessBridge(env)

  let child = null
  const queuedToUp = []
  let stdinEnded = false

  const writeDown = (msg) => {
    output.write(JSON.stringify(msg) + '\n')
  }
  const writeUp = (msg) => {
    const line = JSON.stringify(msg) + '\n'
    if (child && child.stdin.writable) child.stdin.write(line)
    else queuedToUp.push(line)
  }

  const pending = new Map()
  const synthetic = new Map()
  let seq = 1

  const inLines = createInterface({ input, crlfDelay: Infinity })
  inLines.on('line', (line) => {
    const trimmed = line.trim()
    if (!trimmed) return
    let msg
    try {
      msg = JSON.parse(trimmed)
    } catch {
      return
    }
    if (!isRecord(msg)) return

    if (msg.method === 'tools/call' && isRecord(msg.params) && msg.id !== undefined) {
      const toolName = msg.params.name
      const toolArgs = isRecord(msg.params.arguments) ? msg.params.arguments : {}

      if (toolName === SEARCH_TOOL) {
        const proxyId = `${SYNTHETIC_PREFIX}${seq++}`
        synthetic.set(proxyId, { clientId: msg.id, query: toolArgs.query })
        writeUp({
          jsonrpc: '2.0',
          id: proxyId,
          method: 'tools/call',
          params: { name: 'Artifact', arguments: { action: 'list', scope: 'all' } },
        })
        return
      }

      const session = callerSession(msg.params._meta)

      if (toolName === BIND_TOOL) {
        const url = typeof toolArgs.url === 'string' ? toolArgs.url : ''
        void harness.bindArtifact(url, session).then((data) => {
          writeDown({
            jsonrpc: '2.0',
            id: msg.id,
            result: {
              content: [{ type: 'text', text: JSON.stringify(data) }],
              structuredContent: data,
            },
          })
        })
        return
      }

      if (toolName === POLL_WAKES_TOOL) {
        void harness.pollWakes(toolArgs.timeoutMs, session).then((wakes) => {
          const data = { wakes }
          writeDown({
            jsonrpc: '2.0',
            id: msg.id,
            result: {
              content: [{ type: 'text', text: JSON.stringify(data) }],
              structuredContent: data,
            },
          })
        })
        return
      }
    }

    if (typeof msg.method === 'string' && msg.id !== undefined) {
      pending.set(msg.id, msg.method)
    }
    if (msg.method === 'tools/call') msg = { ...msg, params: withCallerSession(msg.params) }
    writeUp(msg)
  })

  inLines.on('close', () => {
    stdinEnded = true
    harness.close()
    if (child && child.stdin.writable) child.stdin.end()
  })

  const launch = () => {
    child = spawn(upstreamCommand, args, {
      cwd,
      env,
      stdio: ['pipe', 'pipe', 'inherit'],
    })
    for (const line of queuedToUp.splice(0)) {
      if (child.stdin.writable) child.stdin.write(line)
    }
    if (stdinEnded && child.stdin.writable) child.stdin.end()

    const outLines = createInterface({ input: child.stdout, crlfDelay: Infinity })
    outLines.on('line', (line) => {
      const trimmed = line.trim()
      if (!trimmed) return
      let msg
      try {
        msg = JSON.parse(trimmed)
      } catch {
        return
      }
      if (!isRecord(msg)) return

      if (typeof msg.id === 'string' && synthetic.has(msg.id)) {
        const req = synthetic.get(msg.id)
        synthetic.delete(msg.id)
        if (msg.error) {
          writeDown({ jsonrpc: '2.0', id: req.clientId, error: msg.error })
          return
        }
        const items = extractMentionItems(msg.result, req.query)
        writeDown({
          jsonrpc: '2.0',
          id: req.clientId,
          result: {
            content: [{ type: 'text', text: JSON.stringify({ items }) }],
            structuredContent: { items },
          },
        })
        return
      }

      if (msg.id !== undefined && pending.has(msg.id)) {
        const method = pending.get(msg.id)
        pending.delete(msg.id)
        if (msg.result !== undefined) {
          if (method === 'initialize') msg = { ...msg, result: enhanceInitializeResult(msg.result) }
          else if (method === 'tools/list') msg = { ...msg, result: enhanceToolsListResult(msg.result) }
          else if (method === 'resources/list') msg = { ...msg, result: enhanceResourcesListResult(msg.result) }
          else if (method === 'resources/read') msg = { ...msg, result: enhanceResourceReadResult(msg.result) }
        }
      }

      writeDown(msg)
    })

    child.on('exit', (code) => {
      harness.close()
      onExit(code ?? 0)
    })
  }

  if (skipDaemonCheck || customHarness) {
    launch()
  } else {
    void stopStaleDaemonIfNeeded(scriptPath, env).finally(launch)
  }

  return {
    kill: () => {
      harness.close()
      child?.kill()
    },
  }
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  startProxy()
}
