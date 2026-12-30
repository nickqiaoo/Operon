import { memo, useCallback, useMemo, useState, type CSSProperties, type ReactNode, type RefObject } from 'react'
import { Server } from 'lucide-react'
import { useIntl } from 'react-intl'
import type { SshEnvironmentRef } from '@shared/ssh-environment'
import { Context, ContextContent, ContextDetailedContent, ContextTrigger } from '@/components/ai-elements/context'
import { getChatDraftSkills, setChatDraftSkills } from '@/lib/chat-drafts'
import { useRemoteMachine } from '@/lib/machine-reachability'
import { hasNativeComposer } from '@/lib/native-composer'
import { useChatEnvironments } from '@/lib/ssh-environment-queries'
import { cn } from '@/lib/utils'
import { annotationsForWorkspace, useAnnotationsStore } from '@/stores/annotations-store'
import { useChatPromptSuggestion } from '@/stores/chat-prompt-suggestion-store'
import { lineCommentsForWorkspace, useLineCommentsStore } from '@/stores/line-comments-store'
import { findWorkspaceOn, useProjectStore } from '@/stores/project-store'
import { selectedTextForChat, useSelectedTextStore } from '@/stores/selected-text-store'
import { AnnotationTray } from '../AnnotationTray'
import { AppContextTray } from '../comments/AppContextTray'
import { LineCommentTray } from '../comments/LineCommentTray'
import { SelectedTextTray } from '../comments/SelectedTextTray'
import { ChatComposer } from '../components/ChatComposer'
import { RemotePlace, SshPlace, type ComposerPlace } from '../components/ComposerPlace'
import { DraftChatBar } from '../components/DraftChatBar'
import { EnvironmentPicker } from '../components/EnvironmentPicker'
import { GoalBanner } from '../components/GoalBanner'
import { MobileContextUsage } from '../components/MobileContextUsage'
import { RemoteMachineLabel } from '../components/RemoteChatStatus'
import { ScheduledTray } from '../components/ScheduledTray'
import { SteerTray } from '../components/SteerTray'
import { TodoQueue } from '../components/TodoWriteRenderer'
import type { VoiceBinding } from '../components/VoiceChat'
import { WorkflowApprovalsBar } from '../components/WorkflowRunsWatcher'
import type { useAgentSwitch } from '../hooks/useAgentSwitch'
import type { useChatRuntime } from '../hooks/useChatRuntime'
import type { SlashCommandItem } from '../hooks/useModelManagement'
import type { useRecentDerivedState } from '../hooks/useRecentDerivedState'
import { quotaSendTime } from '../utils/quota-send-time'
import { CacheExpiredNotice, CompactionNotice, ConnectionNotice, type ConnectionState } from './ComposerNotices'
import { useChatSession, useChatSessionStore } from './session-store'
import type { ChatIdentity } from './useChatIdentity'
import type { SubmitFromComposer } from './useComposerSubmit'
import type { GoalMode } from './useGoalMode'
import type { SessionUsage } from './useSessionUsage'
import type { SteerQueue } from './useSteerQueue'
import type { TurnControls } from './useTurnControls'
import type { TurnSettings } from './useTurnSettings'

type Runtime = ReturnType<typeof useChatRuntime>
type Derived = ReturnType<typeof useRecentDerivedState>
type AgentSwitch = ReturnType<typeof useAgentSwitch>

interface ComposerDockProps {
  chat: ChatIdentity
  /** The saved id as soon as there is one, which on a first send is before the tab has it. */
  liveChatId: number | undefined
  dockRef: RefObject<HTMLDivElement | null>
  pillsRef: RefObject<HTMLDivElement | null>
  /** The transcript's scrollbar gutter, so both columns stay the same width. */
  gutter: number
  visible: boolean
  /** The transcript is loading, or did not load: nothing to write to yet. */
  hidden: boolean
  status: Runtime['status']
  isGenerating: boolean
  /** Stopped, and the node is still saving the partial reply. */
  turnSettling: boolean
  canDynamicSwitch: boolean
  onStop: () => void
  onSubmit: SubmitFromComposer
  queue: SteerQueue
  settings: TurnSettings
  controls: TurnControls
  goal: GoalMode
  usage: SessionUsage
  /** The provider has a Session panel, which then shows the context window. */
  usageInPanel: boolean
  /** Undefined where the chat cannot move to another agent. */
  onSwitchAgent: AgentSwitch['requestSwitch'] | undefined
  otherAgentModels: AgentSwitch['otherAgentModels']
  onModelsOpen: () => void
  voice: VoiceBinding | undefined
  /** A Bot runs this chat, so what a turn runs with is not picked here. */
  botManaged: boolean
  header?: ReactNode
  connection: ConnectionState
  compactingInTurn: boolean
  compacted: Derived['compactedInfo']
  cacheExpired: boolean
  onDismissCacheExpired: () => void
  todos: Derived['latestTodos']
  /** Nothing sent yet: the agent and workspace can still be chosen. */
  isDraft: boolean
  /** The agent this chat was saved with, once history says. */
  savedProviderId: string | undefined
  sshEnvironment: SshEnvironmentRef | undefined
  readOnlyReason: string | null
  mobileKeyboardOpen: boolean
}

