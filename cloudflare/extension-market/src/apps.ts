interface AssetBinding {
  fetch(input: Request | URL | string, init?: RequestInit): Promise<Response>
}

interface R2ObjectBody {
  body: ReadableStream
  size: number
  httpEtag?: string
  httpMetadata?: { contentType?: string }
}

interface R2Bucket {
  get(key: string): Promise<R2ObjectBody | null>
  head(key: string): Promise<Omit<R2ObjectBody, 'body'> | null>
}

interface Env {
  ASSETS: AssetBinding
  BUCKET?: R2Bucket
}

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, If-None-Match',
}

const SAFE_KEY = /^[\w.-]+$/

function withCors(response: Response, extra?: Record<string, string>): Response {
  const headers = new Headers(response.headers)
  for (const [k, v] of Object.entries(CORS_HEADERS)) headers.set(k, v)
  if (extra) {
    for (const [k, v] of Object.entries(extra)) headers.set(k, v)
  }
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers })
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS_HEADERS })
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response('Method Not Allowed', { status: 405, headers: CORS_HEADERS })
    }

    const url = new URL(request.url)
    const key = url.pathname.slice('/apps/'.length)
    if (!key || !SAFE_KEY.test(key)) {
      return new Response('Not Found', { status: 404, headers: CORS_HEADERS })
    }

    // Serve index.json and small archives directly from static Assets.
    const asset = await env.ASSETS.fetch(request)
    if (asset.status !== 404) {
      const cacheControl =
        key === 'index.json' ? 'public, max-age=60, stale-while-revalidate=300' : 'public, max-age=31536000, immutable'
      return withCors(asset, { 'Cache-Control': cacheControl })
    }

    // Large archives (>= 24 MiB, exceeding Workers Static Assets' 25 MiB limit) live in R2.
    if (!env.BUCKET) return new Response('Not Found', { status: 404, headers: CORS_HEADERS })

    if (request.method === 'HEAD') {
      const meta = await env.BUCKET.head(key)
      if (!meta) return new Response('Not Found', { status: 404, headers: CORS_HEADERS })
      const headers = new Headers(CORS_HEADERS)
      headers.set('Content-Type', meta.httpMetadata?.contentType || 'application/zip')
      headers.set('Content-Length', String(meta.size))
      headers.set('Cache-Control', 'public, max-age=31536000, immutable')
      if (meta.httpEtag) headers.set('ETag', meta.httpEtag)
      return new Response(null, { status: 200, headers })
    }

    const object = await env.BUCKET.get(key)
    if (!object) return new Response('Not Found', { status: 404, headers: CORS_HEADERS })
    const headers = new Headers(CORS_HEADERS)
    headers.set('Content-Type', object.httpMetadata?.contentType || 'application/zip')
    headers.set('Content-Length', String(object.size))
    headers.set('Cache-Control', 'public, max-age=31536000, immutable')
    if (object.httpEtag) headers.set('ETag', object.httpEtag)
    return new Response(object.body, { status: 200, headers })
  },
} satisfies { fetch(request: Request, env: Env): Promise<Response> }
