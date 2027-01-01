import { useContext, useState } from 'react'
import { FormattedMessage } from 'react-intl'
import { QueryClientContext, useQuery } from '@tanstack/react-query'
import {
  ChevronDownIcon,
  ClipboardIcon,
  FileTextIcon,
  MessageSquareTextIcon,
  MousePointerClickIcon,
  Package,
  TextQuoteIcon,
} from 'lucide-react'
import type { McpAppInfo } from '@shared/mcp-apps'
import { SkillIcon } from '@/components/icons/SkillIcon'
import { UserMessageText } from './UserMessageText'
import { AppIcon } from '@/components/mcp-apps/AppIcon'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { MarkdownRenderer } from '@/components/ui/markdown-renderer'
import { useChatNodeId } from '@/lib/chat-api-context'
import {
  parseContextBlocks,
  partitionContextBlocks,
  type CardBlockKind,
  type CardBlockView,
  type MentionBlockView,
} from '@/lib/context-blocks'
import { appCatalog } from '@/lib/mcp-app-queries'
import { installedPluginsOn } from '@/lib/plugin-queries'
import { cn } from '@/lib/utils'
import type { OperonPluginDTO } from '@/types/plugin'

/**
 * The context a user sent along with a prompt — selected text, a line comment,
 * a browser annotation, a paste — rendered as compact cards at the top of the
 * bubble instead of the raw `[File: …]` markup the model receives.
 *
 * Plugin and MCP App `@` mentions render inline alongside the prompt text as
 * borderless icon + tinted label tokens (`UserMentionTags`).
 */

const ICONS: Record<CardBlockKind, typeof TextQuoteIcon> = {
  'selected-text': TextQuoteIcon,
  'line-comment': MessageSquareTextIcon,
  annotation: MousePointerClickIcon,
  'pasted-text': ClipboardIcon,
  file: FileTextIcon,
}

function BlockLabel({ kind }: { kind: CardBlockKind }) {
  switch (kind) {
    case 'selected-text':
      return <FormattedMessage id="editor.context.selectedText" defaultMessage="Selected text" />
    case 'line-comment':
      return <FormattedMessage id="editor.context.lineComment" defaultMessage="Line comment" />
    case 'annotation':
      return <FormattedMessage id="editor.context.annotation" defaultMessage="Annotation" />
    case 'pasted-text':
      return <FormattedMessage id="editor.context.pastedText" defaultMessage="Pasted text" />
    case 'file':
      return <FormattedMessage id="editor.context.file" defaultMessage="File" />
  }
}

/** First non-empty line, unquoted, for the collapsed header of a location-less block. */
function firstLine(content: string): string {
  const line = content
    .split('\n')
    .map((l) => l.replace(/^>\s?/, '').trim())
    .find((l) => l.length > 0)
  return line ?? ''
}

function findMentionIcon(
  view: MentionBlockView,
  plugins: readonly OperonPluginDTO[] | undefined,
  apps: readonly McpAppInfo[] | undefined,
): string | undefined {
  const { pluginId, app, name } = view.mention
  const appLower = app.toLowerCase()
  const matchedPlugin = plugins?.find(
    (p) => (pluginId && p.id === pluginId) || p.displayName.toLowerCase() === appLower,
  )
  if (matchedPlugin?.logo) return matchedPlugin.logo

  const targetPluginId = matchedPlugin?.id ?? pluginId
  const matchedApp = apps?.find(
    (a) =>
      Boolean(a.icon) &&
      ((targetPluginId && a.pluginId === targetPluginId) ||
        a.title?.toLowerCase() === appLower ||
        a.id.toLowerCase() === appLower ||
        (view.kind === 'plugin-mention' && a.title?.toLowerCase() === name.toLowerCase())),
  )
  return matchedApp?.icon
}

