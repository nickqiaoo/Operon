// A local installation has no marketplace suffix. Marketplace installations keep their qualified ID.
export function parseAppLink(raw: string) {
  try {
    const url = new URL(raw)
    if (url.protocol !== 'operon:' || url.host !== 'plugins' || url.username || url.password || url.hash) return
    const path = url.searchParams.get('path') ?? '/'
    if (!path.startsWith('/') || path.startsWith('//') || path.includes('#')) return
    const match = /^\/([\w.-]+(?:@[\w.-]+)?)\/app\/([\w.-]+)$/.exec(decodeURIComponent(url.pathname))
    if (match) return { plugin: match[1], tool: match[2], path }
  } catch {
    return
  }
}