/** Everything below the transcript: notices, what is queued, what goes with the next message, the composer. */
export const ComposerDock = memo(function ComposerDock({
  chat,
  liveChatId,
  dockRef,
  pillsRef,
  gutter,
  visible,
  hidden,
  status,
  isGenerating,
  turnSettling,
  canDynamicSwitch,
  onStop,
  onSubmit,
  queue,
  settings,
  controls,
  goal,
  usage,
  usageInPanel,
  onSwitchAgent,
  otherAgentModels,
  onModelsOpen,
  voice,
  botManaged,
  header,
  connection,
  compactingInTurn,
  compacted,
  cacheExpired,
  onDismissCacheExpired,
  todos,
  isDraft,
  savedProviderId,
  sshEnvironment,
  readOnlyReason,
  mobileKeyboardOpen,
}: ComposerDockProps) {
  const { chatId, dbChatId, nodeId, composerScope, isMobile, isBotHome } = chat
  const session = useChatSessionStore()
  const steers = useChatSession((state) => state.steers)
  const changingEnvironment = useChatSession((state) => state.changingEnvironment)
  const bindingVoice = useChatSession((state) => state.bindingVoice)
  const compacting = useChatSession((state) => state.compacting) || compactingInTurn
  const pendingSkill = useChatSession((state) => state.pendingSkill)
  const consumePendingSkill = useCallback(() => session.setState({ pendingSkill: null }), [session])

  const runsElsewhere = !!sshEnvironment
  const nativeComposer = isMobile && hasNativeComposer()
  const pending = usePendingContext(chat, runsElsewhere)
  // Claude Code's guess at what the user types next, pushed after each turn.
  const promptSuggestion = useChatPromptSuggestion(chat.chatRef)
  const messagePlaceholder = useMessagePlaceholder(chat)
  const [initialSkills] = useState(() => getChatDraftSkills(chatId))
  const saveSkills = useCallback((skills: SlashCommandItem[]) => setChatDraftSkills(chatId, skills), [chatId])
  const environment: EnvironmentProps = {
    chat,
    sshEnvironment,
    canPick: (savedProviderId ?? chat.providerId) === 'custom' && readOnlyReason == null,
    busy: isGenerating || turnSettling || compacting,
  }
  // A draft still picks its agent and project there; a phone's composer is drawn by the
  // system, with no room for this; a read-only chat has no composer.
  const placeAbove = isDraft || isMobile || readOnlyReason != null
  const place = useComposerPlace(environment, !placeAbove)
  const steerable = isGenerating && settings.supportsInjection && !!liveChatId

  return (
    <div
      ref={dockRef}
      style={{ '--transcript-gutter': `${gutter}px` } as CSSProperties}
      className={cn(
        'relative w-full mx-auto pt-0',
        isBotHome
          ? 'max-w-[min(48rem,calc(100%-2*var(--transcript-gutter,0px)))] px-6 pb-5'
          : 'max-w-[min(56rem,calc(100%-2*var(--transcript-gutter,0px)))] px-4 pb-[max(1rem,var(--ios-shell-safe-bottom,0px))]',
        // Phone: floats over the bottom of the transcript, which scrolls on
        // under its glass (the card itself is frosted; around it, nothing).
        // `absolute` also anchors the floating metrics row (see below).
        isMobile && 'absolute inset-x-0 bottom-0 z-20 px-3 pb-[calc(0.5rem+env(safe-area-inset-bottom))]',
        isMobile &&
          'group-data-[keyboard-open=true]/mobile-shell:fixed group-data-[keyboard-open=true]/mobile-shell:bottom-[var(--keyboard-height)] group-data-[keyboard-open=true]/mobile-shell:z-50 group-data-[keyboard-open=true]/mobile-shell:max-w-none group-data-[keyboard-open=true]/mobile-shell:px-4 group-data-[keyboard-open=true]/mobile-shell:pb-1 group-data-[keyboard-open=true]/mobile-shell:pt-2',
        // Hidden, not unmounted, while the transcript loads: the composer keeps
        // its draft and its measured height, and it can't be tapped or focused.
        hidden && 'invisible',
      )}
    >
      <ConnectionNotice connection={connection} glass={isMobile} />
      <CompactionNotice compacting={compacting} compacted={compacted} glass={isMobile} />
      {cacheExpired && (
        <CacheExpiredNotice usedTokens={usage.usedTokens} onDismiss={onDismissCacheExpired} glass={isMobile} />
      )}
      {!usageInPanel && <ContextPill pillsRef={pillsRef} chat={chat} context={usage.context} />}
      {todos.length > 0 && (
        <div className="mb-2 max-h-[150px] overflow-y-auto rounded-xl border border-border/50 bg-background px-3 py-2 code-scrollbar dark:border-border/35">
          <TodoQueue todos={todos} live={status === 'streaming' || status === 'submitted'} />
        </div>
      )}
      {header}
      <AppContextTray tabId={chatId} />
      {!runsElsewhere && (
        <>
          <AnnotationTray workspaceId={composerScope} nodeId={nodeId} chatId={dbChatId} />
          {/* The iOS composer draws these itself, as inline chips. */}
          {!nativeComposer && <SelectedTextTray workspaceId={composerScope} nodeId={nodeId} chatId={dbChatId} />}
          <LineCommentTray workspaceId={composerScope} nodeId={nodeId} />
        </>
      )}
      <WorkflowApprovalsBar chatId={liveChatId} />
      {goal.goal && (
        <GoalBanner
          goal={goal.goal}
          pending={goal.pending || !dbChatId}
          isGenerating={isGenerating}
          onClear={goal.clear}
          onPause={goal.pause}
          onResume={goal.resume}
        />
      )}
      {placeAbove && <EnvironmentLine isDraft={isDraft} {...environment} />}
      {readOnlyReason != null ? (
        <div
          role="status"
          className={cn(
            'rounded-xl px-4 py-3 text-xs text-muted-foreground',
            isMobile ? 'liquid-glass' : 'border border-border/50 bg-muted/20 dark:border-border/35',
          )}
        >
          {readOnlyReason}
        </div>
      ) : (
        <>
          {/* Sits right on the composer's top edge, so nothing goes between them. */}
          <SteerTray
            items={steers}
            canRetry={isGenerating}
            canWithdraw={isGenerating && settings.supportsSteerWithdraw}
            canSendNow={isGenerating && settings.supportsSteerSendNow}
            onControl={queue.control}
            onRetry={queue.retry}
            onDismiss={queue.dismiss}
          >
            {dbChatId != null && <ScheduledTray chatId={dbChatId} visible={visible} busy={isGenerating} />}
          </SteerTray>
          <ChatComposer
            voice={voice}
            // `invisible` above only hides the web composer: the packaged apps draw a native
            // one over its spacer, which keeps its box, so it has to be told to hide too.
            visible={visible && !hidden}
            promptSuggestion={promptSuggestion}
            messagePlaceholder={messagePlaceholder}
            isOperonProvider={settings.activeProviderId === 'custom'}
            dbChatId={liveChatId}
            quotaAt={quotaSendTime(settings.model, usage.codexRateLimits, usage.claudeRateLimits)}
            changingEnvironment={changingEnvironment || bindingVoice}
            onSubmit={onSubmit}
            status={status}
            onStop={onStop}
            isGenerating={isGenerating}
            selectedModel={settings.selectedModel}
            availableModels={settings.availableModels}
            model={settings.model}
            setModel={controls.setModel}
            otherAgentModels={otherAgentModels}
            onSwitchAgent={onSwitchAgent}
            modelRefresh={settings.modelRefresh}
            onOpenModelPicker={onSwitchAgent && onModelsOpen}
            thinkingEffort={settings.thinkingEffort}
            setThinkingEffort={controls.setThinkingEffort}
            thinkingEffortOptions={settings.thinkingEffortOptions}
            modeOptions={settings.modeOptions}
            currentMode={settings.currentMode}
            setMode={controls.setMode}
            botManaged={botManaged}
            supportsDynamicSwitch={canDynamicSwitch}
            canEditTurnSettings={settings.supportsDynamicSwitch || settings.isCodex}
            canSteer={steerable}
            steerPending={steers.some((item) => item.status === 'sending')}
            onSteer={queue.send}
            serviceTierOptions={settings.serviceTierOptions}
            currentServiceTier={settings.currentServiceTier}
            toggleFastMode={controls.toggleFastMode}
            contextWindow={
              botManaged || (isMobile && !usageInPanel && !nativeComposer) ? undefined : usage.contextWindow
            }
            place={place}
            goalSupported={goal.supported}
            goalArmed={goal.armed}
            onToggleGoal={goal.toggle}
            planArmed={settings.planArmed}
            onTogglePlan={goal.planSupported ? goal.togglePlan : undefined}
            slashCommands={settings.slashCommands}
            compactWhenIdle={isMobile}
            floating={isMobile}
            mobileKeyboardOpen={isMobile && mobileKeyboardOpen}
            hasPreviewComments={pending.hasPreviewNotes}
            hasPendingContext={pending.any}
            quotes={nativeComposer ? pending.quotes : undefined}
            onRemoveQuote={removeQuote}
            pendingSkill={pendingSkill}
            onPendingSkillConsumed={consumePendingSkill}
            initialSkills={initialSkills}
            onSkillsChange={saveSkills}
          />
        </>
      )}
    </div>
  )
})

