import { memo, useCallback, useEffect, useRef, useState } from 'react'
import { Loader2, RefreshCw, X } from 'lucide-react'
import { FormattedMessage, useIntl } from 'react-intl'
import { cn } from '@/lib/utils'

import { useGitDiffStat, useGitStatus } from '@/lib/git-queries'
import { NO_SESSION, useAgentSessionState } from '@/lib/agent-session-queries'
import { useChatTasks } from '@/stores/chat-background-task-store'
import { useChatChildren } from '@/hooks/useChatChildren'
import { ChildrenSection } from './ChildrenSection'
import { hasNativeTabBar, nativePlatform } from '@/lib/native'
import { useBackHandler } from '@/hooks/useAndroidBackButton'
import { useMobileBackBarOffset } from '@/components/mobile/MobileHeader'
import { MobileSheet } from '@/components/mobile/MobileSheet'
import { CARD } from './session-panel-parts'
import { SkillDetail } from './SkillDetail'
import type { OperonSkillDTO } from './agentControl'
import { useChatRef } from '@/lib/chat-api-context'
import { IconButton } from '@/components/ui/icon-button'
import { SessionFactRows, type SessionFacts } from './SessionFactRows'
import { McpSection, isMcpProblem } from './McpSection'
import { TeamSection, memberNeedsAttention } from './TeamSection'
import { Stat } from './section-state'
import { ClaudeTasksSection, TasksSection } from './TasksSection'
import { CronSection, ExtensionsSection, PluginsSection, SkillsSection, SubagentsSection } from './OperonSections'
import { useResettableState } from '@/hooks/useResettableState'

interface AgentPanelProps {
  open: boolean
  /**
   * Whether this chat is the one on screen. A background tab keeps the panel laid
   * out (so switching back doesn't slide the chat over again) but stops polling and
   * listening for Escape. Defaults to `open`.
   */
  live?: boolean
  chatId: number | undefined
  providerId: string | undefined
  /** The chat has a turn in progress (its session may have just started). */
  running?: boolean
  onClose: () => void
  /** Add a skill to the composer as a chip — how a skill row hands itself over. */
  onUseSkill?: (skill: OperonSkillDTO) => void
  /**
   * `inline` (desktop): a column of cards the chat makes room for, toggled from the
   * chat's top-right button. `overlay` uses a floating sheet on iOS and a
   * full-screen inspector in the other phone shells.
   */
  variant?: 'inline' | 'overlay'
  /**
   * Inline, but the chat is too narrow to make room for the column: it lies over the
   * chat on a surface of its own, and a click on the chat puts it away.
   */
  floating?: boolean
  /**
   * Read-outs the chat already holds — its context window, the plan's quota — shown
   * as open cards under the overview. On desktop this is where they live; the chat
   * no longer floats them over the transcript.
   */
  usageCards?: SessionUsageCard[]
  /** Where and with what the chat runs — read out at the top of the overview. */
  facts?: SessionFacts
}

export interface SessionUsageCard {
  key: string
  icon: React.ComponentType<{ className?: string }>
  title: React.ReactNode
  content: React.ReactNode
}

const EMPTY_USAGE_CARDS: SessionUsageCard[] = []

/** The inline column's width — ChatPanel pads the chat by the same amount to make room. */
export const SESSION_PANEL_WIDTH = 344

const SESSION_PANEL_WIDTH_CLASS = 'w-[344px]'

export const SESSION_PANEL_PAD_CLASS = 'pr-[344px]'

// At least the panel's transition below (300ms overlay, 220ms inline) — it's how
// long we wait after close before unmounting, so the slide-out can finish.
const PANEL_TRANSITION_MS = 300

// Sections whose contents change on their own (connection state, running work)
// re-poll while the panel is open; the static ones only load on open + manual
// refresh. Anything shown here is a *state* readout, so a stale snapshot with a
// pulsing dot on it would be a lie.
const LIVE_POLL_MS = 4000

// The branch line: a checkout is rare and `git status` costs more than a poll of
// the runtime, so it refreshes slower (and on the panel's refresh button).
const GIT_POLL_MS = 15000

/** Pull requests listed; each is asked for on GitHub. */
const MAX_PULLS = 3

