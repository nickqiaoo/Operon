import { useContext, useMemo, useState } from 'react'
import { ChatApiProvider, useChatNodeId } from '@/lib/chat-api-context'
import { ProjectThreads } from '@/components/logical-project/project-thread-context'
import { ChevronRight } from 'lucide-react'
import { FormattedMessage, useIntl } from 'react-intl'
import { AgentStackIcon } from '@/components/icons/AgentStackIcon'
import { ProviderIcon } from '@/components/icons/ProviderLabel'
import { ChildPendingInput } from '@/components/editor/components/ChildPendingInput'
import { AgentChatNavigation } from '@/lib/agent-chat-navigation'
import { openChildChat } from '@/hooks/useChatChildren'
import { childCounts, isActiveState, type ChatChild, type ChildState } from '@/lib/chat-children'
import { cn } from '@/lib/utils'
import { INDENT, ROWS, RowStatus, Section, type RowState } from './session-panel-parts'

/** Finished rows shown before "Show more". */
const FINISHED_PREVIEW = 5

// Running gets no mark of its own: its title shimmers, which already says "working".
const CHILD_STATE: Record<ChildState, RowState | null> = {
  'needs-you': 'waiting',
  failed: 'failed',
  running: null,
  done: 'done',
  stopped: 'stopped',
}

/**
 * The Session panel's first card: the external agents this conversation started,
 * the ones that need you on top. Each opens its own conversation.
 */
export function ChildrenSection({ chatId, agents }: { chatId: number; agents: ChatChild[] }) {
  const [expanded, setExpanded] = useState(true)
  const counts = childCounts(agents)
  return (
    <Section
      icon={AgentStackIcon}
      title={<FormattedMessage id="editor.session.agents" defaultMessage="Agents" />}
      counts={{ total: counts.total, active: counts.running, problems: counts.needsYou + counts.failed }}
      expanded={expanded}
      onToggle={() => setExpanded((v) => !v)}
    >
      <ChatChildrenList key={chatId} agents={agents} />
    </Section>
  )
}

/** In play first (needs you, failed, running); finished ones fold only beside active work. */
function ChatChildrenList({ agents }: { agents: ChatChild[] }) {
  const active = useMemo(() => agents.filter((a) => isActiveState(a.state)), [agents])
  const finished = useMemo(() => agents.filter((a) => !isActiveState(a.state)), [agents])
  const [finishedOpen, setFinishedOpen] = useState(false)
  const [showAll, setShowAll] = useState(false)
  const shownFinished = showAll ? finished : finished.slice(0, FINISHED_PREVIEW)
  const foldFinished = active.length > 0
  const showFinishedList = !foldFinished || finishedOpen

  return (
    <>
      {active.length > 0 && (
        <div className={ROWS}>
          {active.map((child) => (
            <ChildRow key={child.key} child={child} />
          ))}
        </div>
      )}
      {finished.length > 0 && (
        <>
          {foldFinished && (
            <div className={cn(INDENT, 'mt-1 flex h-6 items-center')}>
              <button
                onClick={() => setFinishedOpen((v) => !v)}
                aria-expanded={finishedOpen}
                className="relative flex min-w-0 flex-1 cursor-pointer items-center text-left text-xs text-muted-foreground transition-colors hover:text-foreground"
              >
                <ChevronRight
                  className={cn('absolute -left-4 h-3 w-3 shrink-0 transition-transform', finishedOpen && 'rotate-90')}
                />
                <FormattedMessage
                  id="editor.session.agentsFinished"
                  defaultMessage="Finished {count}"
                  values={{ count: finished.length }}
                />
              </button>
            </div>
          )}
          {showFinishedList && (
            <div className={ROWS}>
              {shownFinished.map((child) => (
                <ChildRow key={child.key} child={child} />
              ))}
              {finished.length > shownFinished.length && (
                <button
                  onClick={() => setShowAll(true)}
                  className="cursor-pointer py-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
                >
                  <FormattedMessage id="editor.session.showMore" defaultMessage="Show more" />
                </button>
              )}
            </div>
          )}
        </>
      )}
    </>
  )
}

function ChildRow({ child }: { child: ChatChild }) {
  const intl = useIntl()
  const project = useContext(ProjectThreads)
  const reveal = useContext(AgentChatNavigation)
  const nodeId = useChatNodeId()
  const open = () => {
    if (
      project?.items.some(
        (item) => item.chat.chatId === child.childChatId && item.chat.nodeId === (child.nodeId ?? project.nodeId),
      )
    ) {
      project.open(child.childChatId, child.nodeId)
    } else void openChildChat(child, reveal)
  }
  const openLabel = intl.formatMessage({ id: 'assistant.coding.openConversation', defaultMessage: 'Open conversation' })
  const model = child.modelId && child.modelId !== 'default' ? child.modelId : undefined
  const modelLabel = [model, child.effort].filter(Boolean).join(' · ')

  return (
    <div className="text-sm leading-5">
      <button
        type="button"
        onClick={open}
        title={`${openLabel}: ${child.title}`}
        className="group/row -ml-6 -mr-1.5 flex w-[calc(100%+1.875rem)] cursor-pointer items-center gap-2 rounded-md py-[3px] pl-6 pr-1.5 text-left transition-colors hover:bg-row-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
      >
        <RowStatus state={CHILD_STATE[child.state]} />
        <span className="flex min-w-0 flex-1 items-center gap-1.5 text-foreground/85 transition-colors group-hover/row:text-foreground">
          {child.providerId && <ProviderIcon id={child.providerId} size={14} />}
          <span className={cn('truncate', child.state === 'running' && 'shimmer motion-reduce:shimmer-none')}>
            {child.title}
          </span>
        </span>
        {modelLabel && (
          <span className="min-w-0 max-w-[42%] shrink-0 truncate text-[11px] text-muted-foreground" title={modelLabel}>
            {modelLabel}
          </span>
        )}
        <ChevronRight className="h-3 w-3 shrink-0 text-muted-foreground/70 transition-transform group-hover/row:translate-x-0.5 group-hover/row:text-foreground/70" />
      </button>
      {child.detail && (
        <div className="line-clamp-2 text-xs text-status-error" title={child.detail}>
          {child.detail}
        </div>
      )}
      {child.pending.length > 0 && (
        <div className="mt-1.5 pb-1">
          <ChatApiProvider nodeId={child.nodeId ?? nodeId}>
            <ChildPendingInput childChatId={child.childChatId} pending={child.pending} onOpen={open} />
          </ChatApiProvider>
        </div>
      )}
    </div>
  )
}
