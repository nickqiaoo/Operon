// A local installation has no marketplace suffix. Marketplace installations keep their qualified ID.
export function parseAppLink(raw: string) {
  try {
    const url = new URL(raw)
    if (url.protocol !== 'operon:' || url.host !== 'plugins' || url.username || url.password) return
    const path = url.searchParams.get('path') ?? '/'
    if (!path.startsWith('/') || path.startsWith('//') || path.includes('#')) return
    const match = /^\/([\w.-]+(?:@[\w.-]+)?)\/app\/([\w.-]+)$/.exec(decodeURIComponent(url.pathname))
    if (!match) return
    if (url.hash && !(match[1].split('@')[0] === 'open-artifacts' && match[2] === 'ShowArtifact')) return
    return { plugin: match[1], tool: match[2], path: path + url.hash }
  } catch {
    return
  }
}
