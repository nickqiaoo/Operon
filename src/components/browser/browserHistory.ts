/**
 * Pages opened in the in-app browser, for the new-tab page's address
 * suggestions (title — address, with the site's icon), like a browser's own
 * history. One entry per URL; recorded on navigation, title and icon filled in
 * as the page reports them.
 *
 * Kept in localStorage on this machine only. Separate from `serverHistory`,
 * which keeps one card per local host:port for the browser's landing page.
 */
export interface BrowserHistoryEntry {
  url: string
  /** Page <title>; empty until the page reports one. */
  title: string
  favicon: string | null
  lastVisitedAt: number
  visits: number
}

const STORAGE_KEY = 'operon.browser.history'
const MAX_ENTRIES = 300

const read = (): BrowserHistoryEntry[] => {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (raw == null) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter(
      (e): e is BrowserHistoryEntry =>
        typeof e === 'object' && e != null && typeof (e as BrowserHistoryEntry).url === 'string',
    )
  } catch {
    return []
  }
}

const write = (entries: BrowserHistoryEntry[]): void => {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(entries))
  } catch {
    // quota / privacy mode: history is a convenience, not worth failing over
  }
}

const isRecordable = (url: string): boolean => /^https?:\/\//i.test(url)

/**
 * Patch the entry for `url`, creating it on a visit. `visit` bumps the count
 * and the time; title / icon updates only fill in what the page reported.
 */
function upsert(url: string, patch: Partial<Pick<BrowserHistoryEntry, 'title' | 'favicon'>>, visit: boolean): void {
  if (!isRecordable(url)) return
  const entries = read()
  const existing = entries.find((e) => e.url === url)
  if (existing == null && !visit) return
  const next: BrowserHistoryEntry = {
    url,
    title: patch.title?.trim() || existing?.title || '',
    favicon: patch.favicon !== undefined ? patch.favicon : (existing?.favicon ?? null),
    lastVisitedAt: visit ? Date.now() : (existing?.lastVisitedAt ?? Date.now()),
    visits: (existing?.visits ?? 0) + (visit ? 1 : 0),
  }
  write(
    [next, ...entries.filter((e) => e.url !== url)]
      .sort((a, b) => b.lastVisitedAt - a.lastVisitedAt)
      .slice(0, MAX_ENTRIES),
  )
}

export const recordHistoryVisit = (url: string): void => upsert(url, {}, true)
export const recordHistoryTitle = (url: string, title: string): void => upsert(url, { title }, false)
/** `data:,` is a page saying "no icon" (example.com does it); keep the globe instead. */
export const recordHistoryFavicon = (url: string, favicon: string | null): void =>
  upsert(url, { favicon: favicon != null && /^data:[^,]*,$/.test(favicon) ? null : favicon }, false)

/**
 * Entries whose title or address contains every word of `query`, best first:
 * a match at the start of the host beats one anywhere, then the most visited,
 * then the most recent.
 */
export function searchBrowserHistory(query: string, limit = 6): BrowserHistoryEntry[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  if (words.length === 0) return []
  const address = (url: string) => url.replace(/^https?:\/\/(www\.)?/i, '').toLowerCase()
  const scored = read()
    .filter((e) => {
      const haystack = `${e.title.toLowerCase()} ${address(e.url)}`
      return words.every((w) => haystack.includes(w))
    })
    .map((e) => ({ e, prefix: address(e.url).startsWith(words[0]) ? 1 : 0 }))
  scored.sort((a, b) => b.prefix - a.prefix || b.e.visits - a.e.visits || b.e.lastVisitedAt - a.e.lastVisitedAt)
  return scored.slice(0, limit).map((s) => s.e)
}

/** The icon last seen for a page's site, or null for one this browser has not opened. */
export function faviconOf(url: string): string | null {
  const host = (value: string) => {
    try {
      return new URL(value).host
    } catch {
      return null
    }
  }
  const wanted = host(url)
  return wanted == null ? null : (read().find((e) => e.favicon != null && host(e.url) === wanted)?.favicon ?? null)
}
