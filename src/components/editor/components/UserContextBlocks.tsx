import { useContext, useState } from 'react';
import { FormattedMessage } from 'react-intl';
import { QueryClientContext, useQuery } from '@tanstack/react-query';
import {
  ChevronDownIcon,
  ClipboardIcon,
  FileTextIcon,
  MessageSquareTextIcon,
  MousePointerClickIcon,
  Package,
  TextQuoteIcon,
} from 'lucide-react';
import type { McpAppInfo } from '@shared/mcp-apps';
import { AppIcon } from '@/components/mcp-apps/AppIcon';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { MarkdownRenderer } from '@/components/ui/markdown-renderer';
import { useChatNodeId } from '@/lib/chat-api-context';
import {
  type CardBlockKind,
  type CardBlockView,
  type MentionBlockView,
} from '@/lib/context-blocks';
import { appCatalog } from '@/lib/mcp-app-queries';
import { installedPluginsOn } from '@/lib/plugin-queries';
import { cn } from '@/lib/utils';
import type { OperonPluginDTO } from '@/types/plugin';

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
};

function BlockLabel({ kind }: { kind: CardBlockKind }) {
  switch (kind) {
    case 'selected-text':
      return <FormattedMessage id="editor.context.selectedText" defaultMessage="Selected text" />;
    case 'line-comment':
      return <FormattedMessage id="editor.context.lineComment" defaultMessage="Line comment" />;
    case 'annotation':
      return <FormattedMessage id="editor.context.annotation" defaultMessage="Annotation" />;
    case 'pasted-text':
      return <FormattedMessage id="editor.context.pastedText" defaultMessage="Pasted text" />;
    case 'file':
      return <FormattedMessage id="editor.context.file" defaultMessage="File" />;
  }
}

/** First non-empty line, unquoted, for the collapsed header of a location-less block. */
function firstLine(content: string): string {
  const line = content
    .split('\n')
    .map((l) => l.replace(/^>\s?/, '').trim())
    .find((l) => l.length > 0);
  return line ?? '';
}

function findMentionIcon(
  view: MentionBlockView,
  plugins: readonly OperonPluginDTO[] | undefined,
  apps: readonly McpAppInfo[] | undefined,
): string | undefined {
  const { pluginId, app, name } = view.mention;
  const appLower = app.toLowerCase();
  const matchedPlugin = plugins?.find(
    (p) => (pluginId && p.id === pluginId) || p.displayName.toLowerCase() === appLower,
  );
  if (matchedPlugin?.logo) return matchedPlugin.logo;

  const targetPluginId = matchedPlugin?.id ?? pluginId;
  const matchedApp = apps?.find(
    (a) =>
      Boolean(a.icon) &&
      ((targetPluginId && a.pluginId === targetPluginId) ||
        a.title?.toLowerCase() === appLower ||
        a.id.toLowerCase() === appLower ||
        (view.kind === 'plugin-mention' && a.title?.toLowerCase() === name.toLowerCase())),
  );
  return matchedApp?.icon;
}

function MentionTagItems({
  views,
  resolveIcon,
}: {
  views: readonly MentionBlockView[];
  resolveIcon?: (view: MentionBlockView) => string | undefined;
}) {
  return (
    <>
      {views.map((view, index) => {
        const icon = resolveIcon?.(view);
        const isPlugin = view.kind === 'plugin-mention';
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
        );
      })}
    </>
  );
}

function MentionTagsWithIcons({ views }: { views: readonly MentionBlockView[] }) {
  const nodeId = useChatNodeId();
  const pluginsQuery = useQuery(installedPluginsOn(nodeId));
  const appsQuery = useQuery(appCatalog(nodeId));
  return (
    <MentionTagItems
      views={views}
      resolveIcon={(view) => findMentionIcon(view, pluginsQuery.data, appsQuery.data)}
    />
  );
}

/**
 * Inline plugin/app mention tags rendered directly inside the user bubble's
 * baseline-aligned text row (no box or border).
 */
export function UserMentionTags({ views }: { views: readonly MentionBlockView[] }) {
  const queryClient = useContext(QueryClientContext);
  if (views.length === 0) return null;
  if (!queryClient) return <MentionTagItems views={views} />;
  return <MentionTagsWithIcons views={views} />;
}

function ContextBlockCard({ view }: { view: CardBlockView }) {
  const [open, setOpen] = useState(false);
  const Icon = ICONS[view.kind];
  const detail = view.location ?? firstLine(view.content);
  const hasBody = view.content.trim().length > 0;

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
                'ml-auto size-3.5 shrink-0 text-muted-foreground/60 transition-transform',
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
  );
}

export function UserContextBlocks({ cards, className }: { cards: readonly CardBlockView[]; className?: string }) {
  if (cards.length === 0) return null;

  return (
    <div className={cn('flex w-full min-w-0 flex-col gap-1.5', className)}>
      {cards.map((view, index) => (
        <ContextBlockCard key={`${view.kind}-${view.location ?? index}-${index}`} view={view} />
      ))}
    </div>
  );
}
