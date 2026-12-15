import { fileCitationsToText } from '@/lib/file-citation'
import { Bot, CircleAlert, CornerDownRight, History, LayoutDashboard, Loader2, Plus, SquareTerminal, Users, X } from "lucide-react"
import googleLogo from "@/assets/logos/google.svg"
import openaiLogo from "@/assets/logos/openai.svg"
import anthropicLogo from "@/assets/logos/claude.svg"
import opencodeLogo from "@/assets/logos/opencode.svg"
import kimiLogo from "@/assets/logos/kimi.svg"
import grokLogo from "@/assets/logos/grok.svg"
import qoderLogo from "@/assets/logos/qoder.svg"
import vercelLogo from "@/assets/logos/vercel.svg"
import customLogo from "@/assets/logos/custom.svg"
import copilotLogo from "@/assets/logos/copilot.svg"
import cursorLogo from "@/assets/logos/cursor.svg"
import antigravityLogo from "@/assets/logos/antigravity.svg"

const providerLogos: Record<string, string> = {
  google: googleLogo,
  gemini: googleLogo,
  kimi: kimiLogo,
  moonshot: kimiLogo,
  moonshotai: kimiLogo,
  openai: openaiLogo,
  codex: openaiLogo,
  anthropic: anthropicLogo,
  "claude-code": anthropicLogo,
  opencode: opencodeLogo,
  grok: grokLogo,
  xai: grokLogo,
  qoder: qoderLogo,
  vercel: vercelLogo,
  custom: customLogo,
  copilot: copilotLogo,
  cursor: cursorLogo,
  antigravity: antigravityLogo,
}
import { cn } from "@/lib/utils"
import type { EditorTab } from "@/types/editor"
import { useEditorStore } from "@/stores/editor-store"
import { useStreamingStore } from "@/stores/streaming-store"
import { useChatPendingInputStore } from "@/stores/chat-pending-input-store"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { useChatHistoryList } from "@/lib/chat-queries"
import { useProviders, type ProviderSummary } from "@/lib/provider-queries"

import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { TERMINAL_CLI_LAUNCH } from "@/lib/terminal-clis"
import { useRef, useState } from "react"
import { FormattedMessage, useIntl } from "react-intl"
import { formatRelativeTime } from "@/lib/format"
import { chatKey, chatRefOfTab, chatTabId, type ChatRef } from "@/lib/chat-ref"

const NO_PROVIDERS: ProviderSummary[] = []

interface EditorTabsProps {
  tabs: EditorTab[]
  activeTabId: string
  onSelectTab: (id: string) => void
  onCloseTab: (id: string) => void
  onNewChat: (providerId: string) => void
  onNewTerminal: (providerId: string, label: string) => void
}

/**
 * Conversations fetched per request. A workspace can accumulate hundreds of
 * chats; fetching and mounting them all made opening the popover a full table
 * scan plus a few hundred rows of DOM. One page fills the 60vh panel with room
 * to spare, and scrolling to the bottom pulls the next one.
 */
const HISTORY_PAGE_SIZE = 40

const getHistoryLogo = (providerId?: string): string | undefined => {
  if (!providerId) return undefined
  return providerLogos[providerId]
}

/**
 * A subagent's icon: the provider's logo, so you can tell who is doing the work,
 * with a small "branched off" badge in the corner, so you can tell it was started
 * by another conversation. Until the tab knows its provider, a plain bot.
 */
function SubAgentIcon({ providerId, className }: { providerId?: string; className?: string }) {
  const logo = providerId ? providerLogos[providerId] : undefined
  if (!logo) return <Bot className={cn("text-status-info", className)} />
  return (
    <span className={cn("relative inline-block", className)}>
      <img src={logo} alt="" className="size-full dark:invert" />
      <span
        aria-hidden
        className="absolute -right-1.5 -bottom-1 flex size-[11px] items-center justify-center rounded-full bg-tint text-tint-fg ring-[1.5px] ring-background"
      >
        <CornerDownRight className="size-2" strokeWidth={3.5} />
      </span>
    </span>
  )
}

/**
 * Waiting-for-input / generating / unread marker for one tab. Subscribed here,
 * per tab, so a turn starting or ending re-renders this marker instead of the
 * whole tab strip.
 */