const removeQuote = (id: string) => useSelectedTextStore.getState().remove(id)

/** What is waiting to go out with the next message, as far as the composer has to know. */
function usePendingContext({ composerScope, nodeId, dbChatId }: ChatIdentity, runsElsewhere: boolean) {
  const annotationItems = useAnnotationsStore((state) => state.items)
  const lineComments = useLineCommentsStore(
    (state) => lineCommentsForWorkspace(state.items, composerScope, nodeId).length > 0,
  )
  const selectedText = useSelectedTextStore((state) => state.items)
  return useMemo(() => {
    if (runsElsewhere) return { any: false, hasPreviewNotes: false, quotes: [] }
    const annotations = annotationsForWorkspace(annotationItems, composerScope, nodeId, dbChatId)
    const quotes = selectedTextForChat(selectedText, composerScope, dbChatId, nodeId)
    return {
      any: annotations.length > 0 || lineComments || quotes.length > 0,
      hasPreviewNotes: annotations.some((note) => note.preview),
      quotes,
    }
  }, [runsElsewhere, annotationItems, lineComments, selectedText, composerScope, nodeId, dbChatId])
}

/** Where a chat is not an ordinary one, the empty composer says who is being written to. */
function useMessagePlaceholder({
  embedded,
  isProjectChat,
  isReviewChat,
  isBotHome,
  coordinatorTitle,
}: ChatIdentity): string | undefined {
  const intl = useIntl()
  if (embedded)
    return intl.formatMessage({ id: 'project.thread.reply', defaultMessage: 'Reply directly to this thread…' })
  if (isProjectChat) return intl.formatMessage({ id: 'project.chat.message', defaultMessage: 'Message the project…' })
  if (isReviewChat)
    return intl.formatMessage({
      id: 'codeReview.assistant.placeholder',
      defaultMessage: 'Ask about this pull request…',
    })
  if (isBotHome && coordinatorTitle)
    return intl.formatMessage(
      { id: 'bots.messagePlaceholder', defaultMessage: 'Message {name}…' },
      { name: coordinatorTitle },
    )
  return undefined
}

