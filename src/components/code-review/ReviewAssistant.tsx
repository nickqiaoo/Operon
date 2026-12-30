import { useEffect, useEffectEvent, useMemo, type ReactNode } from 'react'
import { FormattedMessage, useIntl } from 'react-intl'
import {
  Check,
  ChevronDown,
  Loader2,
  MessageSquare,
  Minus,
  PanelRight,
  PictureInPicture2,
  SquarePen,
} from 'lucide-react'
import type { ReviewChat, ReviewFinding } from '@shared/code-review'
import { ChatPanel } from '@/components/editor/ChatPanel'
import { ProviderIcon } from '@/components/icons/ProviderLabel'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { LoadFailed, Loading } from '@/components/ui/load-state'
import { chatTabId } from '@/lib/chat-ref'
import { FileOpenProvider, type FileOpenHandler } from '@/lib/file-open-context'
import { rememberChatProvider } from '@/lib/new-chat'
import { cn } from '@/lib/utils'
import { useCodeReviewStore, type AssistantState } from '@/stores/code-review-store'
import { useEditorStore } from '@/stores/editor-store'
import { OpenFindingContext } from './finding-context'
import { useAssistantActivity, type AssistantActivity } from './parts'
import { say, type ReviewAssistantModel } from './use-review-assistant'

/**
 * The AI beside a pull request: a bubble in the corner, a window over the
 * page, or a column at its right. One element in all three, so the
 * conversation keeps its scroll and its draft from one to the next.
 */
