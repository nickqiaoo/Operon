import { SubscribeRequestSchema, UnsubscribeRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import type { AppBridge } from '@modelcontextprotocol/ext-apps/app-bridge'
import { record } from '@shared/mcp-apps'
import { z } from 'zod'
import { subscribeAppFile } from '@/lib/mcp-app-file-events'
import { readAppFile, statAppFile, writeAppFile, type AppFile } from '@/lib/mcp-app-queries'

export function bindFile(host: AppBridge, file: AppFile) {
  let version: string | undefined,
    writable = false
  let subscription: ReturnType<typeof subscribeAppFile> | undefined
  let tail = Promise.resolve()
  // Serialize reads, writes and event reconciliations. A slow write response must
  // install its ETag before handling a notification from that same write.
  function serial<T>(fn: () => Promise<T>) {
    const next = tail.then(fn)
    tail = next.then(
      () => {},
      () => {},
    )
    return next
  }
  const check = (uri: string) => {
    if (file.uri !== uri) throw Error('Unknown file resource')
  }
  host.onreadresource = ({ uri, _meta }) =>
    serial(async () => {
      check(uri)
      const data = await readAppFile(
        file,
        record(_meta?.['openai/resource'])?.representation === 'blob' ? 'blob' : 'text',
      )
      version = data.etag
      writable = data.writable
      return {
        contents: [
          {
            uri,
            ...('text' in data ? { text: data.text } : { blob: data.blob }),
            _meta: { 'openai/resource': { writable, etag: version } },
          },
        ],
      }
    })
  host.setRequestHandler(SubscribeRequestSchema, async ({ params }) => {
    check(params.uri)
    const current = (subscription ??= subscribeAppFile(file, () => {
      void serial(async () => {
        if (subscription !== current) return
        const data = await statAppFile(file)
        if (subscription !== current) return
        writable = data.writable
        const next = data.etag ?? undefined
        if (next === version) return
        await host.transport?.send({
          jsonrpc: '2.0',
          method: 'notifications/resources/updated',
          params: { uri: file.uri },
        })
        version = next
      }).catch((error) => console.warn('[mcp-apps] file update failed', error))
    }))
    try {
      await current.ready
    } catch (error) {
      if (subscription === current) subscription = undefined
      await current.close()
      throw error
    }
    return {}
  })
  host.setRequestHandler(UnsubscribeRequestSchema, async ({ params }) => {
    check(params.uri)
    const active = subscription
    subscription = undefined
    await active?.close()
    return {}
  })
  host.setRequestHandler(
    z.object({
      method: z.literal('openai/resources/write'),
      params: z.object({
        uri: z.string(),
        text: z.string().optional(),
        blob: z.string().optional(),
        ifMatch: z.string().optional(),
      }),
    }),
    ({ params: { uri, ...data } }) =>
      serial(async () => {
        check(uri)
        if (!writable) throw Error('Read the writable file first')
        const result = await writeAppFile(file, data)
        if (result.outcome === 'saved') version = result.etag
        return result
      }),
  )
  return () => {
    const active = subscription
    subscription = undefined
    void active?.close().catch((error) => console.warn('[mcp-apps] unwatch failed', error))
  }
}
