import { createHighlightsPlugin } from '@pierre/words/highlights'
import { defaultUrlTransform, escapeHtml } from '@pierre/words/html'
import { Markdown, type Components, type PluginConfig, type ReactiveIslands } from '@pierre/words/react'
import { PIERRE_HIGHLIGHTS_THEME } from '@shared/tool-rendering/pierre-theme'
import GithubSlugger from 'github-slugger'
import { createPortal } from 'react-dom'
import { lazy, memo, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { CITATION_TOKEN_RE, parseCitationPath } from '@/lib/file-citation'
import openArtifactsLogo from '../../../server/src/builtin-plugins/open-artifacts/assets/icon.svg'
import { parseAppLink } from '@shared/mcp-app-link'
import { decodeOperonAppHref, encodeOperonAppHref, localFileHref, useMarkdownLinkHandler } from '@/lib/markdown-links'
import { FileCitationChip } from '@/components/editor/FileCitationChip'
import { matchGithubLink, type GithubLinkRef } from '@/lib/github-links'
import { GithubIcon } from '@/components/icons/GithubIcon'
import { LinearIcon } from '@/components/icons/LinearIcon'
import { GithubLinkChip } from './github-link-chip'
import { MARKDOWN_INLINE_HTML, prepareMarkdownHtml } from '@/lib/markdown-html'
import { locateMarkdownLine } from '@/lib/markdown-line-target'
import { prepareVisualizations } from '@/lib/visualize'
import { findMention, MENTION_BASE_CLASS, mentionPattern, type MarkdownMention } from '@/lib/markdown-mentions'
import type { RichMarkdownProps } from './rich-markdown'
import { UiBlock } from './ui-block'
import { ReviewFindings } from '@/components/code-review/ReviewFindings'
import type { UiProgram } from '@shared/ui-program'
import './markdown-blocks.css'

const MermaidBlock = lazy(() => import('./mermaid-block'))
const MarkdownHtmlBlock = lazy(() => import('./markdown-html-block'))
const VisualizeBlock = lazy(() => import('./visualize-block'))

// Words owns the surrounding markup. An island preserves the iframe and its
// interactive state as more prose streams in or the block is replaced.
const chatIslands: ReactiveIslands = {
  visualize: {
    fallback: '',
    render: ({ source }) =>
      typeof source === 'string' ? (
        <Suspense>
          <VisualizeBlock source={source} />
        </Suspense>
      ) : null,
  },
}

const code = PIERRE_HIGHLIGHTS_THEME ? createHighlightsPlugin({ theme: PIERRE_HIGHLIGHTS_THEME }) : undefined
const codeControls = { code: { copy: true, download: false } }
const slotAttribute = 'data-operon-markdown-slot'
const citationPattern = new RegExp(CITATION_TOKEN_RE.source, 'g')
const formattedTags = /<code\b[^>]*>[\s\S]*?<\/code>|<[^>]*>|[^<]+/g
const textBlocks = ['p', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'td', 'th'] as const
const encodedEntities = /&(amp|lt|gt|quot|#x27|#39);/g
const entities: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', '#x27': "'", '#39': "'" }

function citationSlot(token: string, rawPath: string, line: string, endLine?: string) {
  const path = parseCitationPath(rawPath.replace(encodedEntities, (_, entity: string) => entities[entity]))
  if (!path) return token
  const data = escapeHtml(JSON.stringify({ path, line: Number(line), endLine: endLine ? Number(endLine) : undefined }))
  return '<span ' + slotAttribute + '="citation" data-slot-value="' + data + '"></span>'
}

interface MentionMatcher {
  pattern: RegExp
  mentions: readonly MarkdownMention[]
}

function mentionSpan(mentions: readonly MarkdownMention[], name: string) {
  const className = [MENTION_BASE_CLASS, findMention(mentions, decodeEntities(name))?.className]
    .filter(Boolean)
    .join(' ')
  // `&#64;` rather than "@": a tight list item is formatted again by its `li`
  // hook after its `p` hook, and a literal "@" would be wrapped twice.
  return '<span data-mention class="' + escapeHtml(className) + '">&#64;' + name + '</span>'
}

function formatInlineText(html: string, citations: boolean, mentions: MentionMatcher | null) {
  const hasCitations = citations && html.includes('【F:')
  const hasMentions = mentions != null && html.includes('@')
  if (!hasCitations && !hasMentions) return html
  let inLink = false
  return html.replace(formattedTags, (part) => {
    if (part.startsWith('<')) {
      if (/^<a\b/i.test(part)) inLink = true
      else if (/^<\/a>/i.test(part)) inLink = false
      return part
    }
    const content = hasCitations ? part.replace(citationPattern, citationSlot) : part
    return hasMentions && !inLink
      ? content.replace(mentions.pattern, (_, name: string) => mentionSpan(mentions.mentions, name))
      : content
  })
}

function citeInlineCode(html: string) {
  const content = html.slice(html.indexOf('>') + 1, -'</code>'.length)
  if (!content.startsWith('【F:')) return html
  const match = [...content.matchAll(citationPattern)][0]
  return match?.[0] === content ? citationSlot(match[0], match[1], match[2], match[3]) : html
}

const anchorPattern = /^<a\b[^>]*\bhref="([^"]*)"[^>]*>([^<]*)<\/a>$/

