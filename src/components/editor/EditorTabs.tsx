import { fileCitationsToText } from '@/lib/file-citation'
import { Bot, CircleAlert, CornerDownRight, Loader2, Plus, SquareTerminal, X } from 'lucide-react'
import { LogoImage } from '@/components/icons/LogoImage'
import { endpointLogo, providerLogo } from '@/lib/provider-logos'
import {
  PANEL_TAB_BUTTON_CLASS,
  PANEL_TAB_CLOSE_CLASS,
  PANEL_TAB_TITLE_CLASS,
  panelTabClass,
} from '@/components/app-shell/tabs/tab-styles'
import { cn } from '@/lib/utils'
import type { EditorTab } from '@/types/editor'
import { useStreamingStore } from '@/stores/streaming-store'
import { useChatPendingInputStore } from '@/stores/chat-pending-input-store'
import { useProviders, type ProviderSummary } from '@/lib/provider-queries'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { TERMINAL_CLI_LAUNCH } from '@/lib/terminal-clis'
import { useLayoutEffect, useRef, useState } from 'react'
import { FormattedMessage, useIntl } from 'react-intl'
import { chatKey, chatRefOfTab, type ChatRef } from '@/lib/chat-ref'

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
 * A subagent's icon: the provider's logo, so you can tell who is doing the work,
 * with a small "branched off" badge in the corner, so you can tell it was started
 * by another conversation. Until the tab knows its provider, a plain bot.
 */
