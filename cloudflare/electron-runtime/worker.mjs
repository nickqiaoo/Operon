// Expose only versioned Electron archives. The bucket has no public domain.
export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url)
    if (
      request.method !== 'GET' ||
      !/^\/electron\/\d+\.\d+\.\d+-operon\.\d+\/electron-darwin-(arm64|x64)\.zip$/.test(pathname)
    ) {
      return new Response(null, { status: 404 })
    }
    const token = /^Bearer ([0-9a-f]{64})$/.exec(request.headers.get('authorization') ?? '')?.[1]
    if (!token || !env.TOKEN_SHA256) return new Response(null, { status: 401 })
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token))
    const hex = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
    if (hex !== env.TOKEN_SHA256) return new Response(null, { status: 401 })

    const archive = await env.BUCKET.get(pathname.slice(1))
    if (!archive) return new Response(null, { status: 404 })
    return new Response(archive.body, {
      headers: { 'Content-Type': 'application/zip', 'Cache-Control': 'private, no-store' },
    })
  },
}