export function ReviewAssistant({
  url,
  title,
  assistant,
  state,
  visible,
  onOpenLine,
}: {
  url: string
  title: string
  assistant: ReviewAssistantModel
  state: AssistantState
  visible: boolean
  onOpenLine: (at: Pick<ReviewFinding, 'path' | 'side' | 'line'>) => boolean
}) {
  const intl = useIntl()
  const setAssistant = useCodeReviewStore((s) => s.setAssistant)
  const activity = useAssistantActivity().get(url)
  const { chat, available, ready, starting, start } = assistant
  const open = state !== 'closed'
  // A line of the diff if the file is in it; anything else the reply names is not on this computer.
  const openFile = useMemo<FileOpenHandler>(
    () => (path, options) => {
      onOpenLine({ path: path.replace(/^\.?\//, ''), side: 'RIGHT', line: options?.line ?? 1 })
    },
    [onOpenLine],
  )
  const openFinding = useMemo(() => (at: Parameters<typeof onOpenLine>[0]) => void onOpenLine(at), [onOpenLine])

  const wanted = open && visible && ready && !chat && !starting && available.length > 0
  const begin = useEffectEvent(() => void start())
  useEffect(() => {
    if (wanted) begin()
  }, [wanted])

  const busy = activity === 'running' || activity === 'waiting'
  const labels = {
    fresh: intl.formatMessage({ id: 'codeReview.assistant.new', defaultMessage: 'New conversation' }),
    dock:
      state === 'docked'
        ? intl.formatMessage({ id: 'codeReview.assistant.undock', defaultMessage: 'Float over the page' })
        : intl.formatMessage({ id: 'codeReview.assistant.dock', defaultMessage: 'Keep at the side' }),
    close: intl.formatMessage({ id: 'codeReview.assistant.close', defaultMessage: 'Minimize' }),
  }
  return (
    <>
      {!open && <Bubble activity={activity} onOpen={() => setAssistant('floating')} />}
      <section
        aria-label={intl.formatMessage({ id: 'codeReview.assistant', defaultMessage: 'AI review' })}
        className={cn(
          'flex min-h-0 flex-col',
          !open && 'hidden',
          state === 'docked'
            ? 'w-[clamp(320px,34%,460px)] shrink-0 border-l border-border/50 bg-background'
            : 'absolute bottom-4 right-4 z-30 h-[min(620px,calc(100%-4rem))] w-[min(420px,calc(100%-2rem))] overflow-hidden rounded-xl border border-border/60 bg-background shadow-float dark:border-border/35',
        )}
      >
        <header
          className={cn(
            'flex h-10 shrink-0 items-center gap-0.5 border-b border-border/40 pl-3 pr-1.5',
            state === 'docked' && 'drag-region',
          )}
        >
          <span className="min-w-0 flex-1 truncate text-[13px] font-medium">
            <FormattedMessage id="codeReview.assistant" defaultMessage="AI review" />
          </span>
          <HeaderButton
            label={labels.fresh}
            disabled={!chat || busy || starting}
            onClick={() => void start({ fresh: true })}
          >
            <SquarePen className="size-3.5" />
          </HeaderButton>
          <HeaderButton label={labels.dock} onClick={() => setAssistant(state === 'docked' ? 'floating' : 'docked')}>
            {state === 'docked' ? <PictureInPicture2 className="size-3.5" /> : <PanelRight className="size-3.5" />}
          </HeaderButton>
          <HeaderButton label={labels.close} onClick={() => setAssistant('closed')}>
            <Minus className="size-3.5" />
          </HeaderButton>
        </header>
        <div className="relative flex min-h-0 flex-1 flex-col">
          {chat ? (
            <OpenFindingContext value={openFinding}>
              <FileOpenProvider value={openFile}>
                <ReviewChatPanel
                  key={chat.chatId}
                  chat={chat}
                  title={title}
                  visible={visible && open}
                  emptyState={<Start assistant={assistant} chat={chat} />}
                />
              </FileOpenProvider>
            </OpenFindingContext>
          ) : assistant.failed ? (
            <LoadFailed retry={assistant.retry} />
          ) : ready && !available.length ? (
            <p className="m-auto px-8 text-center text-sm text-muted-foreground">
              <FormattedMessage
                id="codeReview.assistant.noAgent"
                defaultMessage="Set up an agent in Settings to review with AI."
              />
            </p>
          ) : (
            <Loading />
          )}
        </div>
      </section>
    </>
  )
}

function HeaderButton({
  label,
  children,
  ...props
}: {
  label: string
  disabled?: boolean
  onClick: () => void
  children: ReactNode
}) {
  return (
    <Button
      variant="ghost"
      size="icon"
      className="no-drag size-7 text-muted-foreground"
      aria-label={label}
      title={label}
      {...props}
    >
      {children}
    </Button>
  )
}

function Bubble({ activity, onOpen }: { activity: AssistantActivity | undefined; onOpen: () => void }) {
  const intl = useIntl()
  const label =
    activity === 'running'
      ? intl.formatMessage({ id: 'codeReview.activity.running', defaultMessage: 'AI review running' })
      : activity === 'waiting'
        ? intl.formatMessage({ id: 'codeReview.activity.waiting', defaultMessage: 'The AI is waiting for you' })
        : activity === 'unread'
          ? intl.formatMessage({ id: 'codeReview.activity.unread', defaultMessage: 'New AI reply' })
          : intl.formatMessage({ id: 'codeReview.assistant.open', defaultMessage: 'Review or ask with AI' })
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label={label}
      title={label}
      data-testid="review-assistant-bubble"
      className="absolute bottom-4 right-4 z-30 flex size-11 items-center justify-center rounded-full border border-border/60 bg-popover text-foreground/85 shadow-float transition-colors hover:bg-secondary-hover hover:text-foreground dark:border-border/35"
    >
      {activity === 'running' ? <Loader2 className="size-5 animate-spin" /> : <MessageSquare className="size-5" />}
      {activity && activity !== 'running' && (
        <span
          aria-hidden
          className={cn(
            'absolute right-0.5 top-0.5 size-2.5 rounded-full ring-2 ring-background',
            activity === 'waiting' ? 'bg-status-warn' : 'bg-tint',
          )}
        />
      )}
    </button>
  )
}

/** Before the first message: who reviews, and the button that starts it. */
function Start({ assistant, chat }: { assistant: ReviewAssistantModel; chat: ReviewChat }) {
  const intl = useIntl()
  const { available, starting, start } = assistant
  // How to review is in the conversation's instructions. In the user's language, so the reply is too.
  const request = intl.formatMessage({
    id: 'codeReview.assistant.request',
    defaultMessage: 'Review this pull request.',
  })
  const current = available.find((p) => p.id === chat.providerId)
  return (
    <div className="flex h-full flex-col items-center justify-center gap-4 px-8 text-center">
      <p className="text-sm text-muted-foreground">
        <FormattedMessage
          id="codeReview.assistant.about"
          defaultMessage="The agent reads this pull request on GitHub. What it finds stays with you until you post it."
        />
      </p>
      <Button
        variant="secondary"
        size="sm"
        className="h-8"
        disabled={starting}
        onClick={() => say(chat.chatId, request)}
      >
        <FormattedMessage id="codeReview.assistant.review" defaultMessage="Review this PR" />
      </Button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="sm" className="h-7 gap-1.5 text-xs text-muted-foreground" disabled={starting}>
            {starting ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : (
              chat.providerId && <ProviderIcon id={chat.providerId} size={14} />
            )}
            <span className="max-w-40 truncate">{current?.label ?? chat.providerId}</span>
            <ChevronDown className="size-3 opacity-60" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="center" className="w-52">
          {available.map((p) => (
            <DropdownMenuItem
              key={p.id}
              className="gap-2"
              onSelect={() => {
                if (p.id === chat.providerId) return
                rememberChatProvider(p.id)
                void start({ providerId: p.id, fresh: true })
              }}
            >
              <ProviderIcon id={p.id} size={16} />
              <span className="min-w-0 flex-1 truncate">{p.label}</span>
              {p.id === chat.providerId && <Check className="size-3.5 shrink-0 text-muted-foreground" />}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}

/** The ordinary ChatPanel on a conversation that is not a workbench tab; registered the way a Project's main chat is. */
function ReviewChatPanel({
  chat,
  title,
  visible,
  emptyState,
}: {
  chat: ReviewChat
  title: string
  visible: boolean
  emptyState: ReactNode
}) {
  const { chatId } = chat
  const tabId = chatTabId({ chatId })
  const tab = useEditorStore(
    (s) =>
      s.tabs.find((t) => t.id === tabId) ??
      Object.values(s.workspaceStates)
        .flatMap((bucket) => bucket.tabs)
        .find((t) => t.id === tabId),
  )
  const registered = tab !== undefined
  const scope = useMemo(() => ({ key: `coordinator/review/${chatId}` as const }), [chatId])
  useEffect(() => {
    if (!registered) useEditorStore.getState().openSideChatTab({ chatId }, title, chat.providerId)
  }, [chatId, title, chat.providerId, registered])
  if (!registered) return null
  return (
    <ChatPanel
      chatId={tabId}
      providerId={tab.providerId}
      coordinator={scope}
      coordinatorTitle={title}
      visible={visible}
      emptyState={emptyState}
    />
  )
}
