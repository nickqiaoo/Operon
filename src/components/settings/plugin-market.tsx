import { FormattedMessage } from 'react-intl'
import { type AppExtension } from '@/lib/app-extension-queries'
import type { OperonMarketplaceDetailsDTO, OperonMarketplaceEntryDTO } from '@/types/plugin'
import { StatusBadge } from '@/components/ui/status-badge'

export const errorMessage = (e: unknown): string | null =>
  e == null ? null : e instanceof Error ? e.message : String(e)

export const APP_EXTENSION_SOURCE_PREFIX = 'app-extension:'

// ── View model + grouping helpers ────────────────────────────────────────────
export interface MarketEntryView {
  entry: OperonMarketplaceEntryDTO
  name: string
  description?: string
  logoUrl?: string
  brandColor?: string
  category: string
  requiresAuth: boolean
  installed: boolean
  appExtension?: AppExtension
  outdated?: boolean
}

export function ConnectorSupportBadge({
  support,
}: {
  support: NonNullable<OperonMarketplaceEntryDTO['connectorSupport']>
}) {
  if (support === 'supported') return null
  const label =
    support === 'setup-required' ? (
      <FormattedMessage id="settings.plugins.setupRequired" defaultMessage="Setup required" />
    ) : support === 'adapter-required' ? (
      <FormattedMessage id="settings.plugins.adapterRequired" defaultMessage="Adapter required" />
    ) : (
      <FormattedMessage id="settings.plugins.unsupported" defaultMessage="Unsupported" />
    )
  return <StatusBadge tone="warn">{label}</StatusBadge>
}

export function toView(
  entry: OperonMarketplaceEntryDTO,
  details: OperonMarketplaceDetailsDTO | undefined,
  installed: boolean,
): MarketEntryView {
  return {
    entry,
    name: details?.displayName ?? entry.displayName,
    description: details?.description ?? entry.description,
    logoUrl: details?.logoUrl,
    brandColor: details?.brandColor,
    category: deriveCategory(entry),
    requiresAuth: requiresAuth(entry),
    installed,
  }
}

// Well-known OAuth/API connectors whose plugins prompt for authorization. This is a client-side
// heuristic until the marketplace surfaces real auth metadata (see planned OAuth MCP support).
const AUTH_CONNECTORS = [
  'linear',
  'github',
  'gitlab',
  'google',
  'gmail',
  'gcal',
  'calendar',
  'drive',
  'notion',
  'slack',
  'atlassian',
  'jira',
  'confluence',
  'figma',
  'netlify',
  'vercel',
  'sentry',
  'stripe',
  'hubspot',
  'salesforce',
  'asana',
  'trello',
  'airtable',
  'dropbox',
  'box',
  'zoom',
  'intercom',
  'oauth',
]

export function requiresAuth(entry: OperonMarketplaceEntryDTO): boolean {
  const haystack = [entry.id, entry.displayName, entry.description ?? '', ...(entry.keywords ?? [])]
    .join(' ')
    .toLowerCase()
  return AUTH_CONNECTORS.some((c) => haystack.includes(c))
}

function deriveCategory(entry: OperonMarketplaceEntryDTO): string {
  const first = entry.keywords?.[0]
  if (!first) return 'Other'
  return first.charAt(0).toUpperCase() + first.slice(1)
}

export interface Shelf {
  /** Doubles as the React key. For `category` shelves it is also the rendered label. */
  title: string
  /** Fixed shelves are translated at render; `category` titles come from marketplace keywords. */
  kind: 'featured' | 'all' | 'more' | 'category' | 'results'
  items: MarketEntryView[]
}

/** Case-insensitive match on name, id, description and keywords; every word must appear. */
export function filterViews(views: MarketEntryView[], query: string): MarketEntryView[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  if (words.length === 0) return views
  return views.filter((v) => {
    const haystack = [v.name, v.entry.id, v.description ?? '', v.category, ...(v.entry.keywords ?? [])]
      .join(' ')
      .toLowerCase()
    return words.every((w) => haystack.includes(w))
  })
}

/**
 * Group entries into gallery shelves. A "Featured" shelf comes first (tier-flagged entries, else the
 * first few), then category shelves derived from keywords. When categories are too sparse to be
 * useful, everything falls into a single "All plugins" shelf so the gallery never looks fragmented.
 */
export function groupIntoShelves(views: MarketEntryView[]): Shelf[] {
  if (views.length === 0) return []

  const FEATURED_TIERS = new Set(['featured', 'official', 'verified', 'recommended'])
  let featured = views.filter((v) => v.entry.tier && FEATURED_TIERS.has(v.entry.tier.toLowerCase()))
  if (featured.length === 0) featured = views.slice(0, Math.min(6, views.length))
  const featuredSet = new Set(featured.map((v) => v.entry.source))
  const rest = views.filter((v) => !featuredSet.has(v.entry.source))

  const byCategory = new Map<string, MarketEntryView[]>()
  for (const v of rest) {
    const list = byCategory.get(v.category) ?? []
    list.push(v)
    byCategory.set(v.category, list)
  }
  const namedCategories = [...byCategory.keys()].filter((c) => c !== 'Other')

  const shelves: Shelf[] = []
  if (featured.length > 0) shelves.push({ title: 'Featured', kind: 'featured', items: featured })

  // Not enough real categories to be worth splitting — keep the tail in one shelf.
  if (namedCategories.length < 2) {
    if (rest.length > 0) shelves.push({ title: 'All plugins', kind: 'all', items: rest })
    return shelves
  }

  for (const [title, items] of [...byCategory.entries()].sort((a, b) => b[1].length - a[1].length)) {
    const isOther = title === 'Other'
    shelves.push({ title: isOther ? 'More' : title, kind: isOther ? 'more' : 'category', items })
  }
  return shelves
}