function TabStatusIndicator({ tabId, chat }: { tabId: string; chat?: ChatRef }) {
  const intl = useIntl()
  // Keyed by tab id, written by every mounted ChatPanel — including the ones the
  // user isn't looking at, which is the whole point of showing it up here.
  const streaming = useStreamingStore((s) => s.streamingTabIds.has(tabId))
  const unseen = useStreamingStore((s) => s.unseenTabIds.has(tabId))
  const needsInput = useChatPendingInputStore((s) => chat != null && s.pendingByChat.has(chatKey(chat)))
  return (
    needsInput ? (
      // Blocked on the user. Wins over the spinner: the turn is still
      // technically running, but nothing happens until someone answers.
      <span
        className="ml-1 flex shrink-0 items-center"
        title={intl.formatMessage({ id: "editor.tabs.needsInput", defaultMessage: "Waiting for your input" })}
      >
        <CircleAlert className="size-3 text-status-warn" aria-hidden />
        <span className="sr-only">
          <FormattedMessage id="editor.tabs.needsInput" defaultMessage="Waiting for your input" />
        </span>
      </span>
    ) : streaming ? (
      <span
        className="ml-1 flex shrink-0 items-center"
        title={intl.formatMessage({ id: "editor.tabs.generating", defaultMessage: "Generating…" })}
      >
        <Loader2 className="size-3 animate-spin text-tint" aria-hidden />
        <span className="sr-only">
          <FormattedMessage id="editor.tabs.generating" defaultMessage="Generating…" />
        </span>
      </span>
    ) : unseen ? (
      // Done generating, and the user hasn't come back to it yet. Cleared
      // by ChatPanel as soon as this tab becomes the active one.
      <span
        className="ml-1 flex shrink-0 items-center"
        title={intl.formatMessage({ id: "editor.tabs.unread", defaultMessage: "New reply" })}
      >
        <span className="size-1.5 rounded-full bg-status-info" aria-hidden />
        <span className="sr-only">
          <FormattedMessage id="editor.tabs.unread" defaultMessage="New reply" />
        </span>
      </span>
    ) : null
  )
}