function MentionTagItems({
  views,
  resolveIcon,
}: {
  views: readonly MentionBlockView[]
  resolveIcon?: (view: MentionBlockView) => string | undefined
}) {
  return (
    <>
      {views.map((view, index) => {
        const icon = resolveIcon?.(view)
        const isPlugin = view.kind === 'plugin-mention'
        return (
          <span
            key={`${view.kind}-${view.mention.app}-${view.mention.name}-${index}`}
            title={isPlugin ? view.mention.name : `${view.mention.app}: ${view.mention.name}`}
            data-testid={isPlugin ? 'message-plugin-mention-chip' : 'message-app-mention-chip'}
            className="inline-flex max-w-full items-baseline gap-1 text-[0.9rem] font-medium leading-relaxed text-status-info phone:text-[17px] phone:leading-[1.4]"
          >
            {icon ? (
              <AppIcon src={icon} className="size-4 shrink-0 self-center" />
            ) : isPlugin ? (
              <Package className="size-3.5 shrink-0 self-center" />
            ) : (
              <AppIcon src={undefined} className="size-3.5 shrink-0 self-center text-status-info" />
            )}
            <span className="min-w-0 max-w-[240px] truncate">{view.mention.name}</span>
          </span>
        )
      })}
    </>
  )
}

function MentionTagsWithIcons({ views }: { views: readonly MentionBlockView[] }) {
  const nodeId = useChatNodeId()
  const pluginsQuery = useQuery(installedPluginsOn(nodeId))
  const appsQuery = useQuery(appCatalog(nodeId))
  return (
    <MentionTagItems views={views} resolveIcon={(view) => findMentionIcon(view, pluginsQuery.data, appsQuery.data)} />
  )
}

/**
 * Inline plugin/app mention tags rendered directly inside the user bubble's
 * baseline-aligned text row (no box or border).
 */
function UserMentionTags({ views }: { views: readonly MentionBlockView[] }) {
  const queryClient = useContext(QueryClientContext)
  if (views.length === 0) return null
  if (!queryClient) return <MentionTagItems views={views} />
  return <MentionTagsWithIcons views={views} />
}

function TranscriptQuote({ content }: { content: string }) {
  return (
    <Collapsible className="min-w-0">
      <CollapsibleTrigger className="group/quote flex cursor-pointer items-center gap-1.5 rounded-md bg-tint/10 px-2 py-1 text-xs font-medium text-tint hover:bg-tint/15 phone:text-sm group-data-[variant=brand]/bubble:bg-white/15 group-data-[variant=brand]/bubble:text-white">
        <TextQuoteIcon className="size-4" />
        <FormattedMessage id="editor.selectedText.quoteChip" defaultMessage="Quote" />
        <ChevronDownIcon className="size-3.5 opacity-70 transition-transform group-data-[state=open]/quote:rotate-180" />
      </CollapsibleTrigger>
      <CollapsibleContent className="mt-1 max-h-56 overflow-auto whitespace-pre-wrap break-words border-l-2 border-current/25 pl-2 text-sm leading-relaxed opacity-80">
        {content.replace(/^> /gm, '')}
      </CollapsibleContent>
    </Collapsible>
  )
}

function ContextBlockCard({ view }: { view: CardBlockView }) {
  const [open, setOpen] = useState(false)
  const Icon = ICONS[view.kind]
  const detail = view.location ?? firstLine(view.content)
  const hasBody = view.content.trim().length > 0

  return (
    <Collapsible
      open={open}
      onOpenChange={setOpen}
      // Sits on the user bubble (bg-secondary), so it steps back toward the
      // canvas colour to read as an inset rather than another bubble.
      className="w-full min-w-0 rounded-lg border border-border/50 bg-background/60 dark:border-border/35"
    >
      <CollapsibleTrigger asChild>
        <button
          type="button"
          disabled={!hasBody}
          className="flex w-full min-w-0 cursor-pointer items-center gap-2 px-2.5 py-1.5 text-left text-xs disabled:cursor-default"
        >
          <Icon className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="shrink-0 font-medium">
            <BlockLabel kind={view.kind} />
          </span>
          {detail && (
            <span className="min-w-0 truncate font-mono text-[11px] text-muted-foreground" title={detail}>
              {detail}
            </span>
          )}
          {hasBody && (
            <ChevronDownIcon
              className={cn(
                'ml-auto size-3.5 shrink-0 text-muted-foreground/70 transition-transform',
                open && 'rotate-180',
              )}
            />
          )}
        </button>
      </CollapsibleTrigger>
      {hasBody && (
        <CollapsibleContent className="max-h-72 overflow-auto border-t border-border/40 px-3 py-2">
          {view.markdown ? (
            <MarkdownRenderer content={view.content} className="text-xs" />
          ) : (
            <pre className="whitespace-pre-wrap break-words font-mono text-xs leading-relaxed">{view.content}</pre>
          )}
        </CollapsibleContent>
      )}
    </Collapsible>
  )
}

