import { memo, useCallback, useEffect, useMemo, type RefObject } from 'react'
import { ChartPie, Gauge } from 'lucide-react'
import { FormattedMessage } from 'react-intl'
import type { SshEnvironmentRef } from '@shared/ssh-environment'
import { Context, ContextDetailedContent } from '@/components/ai-elements/context'
import { CENTER_CONTENT_MIN_WIDTH } from '@/components/app-shell/constants'
import { useAtLeastWidth } from '@/hooks/useAtLeastWidth'
import { useAntigravityUsage, useGrokUsage } from '@/lib/chat-queries'
import { useSessionPanelStore } from '@/stores/session-panel-store'
import { AgentPanel, SESSION_PANEL_WIDTH, type SessionUsageCard } from '../agent/AgentPanel'
import type { OperonSkillDTO } from '../agent/agentControl'
import type { SessionFacts } from '../agent/SessionFactRows'
import { AcpQuotaDetails } from '../components/AcpQuotaDetails'
import { ClaudeRateLimitsDetails } from '../components/ClaudeRateLimitsButton'
import { CodexRateLimitsDetails } from '../components/CodexRateLimitsButton'
import { useChatSessionStore } from './session-store'
import type { ChatIdentity } from './useChatIdentity'
import type { SessionUsage } from './useSessionUsage'
import type { TurnSettings } from './useTurnSettings'

/** Agents with a panel of their own. Any other says so itself (every ACP agent does). */
const PANEL_PROVIDERS = new Set(['claude-code', 'custom', 'codex', 'opencode', 'qoder'])

/** The agent whose session can be read out beside this chat; undefined when it has none. */
export function sessionPanelProvider({ activeProviderId, supportsSessionPanel }: TurnSettings): string | undefined {
  if (!activeProviderId) return undefined
  return PANEL_PROVIDERS.has(activeProviderId) || supportsSessionPanel ? activeProviderId : undefined
}

/**
 * Whether the Session cards are open beside this chat, and whether the chat can
 * make room for them. They are toggled from the window's top bar
 * (TopBarControls), which only offers the button while the visible chat has
 * claimed it.
 */
export function useSessionPanelPlacement(
  { chatId, embedded, isReviewChat, isMobile }: ChatIdentity,
  {
    rootRef,
    providerId,
    visible,
  }: {
    rootRef: RefObject<HTMLElement | null>
    providerId: string | undefined
    visible: boolean
  },
) {
  const wanted = useSessionPanelStore((s) => s.open)
  // `open` is app-wide: a chat drawn inside another page, or in the small window
  // beside a pull request, has no room for the cards and no button to close them.
  const offered = !embedded && !isReviewChat && providerId != null
  // Not gated on `visible`: a background tab keeps the panel's room, otherwise
  // switching back slid the chat over again (and back) as the padding re-animated.
  const open = offered && wanted
  // Beside an open right panel the chat may be too narrow to give the cards a column
  // and still be read: then they lie over it instead of squeezing it.
  const fits = useAtLeastWidth(rootRef, CENTER_CONTENT_MIN_WIDTH + SESSION_PANEL_WIDTH, !isMobile && open)
  useEffect(() => {
    if (!offered || !visible) return
    const { claim, release } = useSessionPanelStore.getState()
    claim(chatId)
    return () => release(chatId)
  }, [visible, offered, chatId])
  return { open, fits }
}

interface SessionPanelProps {
  chat: ChatIdentity
  liveChatId: number | undefined
  open: boolean
  fits: boolean
  visible: boolean
  running: boolean
  providerId: string | undefined
  settings: TurnSettings
  usage: SessionUsage
  /** Where the chat's files are; null when they can't be read from here. */
  cwd: string | null
  sshEnvironment: SshEnvironmentRef | undefined
  parentChat: SessionFacts['parentChat']
  /** The pull requests the chat opened, in one string so the same ones are the same facts. */
  pulls: string
}