export function EditorTabs({
  tabs,
  activeTabId,
  onSelectTab,
  onCloseTab,
  onNewChat,
  onNewTerminal,
}: EditorTabsProps) {
  const intl = useIntl()

  // Providers backing the new-tab menu (Chat + Terminal submenus). Not fetched
  // until the "+" menu first opens; the cached list stays after it closes.
  const [newTabOpen, setNewTabOpen] = useState(false)
  const { data: providers = NO_PROVIDERS } = useProviders({ enabled: newTabOpen })

  const terminalProviders = providers.filter((p) => p.id in TERMINAL_CLI_LAUNCH)


  const scrollRef = useRef<HTMLDivElement>(null)

  const handleWheel = (e: React.WheelEvent) => {
    if (scrollRef.current) {
      scrollRef.current.scrollLeft += e.deltaY
    }
  }

  return (
    // No bottom line: the titlebar above has none either, and a lone line
    // under the tabs read as a stray cut. Content below fades at its top
    // edge instead (Conversation's scroll fade).
    <div data-testid="editor-tab-strip" className="h-10 flex items-center bg-background px-2 gap-2">
      <div
        ref={scrollRef}
        onWheel={handleWheel}
        className="flex-1 min-w-0 flex items-center gap-1 overflow-x-auto scrollbar-none scroll-smooth"
        style={{ scrollbarWidth: 'none', msOverflowStyle: 'none' }}
      >
        {tabs.map((tab, index) => (
          <div
            key={tab.id}
            data-testid={`tab-${index}`}
            data-tab-active={activeTabId === tab.id ? 'true' : undefined}
            className={cn(
              "relative flex w-32 items-center py-1.5 pl-7 pr-2 text-sm cursor-pointer group transition-colors select-none border-b-[2px]",
              activeTabId === tab.id
                ? "border-tint font-semibold text-foreground bg-transparent"
                : "text-muted-foreground border-transparent hover:text-foreground/80 hover:bg-transparent"
            )}
            onClick={() => onSelectTab(tab.id)}
          >
            {tab.type === "terminal" ? (
              <img
                src={providerLogos[tab.providerId ?? "claude-code"] ?? anthropicLogo}
                alt={tab.title}
                className="absolute left-2 size-3.5 shrink-0 dark:invert"
              />
            ) : tab.isSubAgent ? (
              <SubAgentIcon providerId={tab.providerId ?? tab.provider} className="absolute left-2 size-3.5 shrink-0" />
            ) : (
              <img src={providerLogos[tab.providerId ?? tab.provider ?? 'google'] ?? googleLogo} alt="model" className="absolute left-2 size-3.5 shrink-0 dark:invert" />
            )}
            <span className="truncate font-medium">{fileCitationsToText(tab.title)}</span>
            <TabStatusIndicator tabId={tab.id} chat={chatRefOfTab(tab)} />
            {tab.closable !== false && (
              <button
                type="button"
                data-testid={`tab-close-${index}`}
                aria-label={intl.formatMessage({ id: "editor.tabs.closeAria", defaultMessage: "Close {title}" }, { title: tab.title })}
                title={intl.formatMessage({ id: "appShell.closeTab", defaultMessage: "Close tab" })}
                className={cn(
                  "absolute inset-y-0 right-0 flex w-8 items-center justify-center opacity-0 transition-opacity pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto focus-visible:opacity-100 focus-visible:pointer-events-auto",
                  // Touch (iPad) has no hover to reveal it: the active tab keeps
                  // its close button, like Safari on iPad; tap another tab first.
                  activeTabId === tab.id && "[@media(hover:none)]:opacity-100 [@media(hover:none)]:pointer-events-auto",
                )}
                onClick={(e) => {
                  e.stopPropagation()
                  onCloseTab(tab.id)
                }}
              >
                <span
                  aria-hidden
                  className="absolute inset-0 bg-gradient-to-l from-background via-background/95 to-transparent"
                />
                <X className="relative z-10 h-3 w-3 text-muted-foreground hover:text-foreground" />
              </button>
            )}
          </div>
        ))}

        {/* "+" follows the last tab. With no tabs there is nothing for it to
            follow, so it is gone; the first chat starts from the pen on the
            workspace's sidebar row (or the rail's New chat). */}
        {tabs.length > 0 && (
        <DropdownMenu open={newTabOpen} onOpenChange={setNewTabOpen}>
          <DropdownMenuTrigger asChild>
            <button
              data-testid="new-tab-button"
              className="flex items-center justify-center h-8 w-8 rounded-lg text-muted-foreground hover:bg-accent-hover hover:text-foreground transition-colors shrink-0"
              title={intl.formatMessage({ id: "tab.newTab", defaultMessage: "New tab" })}
              aria-label={intl.formatMessage({ id: "tab.newTab", defaultMessage: "New tab" })}
            >
              <Plus className="h-4 w-4" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="start"
            className="w-44"
            onCloseAutoFocus={(e) => e.preventDefault()}
          >
            {/* New Chat ▸ pick a provider */}
            <DropdownMenuSub>
              <DropdownMenuSubTrigger data-testid="new-chat-menuitem" className="gap-2">
                <Bot className="size-4" />
                <FormattedMessage id="editor.tabs.newChat" defaultMessage="New Chat" />
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent className="w-44">
                {providers.map((p) => (
                  <DropdownMenuItem
                    key={p.id}
                    data-testid={`provider-option-${p.id}`}
                    className="gap-2"
                    disabled={!p.available}
                    onClick={() => onNewChat(p.id)}
                  >
                    <img
                      src={providerLogos[p.id] ?? providerLogos[p.logo] ?? googleLogo}
                      alt={p.label}
                      className="size-4 dark:invert"
                    />
                    {p.label}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuSubContent>
            </DropdownMenuSub>

            {/* New Terminal ▸ pick a CLI */}
            <DropdownMenuSub>
              <DropdownMenuSubTrigger data-testid="new-terminal-menuitem" className="gap-2">
                <SquareTerminal className="size-4" />
                <FormattedMessage id="editor.tabs.newTerminal" defaultMessage="New Terminal" />
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent className="w-44">
                {terminalProviders.map((p) => (
                  <DropdownMenuItem
                    key={p.id}
                    data-testid={`terminal-option-${p.id}`}
                    className="gap-2"
                    disabled={!p.available}
                    onClick={() => onNewTerminal(p.id, p.label)}
                  >
                    <img
                      src={providerLogos[p.id] ?? providerLogos[p.logo] ?? googleLogo}
                      alt={p.label}
                      className="size-4 dark:invert"
                    />
                    {p.label}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuSubContent>
            </DropdownMenuSub>
          </DropdownMenuContent>
        </DropdownMenu>
        )}
      </div>

    </div>
  )
}

/**
 * The workspace's conversation history. Lives in the titlebar row, not the tab
 * strip: it is about the whole workspace, and the strip is empty (no buttons)
 * until a tab is open.
 */
export function ChatHistoryButton({ onOpenChat, className }: {
  onOpenChat: (chatId: string, title?: string, options?: EditorTab["options"], providerId?: string, isSubAgent?: boolean) => void
  className?: string
}) {
  const intl = useIntl()
  const [historyOpen, setHistoryOpen] = useState(false)
  const currentWorkspaceId = useEditorStore((state) => state.currentWorkspaceId)

  const nodeId = useEditorStore((state) => state.currentNodeId ?? undefined)

  // Cached per workspace, so opening this right after a switch can only ever
  // show this workspace's conversations or a skeleton — never the ones from the
  // workspace we just left.
  const {
    items: historyItems,
    hasMore: historyHasMore,
    isInitialLoading: historyLoading,
    isLoadingMore: historyLoadingMore,
    loadMore: loadMoreHistory,
  } = useChatHistoryList({
    workspaceId: currentWorkspaceId,
    nodeId,
    pageSize: HISTORY_PAGE_SIZE,
    enabled: historyOpen,
  })

  const handleHistoryScroll = (e: React.UIEvent<HTMLDivElement>) => {
    if (!historyHasMore || historyLoadingMore) return
    const el = e.currentTarget
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 120) {
      loadMoreHistory()
    }
  }

  return (
    <div className={cn("no-drag flex shrink-0 items-center", className)}>
      <Popover open={historyOpen} onOpenChange={setHistoryOpen}>
        <PopoverTrigger asChild>
          <Button
            variant="ghost"
            size="icon-sm"
            data-testid="chat-history-button"
            title={intl.formatMessage({ id: "editor.tabs.chatHistory", defaultMessage: "Chat history" })}
            aria-label={intl.formatMessage({ id: "editor.tabs.chatHistory", defaultMessage: "Chat history" })}
            // Same 24px / 14px icon as the titlebar buttons beside it.
            className="size-6 rounded-md text-muted-foreground hover:text-foreground"
          >
            <History className="h-3.5 w-3.5" />
          </Button>
        </PopoverTrigger>
        <PopoverContent
          align="end"
          sideOffset={6}
          className="w-80 p-0 border-border/40 shadow-float"
        >
          <div className="px-3 py-2 border-b border-border/40">
            <span className="text-sm font-medium text-foreground"><FormattedMessage id="editor.tabs.chatHistory" defaultMessage="Chat history" /></span>
          </div>
          <div className="max-h-[60vh] overflow-auto code-scrollbar" onScroll={handleHistoryScroll}>
            {historyLoading ? (
              <div className="flex flex-col gap-1 py-1">
                {Array.from({ length: 6 }, (_, i) => (
                  <div key={i} className="flex items-center gap-2 px-3 py-2">
                    <Skeleton className="size-4 shrink-0 rounded" />
                    <Skeleton className="h-3.5 flex-1" style={{ opacity: 1 - i * 0.12 }} />
                    <Skeleton className="h-3 w-8 shrink-0" style={{ opacity: 1 - i * 0.12 }} />
                  </div>
                ))}
              </div>
            ) : historyItems.length === 0 ? (
              <div className="text-sm text-muted-foreground py-6 text-center">
                <FormattedMessage id="editor.history.empty" defaultMessage="No conversations yet." />
              </div>
            ) : (
              <div className="flex flex-col py-1">
                {historyItems.map((item) => {
                  const tabId = chatTabId({ nodeId, chatId: item.id })
                  const isCanvas = item.tp === 'canvas'
                  const isSubAgent = item.tp === 'subagent' || item.tp === 'workflow-agent'
                  const isTeammate = item.tp === 'teammate'
                  const logo = getHistoryLogo(item.providerId)
                  return (
                    <button
                      key={item.id}
                      className="flex items-center gap-2 px-3 py-2 text-left text-sm hover:bg-row-hover transition-colors"
                      onClick={() => {
                        onOpenChat(tabId, item.title, undefined, item.providerId, isSubAgent || undefined)
                        setHistoryOpen(false)
                      }}
                    >
                      {isSubAgent ? (
                        <SubAgentIcon providerId={item.providerId} className="size-4 shrink-0" />
                      ) : isTeammate ? (
                        <Users className="size-4 shrink-0 text-status-info" />
                      ) : isCanvas ? (
                        <LayoutDashboard className="size-4 shrink-0 text-brand" />
                      ) : logo ? (
                        <img
                          src={logo}
                          alt="model"
                          className="size-4 shrink-0 dark:invert"
                        />
                      ) : (
                        <div className="size-4 shrink-0" aria-hidden />
                      )}
                      <span className="font-medium truncate min-w-0 flex-1">
                        {item.title}
                      </span>
                      {isSubAgent && (
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-status-info/10 text-status-info shrink-0">
                          <FormattedMessage id="editor.history.subagent" defaultMessage="Subagent" />
                        </span>
                      )}
                      {isCanvas && (
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-brand-muted text-brand shrink-0">
                          <FormattedMessage id="editor.history.workflow" defaultMessage="Workflow" />
                        </span>
                      )}
                      {isTeammate && (
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-status-info/10 text-status-info shrink-0">
                          <FormattedMessage id="editor.history.teammate" defaultMessage="Teammate" />
                        </span>
                      )}
                      <span className="text-xs text-muted-foreground tabular-nums whitespace-nowrap">
                        {formatRelativeTime(intl, item.updatedAt)}
                      </span>
                    </button>
                  )
                })}
                {historyLoadingMore && (
                  <div className="py-2 text-center text-xs text-muted-foreground/60">
                    <FormattedMessage id="editor.history.loadingMore" defaultMessage="Loading more…" />
                  </div>
                )}
              </div>
            )}
          </div>
        </PopoverContent>
      </Popover>
    </div>
  )
}