interface EnvironmentProps {
  chat: ChatIdentity
  sshEnvironment: SshEnvironmentRef | undefined
  /** This agent can move between environments during a conversation. */
  canPick: boolean
  busy: boolean
}

/** Whether the chat's environments can still be changed after its first message. */
function picksEnvironment({ chat: { dbChatId, tab }, canPick }: EnvironmentProps): boolean {
  return !!dbChatId && canPick && !tab?.isSubAgent && !tab?.isSideChat
}

/**
 * Where the chat runs, for the composer's toolbar: the picker while it can change, a
 * name when it is somewhere else (an SSH host, another of the user's machines), nothing
 * for an ordinary chat on this machine.
 */
function useComposerPlace(environment: EnvironmentProps, enabled: boolean): ComposerPlace | undefined {
  const { chat, sshEnvironment } = environment
  const picks = enabled && picksEnvironment(environment)
  const { data: additional } = useChatEnvironments(picks ? chat.dbChatId : undefined)
  const { shortName, unreachable } = useRemoteMachine(enabled ? chat.nodeId : undefined)
  if (!enabled) return undefined
  if (picks) {
    return {
      label: `${sshEnvironment?.name ?? 'local'}+${additional?.length ?? 0}`,
      node: <ChatEnvironmentPicker {...environment} inToolbar />,
    }
  }
  if (sshEnvironment) return { label: sshEnvironment.name, node: <SshPlace environment={sshEnvironment} /> }
  if (chat.nodeId == null) return undefined
  return { label: `${shortName}|${unreachable}`, node: <RemotePlace nodeId={chat.nodeId} /> }
}