function UserContextBlocks({ cards }: { cards: readonly CardBlockView[] }) {
  if (cards.length === 0) return null

  return (
    <div className="flex w-full min-w-0 flex-col gap-1.5">
      {cards.map((view, index) =>
        view.kind === 'selected-text' && !view.location ? (
          <TranscriptQuote key={index} content={view.content} />
        ) : (
          <ContextBlockCard key={`${view.kind}-${view.location ?? index}-${index}`} view={view} />
        ),
      )}
    </div>
  )
}

const skillTagPattern = /\[skill:([\w-]+)\]/g

function parseSkillTags(text: string): { skills: string[]; cleanText: string } {
  const skills: string[] = []
  const cleanText = text
    .replace(skillTagPattern, (_, name: string) => {
      skills.push(name)
      return ''
    })
    .trim()
  return { skills, cleanText }
}

function SkillTag({ name }: { name: string }) {
  // items-baseline + a self-centered icon keeps the tag's baseline on its text,
  // so it still lines up with the message text beside it (the parent row is
  // baseline-aligned, and a leading svg would otherwise set the baseline).
  return (
    <span className="inline-flex max-w-full items-baseline gap-1 text-[0.9rem] font-medium leading-relaxed text-status-info phone:text-[17px] phone:leading-[1.4]">
      <SkillIcon className="size-4 shrink-0 self-center" />
      <span className="min-w-0 max-w-[240px] truncate">{name}</span>
    </span>
  )
}

/** The words the user typed, without the quotes, mentions and skills sent along: what Copy takes from the bubble. */
export function userMessageWords(text: string, steer?: boolean): string {
  return parseSkillTags(parseContextBlocks(text, { steer }).body).cleanText
}

export function UserMessageWithContext({
  text,
  steer,
  botBubble,
}: {
  text: string
  steer?: boolean
  botBubble?: boolean
}) {
  const { blocks, body, comments } = parseContextBlocks(text, { steer })
  const { cards, mentions } = partitionContextBlocks(blocks)
  if (comments) {
    return (
      <>
        <UserContextBlocks cards={cards} />
        {mentions.length > 0 && (
          <div className="flex items-baseline flex-wrap gap-x-1.5 gap-y-1">
            <UserMentionTags views={mentions} />
          </div>
        )}
        {comments.map((comment, index) => (
          <div key={index} className="flex items-baseline flex-wrap gap-x-1.5 gap-y-1">
            <UserMentionTags views={partitionContextBlocks([comment.block]).mentions} />
            {comment.body && <UserMessageText text={comment.body} />}
          </div>
        ))}
      </>
    )
  }
  const { skills, cleanText } = parseSkillTags(body)
  return (
    <>
      <UserContextBlocks cards={cards} />
      {mentions.length > 0 || skills.length > 0 ? (
        <div className="flex items-baseline flex-wrap gap-x-1.5 gap-y-1">
          <UserMentionTags views={mentions} />
          {skills.map((name) => (
            <SkillTag key={name} name={name} />
          ))}
          {cleanText && <UserMessageText text={cleanText} />}
        </div>
      ) : (
        body && (botBubble ? <span className="whitespace-pre-wrap">{body}</span> : <UserMessageText text={body} />)
      )}
    </>
  )
}
