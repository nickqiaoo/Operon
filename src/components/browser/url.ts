/**
 * Turns what someone typed into an address bar into a URL: kept as-is with a
 * scheme, a web search when it has spaces, otherwise a bare host (https, or
 * http for local addresses, which rarely have TLS).
 */
export function normalizeUrl(input: string): string {
  const trimmed = input.trim()
  if (trimmed.length === 0) return ''
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) || trimmed.startsWith('about:')) return trimmed
  if (/\s/.test(trimmed) || !looksLikeAddress(trimmed)) {
    return `https://www.google.com/search?q=${encodeURIComponent(trimmed)}`
  }
  return `${isLocalHost(trimmed) ? 'http' : 'https'}://${trimmed}`
}

const isLocalHost = (input: string): boolean =>
  /^(localhost|127\.\d+\.\d+\.\d+|0\.0\.0\.0|\[::1\]|[\w-]+\.local)(:\d+)?(\/|$)/i.test(input)

// The common ones, so "notes.md" reads as a file and "example.com" as a site.
const KNOWN_TLDS = new Set([
  'com',
  'org',
  'net',
  'io',
  'dev',
  'ai',
  'app',
  'co',
  'cn',
  'top',
  'me',
  'so',
  'gg',
  'xyz',
  'edu',
  'gov',
  'info',
  'tech',
  'site',
  'cc',
  'tv',
  'us',
  'uk',
  'jp',
  'de',
  'fr',
  'page',
  'sh',
  'run',
  'cloud',
  'link',
  'fm',
  'im',
  'ly',
  'to',
  'vercel',
  'pages',
])

/**
 * Whether the input reads as a web address rather than a file name or a search:
 * a scheme, a local host, an IP, a port, a path after the host, or a known TLD.
 */
export function looksLikeAddress(input: string): boolean {
  const trimmed = input.trim()
  if (trimmed.length === 0 || /\s/.test(trimmed)) return false
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) || trimmed.startsWith('about:')) return true
  if (isLocalHost(trimmed)) return true
  if (/^\d{1,3}(\.\d{1,3}){3}(:\d+)?(\/|$)/.test(trimmed)) return true
  const host = /^([\w-]+(?:\.[\w-]+)+)(:\d+)?(\/.*)?$/.exec(trimmed)
  if (host == null) return false
  if (host[2] != null || host[3] != null) return true
  const tld = host[1].split('.').pop()?.toLowerCase() ?? ''
  return KNOWN_TLDS.has(tld)
}

/** How the address bar shows a page at rest: no scheme, no lone trailing slash. */
export function displayUrl(url: string): string {
  return url.replace(/^https?:\/\//i, '').replace(/^([^/?#]+)\/$/, '$1')
}