function ChatEnvironmentPicker({ chat, sshEnvironment, busy, inToolbar }: EnvironmentProps & { inToolbar?: boolean }) {
  const { chatId, dbChatId, nodeId, workspaceId, isMobile } = chat
  const setChanging = useSetChangingEnvironment()
  const localDir = useProjectStore((s) => findWorkspaceOn(s, nodeId, workspaceId)?.worktreePath ?? null)
  return (
    <EnvironmentPicker
      onChanging={setChanging}
      tabId={chatId}
      chatId={dbChatId}
      selected={sshEnvironment}
      localDir={localDir}
      isMobile={isMobile}
      busy={busy}
      inToolbar={inToolbar}
    />
  )
}

function useSetChangingEnvironment() {
  const session = useChatSessionStore()
  return useCallback((changingEnvironment: boolean) => session.setState({ changingEnvironment }), [session])
}

/** The same above the composer, where its toolbar can't say it. A draft chooses it here. */
function EnvironmentLine({ isDraft, ...environment }: EnvironmentProps & { isDraft: boolean }) {
  const { chat, sshEnvironment } = environment
  const bindingVoice = useChatSession((state) => state.bindingVoice)
  const setChanging = useSetChangingEnvironment()

  if (isDraft) {
    return (
      <div inert={bindingVoice} className="contents">
        <DraftChatBar
          onChanging={setChanging}
          tabId={chat.chatId}
          providerId={chat.tab?.providerId ?? chat.providerId}
          workspaceId={chat.workspaceId}
          sshEnvironment={sshEnvironment}
          isMobile={chat.isMobile}
        />
      </div>
    )
  }
  if (picksEnvironment(environment)) {
    return (
      <div className="mb-1.5 flex min-w-0 items-center px-1">
        <ChatEnvironmentPicker {...environment} />
      </div>
    )
  }
  if (sshEnvironment) {
    return (
      <div className="mb-1.5 flex min-w-0 items-center gap-1.5 px-3 text-xs text-muted-foreground">
        <Server className="size-3.5 shrink-0" />
        <span className="truncate">{sshEnvironment.name}</span>
        <span className="shrink-0">SSH</span>
      </div>
    )
  }
  return chat.nodeId != null ? <RemoteMachineLabel nodeId={chat.nodeId} /> : null
}

/**
 * The context window as a pill, for a provider without a Session panel to show
 * it in. It floats just above the composer, over the bottom of the transcript,
 * instead of sitting in the layout, so it costs no height. The row lets clicks
 * through to the transcript underneath; only the pill itself takes them.
 */
function ContextPill({
  pillsRef,
  chat: { dbChatId, isMobile },
  context,
}: {
  pillsRef: RefObject<HTMLDivElement | null>
  chat: ChatIdentity
  context: SessionUsage['context']
}) {
  const details = context && {
    chatId: dbChatId,
    detailedContextUsage: context.detailedContextUsage,
    maxTokens: context.maxTokens,
    usage: context.usage,
    usedTokens: context.usedTokens,
  }
  return (
    <div
      ref={pillsRef}
      className={cn(
        'flex items-start gap-2',
        isMobile
          ? 'pointer-events-none absolute bottom-full right-3 z-20 mb-1 max-w-[calc(100%-1.5rem)] flex-wrap justify-end [&>*]:pointer-events-auto'
          : // Spans the composer's width (not sized to content) so the
            // `@container` queries below still have a width to measure.
            '@container pointer-events-none absolute inset-x-4 bottom-full z-10 mb-2 min-w-0 flex-nowrap items-center justify-end [&>*]:pointer-events-auto',
      )}
    >
      {details &&
        (isMobile ? (
          <MobileContextUsage {...details} />
        ) : (
          <Context {...details}>
            <ContextTrigger className={PILL_CLASS} />
            <ContextContent>
              <ContextDetailedContent />
            </ContextContent>
          </Context>
        ))}
    </div>
  )
}

// Keep the blur small: at 24px the black text underneath averaged out into a
// flat grey slab; at 8px with a 75% fill the pill reads white with only a faint
// hint of what's behind it.
// `!`: the triggers' own `shadow-none` survives cn(), which can't tell that
// the custom `shadow-card` replaces it.
const PILL_CLASS =
  'shrink-0 border-border/50 bg-popover/75 shadow-card! backdrop-blur-sm backdrop-saturate-[1.8] dark:border-border/35 @max-[460px]:gap-1 @max-[460px]:px-2'