function decodeEntities(text: string) {
  return text.replace(encodedEntities, (_, entity: string) => entities[entity])
}

function safeDecodeUri(url: string) {
  try {
    return decodeURI(url)
  } catch {
    return url
  }
}

/** A bare GitHub PR / issue URL (link text = the URL) becomes a chip; a written `[text](url)` stays a link. */
function githubAnchor(html: string) {
  const anchor = anchorPattern.exec(html)
  if (!anchor) return html
  const href = safeDecodeUri(decodeEntities(anchor[1]))
  const text = decodeEntities(anchor[2])
  if (href !== text) return html
  const match = matchGithubLink(text)
  if (!match) return html
  const data = escapeHtml(JSON.stringify(match.ref))
  return '<span ' + slotAttribute + '="github" data-slot-value="' + data + '"></span>' + escapeHtml(match.rest)
}

// Keep a real anchor so keyboard navigation, copying the URL and the shared
// external-link handler work the same as for an ordinary Markdown link.
function chatAnchor(html: string) {
  const anchor = /^<a\b[^>]*?\shref="([^"]*)"[^>]*>([\s\S]*)<\/a>$/.exec(html)
  if (!anchor) return html
  const href = decodeEntities(anchor[1])
  const appUrl = decodeOperonAppHref(href)
  const app = appUrl ? parseAppLink(appUrl) : undefined
  const artifact = app?.plugin.split('@')[0] === 'open-artifacts' && app.tool === 'ShowArtifact'
  const github = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/(pull|issues)\/(\d+)(?=[/?#]|$)/.exec(href)
  const linear = /^https:\/\/linear\.app\/[\w-]+\/issue\/([a-z][a-z0-9]*-\d+)(?=[/?#]|$)/i.exec(href)
  const text = decodeEntities(anchor[2])
  const bare = text === href || text === safeDecodeUri(href)
  // An autolink immediately followed by Chinese prose can include that prose.
  if (bare && /^https?:\/\//i.test(text)) {
    const end = text.search(/[），。！？；、】》]/)
    if (end > 0) {
      const url = escapeHtml(text.slice(0, end))
      return '<a data-markdown="a" href="' + url + '">' + url + '</a>' + escapeHtml(text.slice(end))
    }
  }
  const tail = bare && href.startsWith('https://github.com/') ? matchGithubLink(text) : null
  const shortLabel = tail
    ? (tail.ref.kind === 'pull' ? 'PR #' : 'Issue #') + tail.ref.number
    : github
      ? (github[1] === 'pull' ? 'PR #' : 'Issue #') + github[2]
      : artifact
        ? 'Open Artifact'
        : linear?.[1].toUpperCase()
  if (!shortLabel) return html
  const url = tail?.rest ? tail.ref.url : href
  const brand = artifact ? 'open-artifacts' : linear ? 'linear' : 'github'
  const icon = '<span ' + slotAttribute + '="brand" data-slot-value="' + brand + '"></span>'
  const label = bare || text === appUrl ? shortLabel : anchor[2]
  return (
    '<a data-markdown="a" href="' +
    escapeHtml(url) +
    '" title="' +
    escapeHtml(url) +
    '" class="inline-flex max-w-full items-baseline gap-1 rounded bg-muted/60 px-1.5 align-baseline text-[0.92em] no-underline hover:bg-accent-hover">' +
    icon +
    '<span class="truncate">' +
    label +
    '</span></a>' +
    escapeHtml(tail?.rest ?? '')
  )
}

function softBreaks(html: string) {
  return html.replace(/<br\b[^>]*>\n|\n/g, (part) => (part === '\n' ? '<br>\n' : part))
}

function createComponents(
  citations: boolean,
  breaks: boolean,
  githubLinks: boolean,
  chatLinks: boolean,
  mentions: MentionMatcher | null,
): Components {
  const components: Components = {
    table: (html) => '<div class="markdown-table-scroll">' + html + '</div>',
  }
  if (chatLinks) components.a = chatAnchor
  else if (githubLinks) components.a = githubAnchor
  if (citations) components.inlineCode = citeInlineCode
  const format = (html: string) => formatInlineText(html, citations, mentions)
  if (citations || mentions) {
    for (const tag of textBlocks) components[tag] = format
  }
  if (breaks) {
    components.p = (html) => softBreaks(format(html))
    components.li = (html) => format(breakListItem(html))
  }
  return components
}

function breakListItem(html: string) {
  // Paragraph hooks already handled loose lists. Restrict this to a tight
  // list item's inline content, ahead of any nested block.
  const block = html.search(/<(?:p|ol|ul|blockquote|div|pre|table)\b/)
  if (block !== -1 && html.startsWith('<p', html.indexOf('>') + 1)) return html
  if (block === -1) return softBreaks(html)
  return softBreaks(html.slice(0, block).trimEnd()) + html.slice(block)
}

const baseRenderers: NonNullable<PluginConfig['renderers']> = [
  {
    language: ['mermaid', 'operon-html', 'operon-review'],
    render: ({ code, language, isIncomplete }) => blockSlot(language, code, isIncomplete),
  },
]
const withUi: PluginConfig = {
  code,
  renderers: [
    ...baseRenderers,
    { language: 'ui', render: ({ code, isIncomplete }) => blockSlot('ui', code, isIncomplete) },
  ],
}
const withoutUi: PluginConfig = { code, renderers: baseRenderers }

function blockSlot(kind: string, source: string, incomplete: boolean) {
  const value = escapeHtml(JSON.stringify({ source, incomplete }))
  return '<div ' + slotAttribute + '="' + kind + '" data-slot-value="' + value + '"></div>'
}

interface Slot {
  key: string
  kind: string
  value: string
  container: HTMLElement
}

function allowAppUrlTransform(url: string) {
  return encodeOperonAppHref(url) ?? defaultUrlTransform(localFileHref(url) ?? url)
}

const Words = memo(Markdown)
const LONG_MARKDOWN_CHARS = 4096

export default function WordsMessageMarkdown({
  children,
  className,
  uiBlocks = false,
  uiPrograms,
  citations = false,
  headingIds = false,
  onLocalLink,
  onContentReady,
  breaks = false,
  codeControls: showControls = true,
  githubLinks = false,
  chatLinks = false,
  mentions,
  ...stream
}: RichMarkdownProps) {
  const root = useRef<HTMLDivElement>(null)
  const onClick = useMarkdownLinkHandler(onLocalLink, chatLinks)
  const [slots, setSlots] = useState<Slot[]>([])
  const slotsRef = useRef<Slot[]>([])
  const source = useMemo(
    () => prepareMarkdownHtml(uiBlocks ? prepareVisualizations(children, !!stream.isAnimating) : children),
    [children, uiBlocks, stream.isAnimating],
  )
  const long = source.length >= LONG_MARKDOWN_CHARS
  // Give settled blocks a layout pass at their real height before the browser
  // can skip them. This keeps the reading position and the chat tail stable.
  useLayoutEffect(() => {
    const scope = root.current
    if (!scope || stream.isAnimating || !long) return
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => scope.setAttribute('data-defer-markdown', ''))
    })
    return () => {
      cancelAnimationFrame(frame)
      scope.removeAttribute('data-defer-markdown')
    }
  }, [long, source, stream.isAnimating])

  const mentionMatcher = useMemo(() => {
    const pattern = mentions?.length ? mentionPattern(mentions, escapeHtml) : null
    return pattern && mentions ? { pattern, mentions } : null
  }, [mentions])
  const components = useMemo(
    () => createComponents(citations, breaks, githubLinks, chatLinks, mentionMatcher),
    [citations, breaks, githubLinks, chatLinks, mentionMatcher],
  )

  useLayoutEffect(() => {
    const scope = root.current
    if (!scope) return

    if (headingIds) {
      const slugger = new GithubSlugger()
      for (const heading of scope.querySelectorAll<HTMLElement>('h1, h2, h3, h4, h5, h6')) {
        // The placeholders carry citation metadata even before React mounts.
        const label = heading.textContent ?? ''
        const id = slugger.slug(label)
        if (heading.id !== id) heading.id = id
      }
    }

    const previous = slotsRef.current
    const next = Array.from(scope.querySelectorAll<HTMLElement>('[' + slotAttribute + ']'), (host, index) => {
      const kind = host.getAttribute(slotAttribute) ?? ''
      const value = host.dataset.slotValue ?? ''
      const key = kind + ':' + index
      const old = previous[index]
      const container =
        old?.key === key
          ? old.container
          : document.createElement(kind === 'citation' || kind === 'github' || kind === 'brand' ? 'span' : 'div')
      // Words owns the placeholder. The nested portal container is kept alive
      // when an updated pending block causes Words to replace its children.
      if (container.parentNode !== host) host.append(container)
      return old?.key === key && old.value === value ? old : { key, kind, value, container }
    })
    if (next.length !== previous.length || next.some((slot, index) => slot !== previous[index])) {
      slotsRef.current = next
      setSlots(next)
    }
  }, [
    source,
    headingIds,
    components,
    uiBlocks,
    showControls,
    stream.isAnimating,
    stream.mode,
    stream.parseIncompleteMarkdown,
  ])

  // This renderer is lazy. Only reveal a requested place once it is on the page.
  useEffect(() => {
    onContentReady?.((line) => root.current && locateMarkdownLine(root.current, children, line))
  }, [children, source, onContentReady])

  let uiOrdinal = 0
  return (
    // design-ok X1: hears the links inside, which take the keyboard themselves
    <div ref={root} onClick={onClick} data-long-markdown={long || undefined}>
      <Words
        {...stream}
        className={className}
        cjk
        math
        components={components}
        allowedHtml={MARKDOWN_INLINE_HTML}
        urlTransform={allowAppUrlTransform}
        islands={uiBlocks ? chatIslands : undefined}
        plugins={uiBlocks ? withUi : withoutUi}
        controls={showControls ? codeControls : false}
        lineNumbers={false}
      >
        {source}
      </Words>
      {slots.map((slot) => {
        const ordinal = slot.kind === 'ui' ? uiOrdinal++ : -1
        const program = uiPrograms?.find((block) => block.ordinal === ordinal)
        return createPortal(
          <MarkdownSlot slot={slot} controls={showControls} program={program} />,
          slot.container,
          slot.key,
        )
      })}
    </div>
  )
}

