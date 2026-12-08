import { PassThrough } from 'node:stream'
import { createInterface } from 'node:readline'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
// @ts-expect-error -- plain ESM script shipped in the extension package without .d.ts
import * as proxy from '../../../../extensions/open-artifacts/mcp-proxy.mjs'

describe('open-artifacts mcp-proxy transforms', () => {
  it('adds openai/mentions capability on initialize', () => {
    const out = proxy.enhanceInitializeResult({
      protocolVersion: '2025-11-25',
      capabilities: { tools: {}, resources: {} },
    })
    expect(out.capabilities.extensions['openai/mentions']).toEqual({
      searchTool: 'operon_search_artifacts',
      searchHint: 'artifacts',
    })
    // Lets Operon share this one process across chats.
    expect(out.capabilities.extensions['operon/sessionScoped']).toEqual({})
  })

  it('maps the calling chat to its own daemon session', () => {
    expect(proxy.callerSession({ 'operon/sessionId': 7 })).toBe('operon-session-7')
    expect(proxy.callerSession({ 'operon/sessionId': 'x' })).toBeUndefined()
    expect(proxy.callerSession(undefined)).toBeUndefined()
    expect(proxy.withCallerSession({ name: 'Artifact', _meta: { 'operon/sessionId': 7 } })).toEqual({
      name: 'Artifact',
      _meta: { 'operon/sessionId': 7, sessionId: 'operon-session-7' },
    })
    // A session the caller already named wins; a call without a chat is left alone.
    const named = { name: 'Artifact', _meta: { 'operon/sessionId': 7, threadId: 't' } }
    expect(proxy.withCallerSession(named)).toBe(named)
    const bare = { name: 'Artifact' }
    expect(proxy.withCallerSession(bare)).toBe(bare)
  })

  it('keeps wakes in the queue of the session they were delivered to', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'oa-bridge-'))
    // No daemon.json: the bridge stays offline, so only its queues are exercised.
    const bridge = new proxy.HarnessBridge({ OPEN_ARTIFACTS_HOME: dir })
    try {
      bridge.pushWake('operon-session-1', { text: 'for chat 1' })
      const waiting = bridge.pollWakes(1000, 'operon-session-2')
      bridge.pushWake('operon-session-2', { text: 'for chat 2' })
      expect(await waiting).toEqual([{ text: 'for chat 2' }])
      expect(await bridge.pollWakes(1000, 'operon-session-1')).toEqual([{ text: 'for chat 1' }])
      expect(await bridge.pollWakes(500, 'operon-session-1')).toEqual([])
    } finally {
      bridge.close()
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('adds openai/ui entrypoints to ShowArtifact and appends app-only helper tools', () => {
    const out = proxy.enhanceToolsListResult({
      tools: [
        { name: 'Artifact', inputSchema: { type: 'object' } },
        {
          name: 'ShowArtifact',
          _meta: {
            ui: { resourceUri: 'ui://open-artifacts/view.html' },
            'com.google.antigravity/ui': { entrypoints: [{ type: 'global' }] },
          },
        },
      ],
    })
    const show = out.tools.find((t: { name: string }) => t.name === 'ShowArtifact')
    expect(show._meta['openai/ui']).toEqual({
      entrypoints: [{ type: 'global' }, { type: 'thread' }],
    })
    const appOnly = out.tools.filter((t: { name: string }) => t.name.startsWith('operon_'))
    expect(appOnly.map((t: { name: string }) => t.name)).toEqual([
      'operon_search_artifacts',
      'operon_bind_artifact',
      'operon_poll_wakes',
    ])
    for (const tool of appOnly) {
      expect(tool._meta.ui.visibility).toEqual(['app'])
    }
  })

  it('preserves loopbackNetwork permission while adding fullscreen display mode and wake/context bridge', () => {
    const list = proxy.enhanceResourcesListResult({
      resources: [
        {
          uri: 'ui://open-artifacts/view.html',
          mimeType: 'text/html;profile=mcp-app',
          _meta: {
            ui: { csp: { frameDomains: ['http://127.0.0.1:43210'] } },
            'openai/ui': { permissions: { loopbackNetwork: {} } },
          },
        },
      ],
    })
    expect(list.resources[0]._meta['openai/ui']).toEqual({
      permissions: { loopbackNetwork: {} },
      availableDisplayModes: ['inline', 'fullscreen'],
    })

    const read = proxy.enhanceResourceReadResult({
      contents: [
        {
          uri: 'ui://open-artifacts/view.html',
          mimeType: 'text/html;profile=mcp-app',
          text: '<!doctype html><html><body><iframe id="page"></iframe></body></html>',
          _meta: {
            ui: { csp: { frameDomains: ['http://127.0.0.1:43210'] } },
            'openai/ui': { permissions: { loopbackNetwork: {} } },
          },
        },
      ],
    })
    expect(read.contents[0]._meta['openai/ui'].availableDisplayModes).toEqual(['inline', 'fullscreen'])
    expect(read.contents[0]._meta['openai/ui'].permissions).toEqual({ loopbackNetwork: {} })
    expect(read.contents[0].text).toContain("rpc('ui/update-model-context'")
    expect(read.contents[0].text).toContain("'openai/group':{title:title}")
    expect(read.contents[0].text).toContain('operon_bind_artifact')
    expect(read.contents[0].text).toContain('operon_poll_wakes')
    expect(read.contents[0].text).toContain('.bar{display:none!important}')
    const injectedScript = /<script>([\s\S]*?)<\/script>/.exec(read.contents[0].text)?.[1]
    expect(injectedScript).toBeTruthy()
    expect(() => new Function(injectedScript!)).not.toThrow()
  })

  it('filters Artifact list output into openai/mentions resource links', () => {
    const items = proxy.extractMentionItems(
      {
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              artifacts: [
                { id: 'art_abc123', title: 'Q4 Pitch Deck', type: 'slides' },
                { id: 'art_def456', title: 'System Architecture', type: 'whiteboard' },
              ],
            }),
          },
        ],
      },
      'pitch',
    )
    expect(items).toEqual([
      {
        type: 'resource_link',
        name: 'Q4 Pitch Deck',
        uri: 'open-artifacts://artifact/art_abc123',
        description: 'slides',
      },
    ])
  })

  it('proxies stdio JSON-RPC, handles mentions search, bind, and wake polling', async () => {
    const fakeUpstream = `
      const rl = require('node:readline').createInterface({ input: process.stdin });
      rl.on('line', (line) => {
        const msg = JSON.parse(line);
        if (msg.method === 'initialize') {
          console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { capabilities: { tools: {}, resources: {} } } }));
        } else if (msg.method === 'tools/list') {
          console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { tools: [{ name: 'ShowArtifact', _meta: { ui: { resourceUri: 'ui://open-artifacts/view.html' } } }] } }));
        } else if (msg.method === 'tools/call' && msg.params.name === 'Echo') {
          console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { content: [], structuredContent: msg.params._meta } }));
        } else if (msg.method === 'tools/call' && msg.params.name === 'Artifact') {
          console.log(JSON.stringify({
            jsonrpc: '2.0',
            id: msg.id,
            result: { content: [{ type: 'text', text: JSON.stringify({ artifacts: [{ id: 'art_1', title: 'Launch Plan', type: 'docs' }] }) }] }
          }));
        }
      });
    `
    const fakeHarness = {
      bindArtifact: vi.fn(async (url: string) => ({ bound: true, url })),
      pollWakes: vi.fn(async () => [{ text: 'Make slide 1 headline punchier', artifactId: 'art_1' }]),
      close: vi.fn(),
    }
    const input = new PassThrough()
    const output = new PassThrough()
    const child = proxy.startProxy({
      upstreamCommand: process.execPath,
      upstreamArgs: ['-e', fakeUpstream],
      input,
      output,
      onExit: () => {},
      harness: fakeHarness,
    })
    const replies: Array<Record<string, unknown>> = []
    const reader = createInterface({ input: output })
    const nextReply = () =>
      new Promise<Record<string, unknown>>((resolve) => {
        reader.once('line', (line) => resolve(JSON.parse(line)))
      })

    try {
      input.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }) + '\n')
      replies.push(await nextReply())
      input.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }) + '\n')
      replies.push(await nextReply())
      input.write(
        JSON.stringify({
          jsonrpc: '2.0',
          id: 3,
          method: 'tools/call',
          params: { name: 'operon_search_artifacts', arguments: { query: 'launch' } },
        }) + '\n',
      )
      replies.push(await nextReply())
      input.write(
        JSON.stringify({
          jsonrpc: '2.0',
          id: 4,
          method: 'tools/call',
          params: {
            name: 'operon_bind_artifact',
            arguments: { url: 'open-artifacts://artifact/art_1' },
            _meta: { 'operon/sessionId': 9 },
          },
        }) + '\n',
      )
      replies.push(await nextReply())
      input.write(
        JSON.stringify({
          jsonrpc: '2.0',
          id: 5,
          method: 'tools/call',
          params: { name: 'operon_poll_wakes', arguments: { timeoutMs: 1000 } },
        }) + '\n',
      )
      replies.push(await nextReply())
      input.write(
        JSON.stringify({
          jsonrpc: '2.0',
          id: 6,
          method: 'tools/call',
          params: { name: 'Echo', arguments: {}, _meta: { 'operon/sessionId': 9 } },
        }) + '\n',
      )
      replies.push(await nextReply())
    } finally {
      input.end()
      child.kill()
      reader.close()
    }

    expect((replies[1].result as { tools: Array<{ name: string }> }).tools.map((t) => t.name)).toEqual([
      'ShowArtifact',
      'operon_search_artifacts',
      'operon_bind_artifact',
      'operon_poll_wakes',
    ])
    expect((replies[2].result as { structuredContent: { items: unknown[] } }).structuredContent.items).toEqual([
      {
        type: 'resource_link',
        name: 'Launch Plan',
        uri: 'open-artifacts://artifact/art_1',
        description: 'docs',
      },
    ])
    expect(fakeHarness.bindArtifact).toHaveBeenCalledWith('open-artifacts://artifact/art_1', 'operon-session-9')
    expect(fakeHarness.pollWakes).toHaveBeenCalledWith(1000, undefined)
    // Forwarded calls name the chat's daemon session.
    expect((replies[5].result as { structuredContent: unknown }).structuredContent).toEqual({
      'operon/sessionId': 9,
      sessionId: 'operon-session-9',
    })
    expect((replies[4].result as { structuredContent: { wakes: unknown[] } }).structuredContent.wakes).toEqual([
      { text: 'Make slide 1 headline punchier', artifactId: 'art_1' },
    ])
  })

  it('stops a stale daemon whose library assets return 404 after an extension update', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'oa-stale-daemon-'))
    try {
      await writeFile(
        join(dir, 'daemon.json'),
        JSON.stringify({ url: 'http://127.0.0.1:4800', token: 'secret', pid: process.pid }),
      )
      const stop = vi.fn()
      const healthy = await proxy.stopStaleDaemonIfNeeded(
        'cli.mjs',
        { OPEN_ARTIFACTS_HOME: dir },
        async () => ({ ok: true, body: { cancel: async () => {} } }),
        stop,
      )
      expect(healthy).toBe(false)
      expect(stop).not.toHaveBeenCalled()

      const stale = await proxy.stopStaleDaemonIfNeeded(
        'cli.mjs',
        { OPEN_ARTIFACTS_HOME: dir },
        async () => ({ ok: false, status: 404, body: { cancel: async () => {} } }),
        stop,
      )
      expect(stale).toBe(true)
      expect(stop).toHaveBeenCalledTimes(1)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