/** The column of cards about this session: where and with what it runs, how full its context is, what is left of the plan. */
export const SessionPanel = memo(function SessionPanel({
  chat,
  liveChatId,
  open,
  fits,
  visible,
  running,
  providerId,
  settings,
  usage,
  cwd,
  sshEnvironment,
  parentChat,
  pulls,
}: SessionPanelProps) {
  const session = useChatSessionStore()
  const { selectedModel, thinkingEffort, thinkingEffortOptions } = settings
  const effort = thinkingEffortOptions.find((option) => option.value === thinkingEffort)?.label
  const facts = useMemo<SessionFacts>(
    () => ({
      pulls: pulls ? pulls.split(' ') : [],
      cwd,
      model: selectedModel
        ? { id: selectedModel.id, label: selectedModel.label, provider: selectedModel.provider }
        : undefined,
      effort,
      nodeId: chat.nodeId,
      sshName: sshEnvironment?.name,
      sshCwd: sshEnvironment?.cwd,
      parentChat,
    }),
    [pulls, cwd, selectedModel, effort, chat.nodeId, sshEnvironment?.name, sshEnvironment?.cwd, parentChat],
  )
  const cards = useUsageCards(chat.dbChatId, providerId, usage)

  const close = useCallback(() => useSessionPanelStore.getState().setOpen(false), [])
  // A skill picked in the panel arrives as a chip in the composer — the same state a
  // `/` pick produces — rather than as text or as a message sent on your behalf.
  const pickSkill = useCallback(
    (skill: OperonSkillDTO) => {
      session.setState({ pendingSkill: { type: 'skill', name: skill.name, description: skill.description } })
      useSessionPanelStore.getState().setOpen(false)
    },
    [session],
  )

  return (
    <AgentPanel
      open={open}
      live={visible}
      chatId={liveChatId}
      providerId={providerId}
      running={running}
      variant={chat.isMobile ? 'overlay' : 'inline'}
      floating={!chat.isMobile && !fits}
      usageCards={cards}
      facts={facts}
      onClose={close}
      onUseSkill={pickSkill}
    />
  )
})

/**
 * The context window and the plan's quota, laid out in full here instead of as
 * pills floating over the transcript — any fill there covered the last message.
 * Only a provider without a panel keeps its context pill (`ContextPill`); every
 * quota-reporting provider has a panel.
 */
function useUsageCards(
  chatId: number | undefined,
  providerId: string | undefined,
  usage: SessionUsage,
): SessionUsageCard[] {
  const { context, claudeRateLimits, codex } = usage
  // Antigravity's quota (`agy usage`) and Grok's (`x.ai/billing`), the same cache slots the rail ring reads.
  const { data: antigravity } = useAntigravityUsage(providerId === 'antigravity')
  const { data: grok } = useGrokUsage(providerId === 'grok')
  return useMemo(() => {
    const cards: SessionUsageCard[] = []
    if (providerId == null) return cards
    if (context) {
      cards.push({
        key: 'context',
        icon: ChartPie,
        title: <FormattedMessage id="editor.context.title" defaultMessage="Context window" />,
        content: (
          <Context
            chatId={chatId}
            detailedContextUsage={context.detailedContextUsage}
            maxTokens={context.maxTokens}
            usage={context.usage}
            usedTokens={context.usedTokens}
          >
            <ContextDetailedContent className="p-0" />
          </Context>
        ),
      })
    }
    if (claudeRateLimits) {
      cards.push({
        key: 'claude-quota',
        icon: Gauge,
        title: <FormattedMessage id="editor.claude.title" defaultMessage="Subscription usage" />,
        content: <ClaudeRateLimitsDetails rateLimits={claudeRateLimits} />,
      })
    }
    if (codex) {
      cards.push({
        key: 'codex-quota',
        icon: Gauge,
        title: <FormattedMessage id="editor.codex.title" defaultMessage="Usage limits" />,
        content: <CodexRateLimitsDetails account={codex.account} rateLimits={codex.rateLimits} />,
      })
    }
    if (providerId === 'antigravity' && antigravity && antigravity.buckets.length > 0) {
      cards.push({
        key: 'antigravity-quota',
        icon: Gauge,
        title: <FormattedMessage id="editor.antigravity.quotaTitle" defaultMessage="Quota" />,
        content: <AcpQuotaDetails usage={antigravity} />,
      })
    }
    if (providerId === 'grok' && grok && grok.buckets.length > 0) {
      cards.push({
        key: 'grok-quota',
        icon: Gauge,
        title: grok.plan ? (
          <FormattedMessage id="editor.grok.quotaTitle" defaultMessage="Quota · {plan}" values={{ plan: grok.plan }} />
        ) : (
          <FormattedMessage id="editor.antigravity.quotaTitle" defaultMessage="Quota" />
        ),
        content: <AcpQuotaDetails usage={grok} />,
      })
    }
    return cards
  }, [chatId, providerId, context, claudeRateLimits, codex, antigravity, grok])
}