const MarkdownSlot = memo(function MarkdownSlot({
  slot,
  controls,
  program,
}: {
  slot: Slot
  controls: boolean
  program?: UiProgram
}) {
  if (slot.kind === 'citation') {
    const ref = JSON.parse(slot.value) as { path: string; line: number; endLine?: number }
    return <FileCitationChip {...ref} />
  }
  if (slot.kind === 'brand') {
    if (slot.value === 'open-artifacts')
      return <img src={openArtifactsLogo} alt="" className="inline-block size-3 align-baseline" />
    const Icon = slot.value === 'linear' ? LinearIcon : GithubIcon
    return <Icon className="inline-block size-3 align-baseline" />
  }
  if (slot.kind === 'github') return <GithubLinkChip link={JSON.parse(slot.value) as GithubLinkRef} />
  const { source, incomplete } = JSON.parse(slot.value) as { source: string; incomplete: boolean }
  if (slot.kind === 'ui') return <UiBlock code={source} program={program} />
  if (slot.kind === 'mermaid') {
    return (
      <Suspense>
        <MermaidBlock source={source} incomplete={incomplete} controls={controls} />
      </Suspense>
    )
  }
  if (slot.kind === 'operon-review') return <ReviewFindings source={source} incomplete={incomplete} />
  // Always sanitize legacy HTML, including an explicitly authored fence.
  let raw: unknown
  try {
    raw = JSON.parse(source)
  } catch {
    return <pre>{source}</pre>
  }
  return typeof raw === 'string' ? (
    <Suspense>
      <MarkdownHtmlBlock>{raw}</MarkdownHtmlBlock>
    </Suspense>
  ) : null
})