/**
 * Right-side column of cards reading out what this operon session currently has
 * loaded and how it's doing — MCP servers and their connection state, available
 * skills, background tasks, subagents, schedules, plugins.
 *
 * It's an inspector, not an event log: the summary strip answers "is anything
 * wrong / anything running" without expanding a thing, and the sections you're
 * most likely to be asking about start open. Non-modal on purpose — you're
 * meant to keep it up while the agent works. Everything goes through
 * `POST /api/ai/agent-control` via `agentControl.ts`.
 */
// Memoized: ChatPanel re-renders on every streamed chunk, and redrawing the open
// panel (MCP rows, skills, usage cards) each time cost ~30ms a chunk in dev.
export const AgentPanel = memo(function AgentPanel({
  open,
  live = open,
  chatId,
  providerId,
  running = false,
  onClose,
  onUseSkill,
  variant = 'inline',
  floating = false,
  usageCards = EMPTY_USAGE_CARDS,
  facts,
}: AgentPanelProps) {
  const intl = useIntl()
  // Two-phase open/close so the panel can animate both IN and OUT:
  //   `render` keeps it mounted a beat longer than `open`, so the slide-out has
  //            time to play before we remove it from the DOM;
  //   `active` drives the on-screen position — it flips on one frame AFTER mount
  //            (so the browser animates from off-screen) and off the moment we close.
  const [render, setRender, resetRender] = useResettableState(open)
  // Mounted already open (a tab first shown with the panel up): no slide-in.
  const [active, setActive, resetActive] = useResettableState(open)
  /** The panel's second layer: a skill read out in full. `null` = the list. */
  const [skillDetail, setSkillDetail, resetSkillDetail] = useResettableState<OperonSkillDTO | null>(null)
  const overlay = variant === 'overlay'
  const sheet = overlay && nativePlatform() === 'ios'
  // On the phone the native back button (iOS bar, Android key) steps out of a
  // skill, then out of the panel, before it leaves the conversation.
  useBackHandler(open && live && overlay && !sheet, () => (skillDetail ? setSkillDetail(null) : onClose()))
  const overlayTop = useMobileBackBarOffset()

  // Mount immediately on open; slide off-screen as soon as we close.
  const [seenOpen, setSeenOpen] = useState(open)
  if (seenOpen !== open) {
    setSeenOpen(open)
    if (open) {
      resetRender(true)
    } else {
      resetSkillDetail(null)
      resetActive(false)
    }
  }

  // Unmount once the exit has finished.
  useEffect(() => {
    if (open) return
    const id = setTimeout(() => setRender(false), PANEL_TRANSITION_MS)
    return () => clearTimeout(id)
  }, [open, setRender])

  // Slide to on-screen one frame after mounting.
  useEffect(() => {
    if (sheet || !open) return
    const id = requestAnimationFrame(() => setActive(true))
    return () => cancelAnimationFrame(id)
  }, [open, setActive, sheet])

  // Close on Escape while open.
  useEffect(() => {
    if (!open || !live || sheet) return
    const onKey = (e: KeyboardEvent) => {
      // Already handled (the composer stopping a reply, a menu closing): not ours.
      if (e.key === 'Escape' && !e.defaultPrevented) onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, live, onClose, sheet])

  // Floating, it covers the chat, so using the chat closes it. Only the chat it lies
  // over: the top bar's button toggles it, and would open it again.
  const columnRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open || !live || !floating) return
    const column = columnRef.current
    const chat = column?.parentElement
    const onPointerDown = (e: PointerEvent) => {
      if (!(e.target instanceof Node) || !column?.contains(e.target)) onClose()
    }
    chat?.addEventListener('pointerdown', onPointerDown)
    return () => chat?.removeEventListener('pointerdown', onPointerDown)
  }, [open, live, floating, onClose])

  // Fetching lives up here rather than per-section so the summary strip, the
  // single refresh control and the no-session check all see the same data.
  const fullSessionInspector = providerId === 'custom'
  const id = chatId ?? -1
  // Remounts per-session section state (an expanded server, a pending toggle) on switch.
  const sessionKey = `${providerId ?? 'none'}:${id}`
  const { mcp, tasks, subagents, skills, cron, extensions, peers, plugins } = useAgentSessionState({
    providerId,
    chatId,
    open: open && live,
    fullInspector: fullSessionInspector,
    pollMs: LIVE_POLL_MS,
    running,
  })

  // Claude Code's task list arrives on the chat status stream, not from a poll.
  const chatRef = useChatRef(chatId)
  const claudeTasks = useChatTasks(providerId === 'claude-code' ? chatRef : undefined)
  const claudeRunning = claudeTasks.filter((t) => t.status === 'running').length
  // The external agents this chat started: each a conversation of its own, so not in
  // any of this session's lists. (Its own subagents are, and have their cards below.)
  const childAgents = useChatChildren(chatRef)

  const servers = mcp.data?.servers ?? []
  const skillList = skills.data?.skills ?? []
  const taskList = tasks.data?.tasks ?? []
  const subagentList = subagents.data?.subagents ?? []
  const cronList = cron.data?.tasks ?? []
  const pluginList = plugins.data ?? []

  const mcpConnected = servers.filter((s) => s.status === 'connected').length
  // An ACP agent reports no server status, so "0/3 connected" would read as three failures.
  const mcpStatusUnknown = servers.length > 0 && servers.every((s) => s.status === 'configured')
  const mcpProblems = servers.filter(isMcpProblem).length
  const runningTasks = taskList.filter((t) => t.status === 'running').length
  const runningAgents = subagentList.filter((s) => s.status === 'running').length
  const brokenPlugins = pluginList.filter((p) => p.hasErrors).length
  const teamMembers = peers.data?.teams.flatMap((t) => t.members) ?? []
  const runningMembers = teamMembers.filter((m) => m.status === 'running').length
  const blockedMembers = teamMembers.filter(memberNeedsAttention).length
  const teamPaused = peers.data?.stats?.exceeded != null || peers.data?.teams.some((t) => t.stats?.exceeded != null)

  // The branch can change under the chat (a checkout in the terminal), so read it
  // from git while the panel is up instead of trusting the workspace record.
  const cwd = facts?.cwd ?? null
  const gitOptions = { enabled: open && live && cwd != null, refetchInterval: open && live ? GIT_POLL_MS : undefined }
  const git = useGitStatus(cwd ?? '', gitOptions)
  const diffStat = useGitDiffStat(cwd ?? '', gitOptions)
  // Only the ones its replies link to: every chat on a branch shares the branch's own.
  const pulls = facts?.pulls?.slice(0, MAX_PULLS) ?? []

  const reloadAll = useCallback(() => {
    if (cwd != null) {
      void git.refetch()
      void diffStat.refetch()
    }
    mcp.reload()
    if (fullSessionInspector) {
      tasks.reload()
      subagents.reload()
      skills.reload()
      cron.reload()
      plugins.reload()
      extensions.reload()
      peers.reload()
    }
  }, [cwd, git, diffStat, fullSessionInspector, mcp, tasks, subagents, skills, cron, plugins, extensions, peers])

  const refreshing =
    mcp.loading ||
    (fullSessionInspector &&
      (tasks.loading ||
        subagents.loading ||
        skills.loading ||
        cron.loading ||
        plugins.loading ||
        extensions.loading ||
        peers.loading))
  const noSession = chatId == null || (mcp.error != null && NO_SESSION.test(mcp.error))
  const anySettled = mcp.settled || (fullSessionInspector && skills.settled)

  if (!render) return null

  const refreshLabel = intl.formatMessage({ id: 'editor.session.refresh', defaultMessage: 'Refresh session state' })
  const RefreshIcon = refreshing ? Loader2 : RefreshCw
  const overview = (
    // The overview card replaces the old title bar + summary strip: what the session
    // is and whether anything is wrong, readable without expanding a thing.
    <section className={cn(CARD, 'shrink-0 px-3 py-2.5', sheet && 'px-3.5 py-3')}>
      {/* No icon: the top-bar button that opened it already says what this is. */}
      {!sheet && (
        <div className="flex items-center gap-2">
          <span className="flex-1 text-[13px] font-semibold tracking-tight">
            <FormattedMessage id="editor.session.title" defaultMessage="Session" />
          </span>
          {!noSession && !skillDetail && (
            <IconButton onClick={reloadAll} disabled={refreshing} label={refreshLabel}>
              <RefreshIcon className={cn('size-3.5', refreshing && 'animate-spin')} />
            </IconButton>
          )}
          {/* Inline, the top-bar button closes it; in the apps the shell's back does.
            Only a phone browser has nothing else to close it with. */}
          {overlay && !hasNativeTabBar() && (
            <IconButton
              onClick={onClose}
              label={intl.formatMessage({ id: 'editor.session.close', defaultMessage: 'Close session panel' })}
            >
              <X className="h-4 w-4" />
            </IconButton>
          )}
        </div>
      )}
      {/* Workspace facts first: they hold before the first message, too. */}
      <SessionFactRows
        sheet={sheet}
        cwd={facts?.sshCwd ?? cwd}
        git={git.data}
        diffStat={diffStat.data}
        model={facts?.model}
        effort={facts?.effort}
        nodeId={facts?.nodeId ?? undefined}
        sshName={facts?.sshName}
        parentChat={facts?.parentChat}
        pulls={pulls}
        live={open && live}
      />
      {noSession ? (
        <div
          className={cn(
            'mt-1 text-[11px] leading-relaxed text-muted-foreground',
            sheet && 'mt-3 text-[13px] leading-5',
          )}
        >
          <FormattedMessage
            id="editor.session.noneHint"
            defaultMessage="MCP servers, skills and running work show up here once you send a message."
          />
        </div>
      ) : (
        <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
          {!anySettled ? (
            <span className="flex items-center gap-1.5 text-muted-foreground">
              <Loader2 className="h-3 w-3 animate-spin" />{' '}
              <FormattedMessage id="editor.session.loading" defaultMessage="Loading session…" />
            </span>
          ) : (
            <>
              <Stat tone={mcpProblems > 0 ? 'warn' : undefined}>
                MCP{' '}
                {providerId === 'codex' && !servers.length
                  ? '—'
                  : mcpStatusUnknown
                    ? servers.length
                    : `${mcpConnected}/${servers.length}`}
              </Stat>
              {fullSessionInspector ? (
                <>
                  <Stat>
                    <FormattedMessage
                      id="editor.session.stat.skills"
                      defaultMessage="{count, plural, one {# skill} other {# skills}}"
                      values={{ count: skillList.length }}
                    />
                  </Stat>
                  {runningTasks > 0 && (
                    <Stat tone="info">
                      <FormattedMessage
                        id="editor.session.stat.running"
                        defaultMessage="{count, plural, one {# background task} other {# background tasks}} running"
                        values={{ count: runningTasks }}
                      />
                    </Stat>
                  )}
                  {runningAgents > 0 && (
                    <Stat tone="info">
                      <FormattedMessage
                        id="editor.session.stat.subagents"
                        defaultMessage="{count, plural, one {# subagent} other {# subagents}}"
                        values={{ count: runningAgents }}
                      />
                    </Stat>
                  )}
                  {runningMembers > 0 && (
                    <Stat tone="info">
                      <FormattedMessage
                        id="editor.session.stat.teammates"
                        defaultMessage="{count, plural, one {# teammate} other {# teammates}} working"
                        values={{ count: runningMembers }}
                      />
                    </Stat>
                  )}
                  {teamPaused && (
                    <Stat tone="warn">
                      <FormattedMessage id="editor.session.stat.teamPaused" defaultMessage="team paused" />
                    </Stat>
                  )}
                  {cronList.length > 0 && (
                    <Stat>
                      <FormattedMessage
                        id="editor.session.stat.scheduled"
                        defaultMessage="{count} scheduled"
                        values={{ count: cronList.length }}
                      />
                    </Stat>
                  )}
                  {mcpProblems + brokenPlugins + blockedMembers > 0 && (
                    <Stat tone="danger">
                      <FormattedMessage
                        id="editor.session.stat.attention"
                        defaultMessage="{count} need attention"
                        values={{ count: mcpProblems + brokenPlugins + blockedMembers }}
                      />
                    </Stat>
                  )}
                </>
              ) : (
                <>
                  {claudeRunning > 0 && (
                    <Stat tone="info">
                      <FormattedMessage
                        id="editor.session.stat.running"
                        defaultMessage="{count, plural, one {# background task} other {# background tasks}} running"
                        values={{ count: claudeRunning }}
                      />
                    </Stat>
                  )}
                  {mcpProblems > 0 && (
                    <Stat tone="danger">
                      <FormattedMessage
                        id="editor.session.stat.attention"
                        defaultMessage="{count} need attention"
                        values={{ count: mcpProblems }}
                      />
                    </Stat>
                  )}
                </>
              )}
            </>
          )}
        </div>
      )}
    </section>
  )

  // Preserve the list's open sections and scroll position beneath the skill.
  const showList = sheet || !skillDetail
  const agentsSection =
    showList && childAgents.length > 0 ? (
      <ChildrenSection key={`agents:${sessionKey}`} chatId={id} agents={childAgents} />
    ) : null

  // Not behind `noSession`: the quota is the account's, and is worth reading before
  // the first message too. Context stays second (right below overview), background
  // tasks sit third, and account quota cards follow below.
  const renderUsageCard = ({ key, icon: Icon, title, content }: SessionUsageCard) => (
    <section key={key} className={cn(CARD, 'shrink-0')}>
      {/* The Section header without its chevron: these are read-outs, always open. */}
      <div className="flex h-9 items-center gap-1.5 px-3">
        <Icon className="h-3.5 w-3.5 shrink-0 text-muted-foreground/70" />
        <span className="flex-1 truncate text-[13px] font-semibold text-foreground/85">{title}</span>
      </div>
      <div className="px-3 pb-3">{content}</div>
    </section>
  )
  const contextCards = showList ? usageCards.filter((c) => c.key === 'context') : EMPTY_USAGE_CARDS
  const quotaCards = showList ? usageCards.filter((c) => c.key !== 'context') : EMPTY_USAGE_CARDS
  const detail = skillDetail && (
    <SkillDetail
      skill={skillDetail}
      onBack={sheet ? undefined : () => setSkillDetail(null)}
      onUse={() => {
        onUseSkill?.(skillDetail)
        setSkillDetail(null)
      }}
    />
  )

  const cards = (
    <>
      {overview}
      {contextCards.map(renderUsageCard)}
      {showList && (
        <>
          {providerId === 'claude-code' && claudeTasks.length > 0 && (
            <ClaudeTasksSection key={`tasks:${sessionKey}`} chatId={id} providerId={providerId} tasks={claudeTasks} />
          )}
          {fullSessionInspector && (!tasks.settled || taskList.length > 0) && (
            <TasksSection chatId={id} providerId={providerId} res={tasks} />
          )}
        </>
      )}
      {quotaCards.map(renderUsageCard)}
      {!showList ? (
        // The skill's file gets the rest of the column as one card of its own.
        <section className={cn(CARD, 'flex min-h-0 flex-1 flex-col overflow-hidden')}>{detail}</section>
      ) : noSession ? (
        // A chat with no session right now can still have agents out: each runs in a
        // conversation of its own.
        agentsSection
      ) : (
        <>
          {/* NOW — what this session is doing. Sections with nothing in them are not
              rendered at all: a card plus "nothing running" is a whole card spent
              saying there is nothing to see, and three of those in a row (tasks,
              subagents, schedules) is most of a screen. MCP is the exception — a
              session's servers are worth a glance even when all is well. */}
          {/* First: the one place that says which of them need you. */}
          {agentsSection}
          <McpSection
            key={sessionKey}
            chatId={id}
            res={mcp}
            emptyText={
              providerId === 'codex' ? (
                <FormattedMessage
                  id="editor.session.mcpUnreported"
                  defaultMessage="No MCP status reported for this session yet."
                />
              ) : (
                <FormattedMessage id="editor.session.mcpEmpty" defaultMessage="No MCP servers configured." />
              )
            }
            // Only these can reconnect a server; Codex, Qoder and the ACP agents report status only.
            canReconnect={providerId === 'claude-code' || providerId === 'opencode' || providerId === 'custom'}
            canToggle={providerId === 'claude-code' || providerId === 'opencode'}
          />
          {fullSessionInspector ? (
            <>
              {/* Hide only once we KNOW it is empty — a card that vanishes the
                  moment its first poll returns would flicker on every open. A team
                  with no teammates yet still shows: the team itself is the news. */}
              {(!peers.settled || (peers.data?.teams.length ?? 0) > 0) && <TeamSection res={peers} />}
              {(!subagents.settled || subagentList.length > 0) && <SubagentsSection res={subagents} />}
              <CronSection chatId={id} res={cron} />
              {/* CAPABILITIES — what it CAN do. Static, global, and mostly managed
                  elsewhere, so it sits below the live half and starts collapsed. */}
              <SkillsSection res={skills} onSelect={setSkillDetail} />
              <PluginsSection res={plugins} />
              <ExtensionsSection res={extensions} />
            </>
          ) : null}
        </>
      )}
    </>
  )

  if (sheet) {
    // A portal can escape a hidden chat. Only the visible one owns the sheet.
    return (
      <MobileSheet
        open={open && live}
        onClose={onClose}
        onBack={skillDetail ? () => setSkillDetail(null) : undefined}
        expandable
        title={skillDetail?.name ?? intl.formatMessage({ id: 'editor.session.title', defaultMessage: 'Session' })}
        titleAction={
          !noSession &&
          !skillDetail && (
            <button
              type="button"
              onClick={reloadAll}
              disabled={refreshing}
              aria-label={refreshLabel}
              className="grid size-11 place-items-center rounded-full text-foreground active:bg-row-hover disabled:text-muted-foreground"
            >
              <RefreshIcon className={cn('size-[18px]', refreshing && 'animate-spin')} />
            </button>
          )
        }
        sheetClassName="bg-[#f2f2f7] dark:bg-[#1c1c1e]"
        bodyClassName="relative flex min-h-0 max-h-none flex-auto flex-col overflow-hidden p-0"
      >
        <div
          className={cn(
            'min-h-0 space-y-3 overflow-y-auto overscroll-contain px-4 pb-[var(--sheet-bottom,1rem)]',
            '[&>section]:rounded-xl [&>section]:border-0 [&>section]:bg-background [&>section]:shadow-none dark:[&>section]:bg-[#2c2c2e]',
            '[&>section>[aria-expanded]]:h-11 [&>section>[aria-expanded]>span:first-of-type]:text-sm',
            detail && 'invisible',
          )}
          inert={!!detail}
        >
          {cards}
        </div>
        {detail && (
          <div className="absolute inset-x-4 bottom-[var(--sheet-bottom,1rem)] top-0 flex flex-col overflow-hidden rounded-xl bg-background dark:bg-[#2c2c2e]">
            {detail}
          </div>
        )}
      </MobileSheet>
    )
  }

  if (overlay) {
    return (
      // A page of its own, like any other pushed over a phone screen: an 88%
      // drawer left a squeezed sliver of the chat beside it and ran under the
      // status bar. It starts below the native back button, which closes it.
      <div
        className={cn(
          'fixed inset-0 z-40 flex flex-col bg-background',
          'transition-transform duration-300 ease-[cubic-bezier(0.32,0.72,0,1)] will-change-transform',
          active ? 'translate-x-0' : 'translate-x-full',
        )}
        style={{ paddingTop: overlayTop, paddingBottom: 'env(safe-area-inset-bottom)' }}
      >
        <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-3">{cards}</div>
      </div>
    )
  }

  return (
    // A column of separate cards on the chat's own background, not a drawer: no
    // surface, no edge line. The chat makes room for it (`SESSION_PANEL_PAD_CLASS`
    // in ChatPanel), so nothing sits underneath. Where it cannot (`floating`), the
    // column gets a surface and an edge. Opened and closed from the window's top
    // bar (TopBarControls).
    <div
      ref={columnRef}
      className={cn(
        'absolute inset-y-0 right-0 z-30 flex flex-col',
        SESSION_PANEL_WIDTH_CLASS,
        floating && 'max-w-full border-l border-border/50 bg-background shadow-drawer dark:border-border/35',
        // In step with ChatPanel's padding, which matches the right panel's animation.
        'transition-[transform,opacity] duration-[220ms] ease-[cubic-bezier(0.22,1,0.36,1)] will-change-transform',
        active ? 'translate-x-0 opacity-100' : 'translate-x-6 opacity-0',
      )}
    >
      <div
        className={cn(
          'code-scrollbar scroll-fade-y flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto py-3 pr-3',
          floating ? 'pl-3' : 'pl-1',
        )}
      >
        {cards}
      </div>
    </div>
  )
})