function SubAgentIcon({ providerId, className }: { providerId?: string; className?: string }) {
  const logo = providerLogo(providerId)
  if (!logo) return <Bot className={cn('text-status-info', className)} />
  return (
    <span className={cn('relative inline-block', className)}>
      <LogoImage logo={logo} className="size-full" />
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
  return needsInput ? (
    // Blocked on the user. Wins over the spinner: the turn is still
    // technically running, but nothing happens until someone answers.
    <span
      className="flex shrink-0 items-center"
      title={intl.formatMessage({ id: 'editor.tabs.needsInput', defaultMessage: 'Waiting for your input' })}
    >
      <CircleAlert className="size-3 text-status-warn" aria-hidden />
      <span className="sr-only">
        <FormattedMessage id="editor.tabs.needsInput" defaultMessage="Waiting for your input" />
      </span>
    </span>
  ) : streaming ? (
    <span
      className="flex shrink-0 items-center"
      title={intl.formatMessage({ id: 'editor.tabs.generating', defaultMessage: 'Generating…' })}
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
      className="flex shrink-0 items-center"
      title={intl.formatMessage({ id: 'editor.tabs.unread', defaultMessage: 'New reply' })}
    >
      <span className="size-1.5 rounded-full bg-status-info" aria-hidden />
      <span className="sr-only">
        <FormattedMessage id="editor.tabs.unread" defaultMessage="New reply" />
      </span>
    </span>
  ) : null
}

export function EditorTabs({ tabs, activeTabId, onSelectTab, onCloseTab, onNewChat, onNewTerminal }: EditorTabsProps) {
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

  // Keep the open tab in view, also when a side panel opening narrows the strip.
  useLayoutEffect(() => {
    const strip = scrollRef.current
    if (!strip) return
    const observer = new ResizeObserver(() => {
      strip.querySelector('[data-tab-active="true"]')?.scrollIntoView({ inline: 'nearest', block: 'nearest' })
    })
    observer.observe(strip)
    return () => observer.disconnect()
  }, [activeTabId, tabs.length])

  // One Tab stop for the strip: the arrows walk the tabs, Enter opens the focused one.
  const tabStopId = tabs.some((tab) => tab.id === activeTabId) ? activeTabId : tabs[0]?.id
  const handleTabKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
    const last = tabs.length - 1
    const next =
      e.key === 'ArrowRight'
        ? index === last
          ? 0
          : index + 1
        : e.key === 'ArrowLeft'
          ? index === 0
            ? last
            : index - 1
          : e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? last
              : null
    if (next === null) return
    e.preventDefault()
    scrollRef.current?.querySelectorAll<HTMLElement>('[role="tab"]')[next]?.focus()
  }

  return (
    // No bottom line: the titlebar above has none either, and a lone line
    // under the tabs read as a stray cut. Content below fades at its top
    // edge instead (Conversation's scroll fade). No space below the tabs, so the
    // fade starts right at them rather than under a blank band.
    <div data-testid="editor-tab-strip" className="flex h-8.5 items-center gap-1 bg-background px-2 pt-1.5">
      <div
        ref={scrollRef}
        role="tablist"
        aria-label={intl.formatMessage({ id: 'editor.tabs.label', defaultMessage: 'Open conversations' })}
        onWheel={handleWheel}
        className="flex min-w-0 items-center gap-1 overflow-x-auto scrollbar-none"
      >
        {tabs.map((tab, index) => {
          const isActive = activeTabId === tab.id
          const title = fileCitationsToText(tab.title)
          const logo =
            providerLogo(tab.providerId ?? (tab.type === 'terminal' ? 'claude-code' : tab.provider)) ?? endpointLogo
          return (
            <div
              key={tab.id}
              data-testid={`tab-${index}`}
              data-tab-active={isActive ? 'true' : undefined}
              onMouseDown={(e) => {
                // Middle click closes, like browser tabs and the file browser's.
                if (e.button === 1 && tab.closable !== false) {
                  e.preventDefault()
                  onCloseTab(tab.id)
                }
              }}
              className={cn(panelTabClass(isActive), 'relative select-none')}
            >
              {/* The whole tab is its hit area; only the close button sits above it. */}
              <button
                type="button"
                role="tab"
                aria-selected={isActive}
                tabIndex={tab.id === tabStopId ? 0 : -1}
                title={title}
                onClick={() => onSelectTab(tab.id)}
                onKeyDown={(e) => handleTabKeyDown(e, index)}
                className={PANEL_TAB_BUTTON_CLASS}
              >
                {tab.type !== 'terminal' && tab.isSubAgent ? (
                  <SubAgentIcon providerId={tab.providerId ?? tab.provider} className="size-3.5 shrink-0" />
                ) : (
                  <LogoImage logo={logo} className="size-3.5 shrink-0" />
                )}
                <span className={PANEL_TAB_TITLE_CLASS}>{title}</span>
                <TabStatusIndicator tabId={tab.id} chat={chatRefOfTab(tab)} />
              </button>
              {tab.closable !== false ? (
                <button
                  type="button"
                  data-testid={`tab-close-${index}`}
                  tabIndex={tab.id === tabStopId ? 0 : -1}
                  aria-label={intl.formatMessage(
                    { id: 'editor.tabs.closeAria', defaultMessage: 'Close {title}' },
                    { title },
                  )}
                  title={intl.formatMessage({ id: 'appShell.closeTab', defaultMessage: 'Close tab' })}
                  className={cn(PANEL_TAB_CLOSE_CLASS, 'relative z-10')}
                  onClick={() => onCloseTab(tab.id)}
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              ) : (
                <span className="w-1.5 shrink-0" aria-hidden />
              )}
            </div>
          )
        })}
      </div>

      {/* "+" follows the last tab and stays in view when the tabs scroll. With
          no tabs it is gone: the blank page below has its own New chat. */}
      {tabs.length > 0 && (
        <DropdownMenu open={newTabOpen} onOpenChange={setNewTabOpen}>
          <DropdownMenuTrigger asChild>
            <button
              data-testid="new-tab-button"
              className="flex items-center justify-center h-7 w-7 rounded-lg text-muted-foreground hover:bg-accent-hover hover:text-foreground transition-colors shrink-0"
              title={intl.formatMessage({ id: 'tab.newTab', defaultMessage: 'New tab' })}
              aria-label={intl.formatMessage({ id: 'tab.newTab', defaultMessage: 'New tab' })}
            >
              <Plus className="h-4 w-4" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-44" onCloseAutoFocus={(e) => e.preventDefault()}>
            {/* New Chat ▸ pick a provider */}
            <DropdownMenuSub>
              <DropdownMenuSubTrigger data-testid="new-chat-menuitem" className="gap-2">
                <Bot className="size-4" />
                <FormattedMessage id="editor.tabs.newChat" defaultMessage="New chat" />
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
                    <LogoImage logo={providerLogo(p.id) ?? providerLogo(p.logo) ?? endpointLogo} className="size-4" />
                    {p.label}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuSubContent>
            </DropdownMenuSub>

            {/* New Terminal ▸ pick a CLI */}
            <DropdownMenuSub>
              <DropdownMenuSubTrigger data-testid="new-terminal-menuitem" className="gap-2">
                <SquareTerminal className="size-4" />
                <FormattedMessage id="editor.tabs.newTerminal" defaultMessage="New terminal" />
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
                    <LogoImage logo={providerLogo(p.id) ?? providerLogo(p.logo) ?? endpointLogo} className="size-4" />
                    {p.label}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuSubContent>
            </DropdownMenuSub>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  )
}
