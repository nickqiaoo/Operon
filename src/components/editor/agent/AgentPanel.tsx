import { memo, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  Bot,
  ChevronRight,
  Clock,
  CornerUpLeft,
  ExternalLink,
  Folder,
  GitBranch,
  Loader2,
  MessageSquare,
  Monitor,
  Plus,
  Power,
  PowerOff,
  Puzzle,
  Blocks,
  Radar,
  Server,
  RefreshCw,
  SquareStack,
  StopCircle,
  Trash2,
  UsersRound,
  X,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { FormattedMessage, useIntl } from 'react-intl'
import { cn } from '@/lib/utils'
import { ModelIcon } from '@/components/icons/ProviderLabel'
import { SkillIcon } from '@/components/icons/SkillIcon'
import { McpIcon } from '@/components/icons/McpIcon'
import { useRemoteMachine } from '@/lib/machine-reachability'
import { MachineActionsContext } from '@/components/web/MachineSwitcher'
import { openExternalUrl } from '@/lib/open-external'
import { openPluginsPage, openSettingsTab } from '@/lib/open-settings'

import { useGitDiffStat, useGitStatus, usePrForBranch, type WorkspaceDiffStat } from '@/lib/git-queries'
import { normalPullUrl, usePull } from '@/lib/code-review-queries'
import { openPull } from '@/lib/open-pull'
import { CheckIcon, PullIcon } from '@/components/code-review/parts'
import { DiffStatBadges } from '@/components/app-shell/content/review/DiffStats'
import { NO_SESSION, useAgentSessionState, useTaskOutput, type SessionResource } from '@/lib/agent-session-queries'
import { formatDuration } from '@/lib/format'
import { useChatTasks } from '@/stores/chat-background-task-store'
import { AgentChatNavigation, useOpenAgentTab } from '@/lib/agent-chat-navigation'
import { openParentChat, useChatChildren, type ParentChatInfo } from '@/hooks/useChatChildren'
import { fileCitationsToText } from '@/lib/file-citation'
import { ChildrenSection } from './ChildrenSection'
import type { BackgroundTaskSummary } from '@shared/background-tasks'
import { hasNativeTabBar, nativePlatform } from '@/lib/native'
import { useBackHandler } from '@/hooks/useAndroidBackButton'
import { useMobileBackBarOffset } from '@/components/mobile/MobileHeader'
import { MobileSheet } from '@/components/mobile/MobileSheet'
import type { PeerMemberDTO, PeerMemberStatus, PeersRosterDTO, PeersStatsDTO, PeerTeamDTO } from '@/types/peers'
import * as agent from './agentControl'
import { CARD, IconButton, INDENT, ROW, ROWS, RowStatus, Section, type RowState } from './session-panel-parts'
import { SkillDetail } from './SkillDetail'
import { DisbandConfirmDialog } from './DisbandConfirmDialog'
import type {
  OperonBackgroundTaskDTO,
  OperonCronTaskDTO,
  McpServerDTO,
  McpToolDTO,
  OperonPluginDTO,
  OperonSessionExtensionDTO,
  OperonSkillDTO,
  OperonSubagentDTO,
} from './agentControl'
import { useChatApi, useChatRef } from '@/lib/chat-api-context'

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
   * Read-outs the chat already holds — its context window, the plan's quota — shown
   * as open cards under the overview. On desktop this is where they live; the chat
   * no longer floats them over the transcript.
   */
  usageCards?: SessionUsageCard[]
  /** Where and with what the chat runs — read out at the top of the overview. */
  facts?: SessionFacts
}

export interface SessionFacts {
  /** The workspace's worktree; its live branch is read from git, not the name it was created with. */
  cwd?: string | null
  model?: { id: string; label: string; provider: string }
  effort?: string
  /** Another machine of the account the chat runs on; absent = this one. */
  nodeId?: string | null
  /** The SSH environment the chat runs in, when it does. */
  sshName?: string
  sshCwd?: string
  /** The pull requests the chat opened, newest first. */
  pulls?: readonly string[]
  /** The parent conversation that dispatched this child agent, if any. */
  parentChat?: ParentChatInfo | null
}

export interface SessionUsageCard {
  key: string
  icon: React.ComponentType<{ className?: string }>
  title: React.ReactNode
  content: React.ReactNode
}

const EMPTY_USAGE_CARDS: SessionUsageCard[] = []

/** The inline column's width — ChatPanel pads the chat by the same amount to make room. */
export const SESSION_PANEL_WIDTH_CLASS = 'w-[344px]'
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

// `agentControl` answers this when the chat has no runtime session yet — every
// section would show the same error, so we swap the whole body for one message.

function isMcpProblem(server: McpServerDTO): boolean {
  return (
    server.status === 'failed' ||
    server.status === 'needs-auth' ||
    server.status === 'needs-client-registration'
  )
}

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
export const AgentPanel = memo(function AgentPanel({ open, live = open, chatId, providerId, running = false, onClose, onUseSkill, variant = 'inline', usageCards = EMPTY_USAGE_CARDS, facts }: AgentPanelProps) {
  const intl = useIntl()
  // Two-phase open/close so the panel can animate both IN and OUT:
  //   `render` keeps it mounted a beat longer than `open`, so the slide-out has
  //            time to play before we remove it from the DOM;
  //   `active` drives the on-screen position — it flips on one frame AFTER mount
  //            (so the browser animates from off-screen) and off the moment we close.
  const [render, setRender] = useState(open)
  // Mounted already open (a tab first shown with the panel up): no slide-in.
  const [active, setActive] = useState(open)
  /** The panel's second layer: a skill read out in full. `null` = the list. */
  const [skillDetail, setSkillDetail] = useState<OperonSkillDTO | null>(null)
  const overlay = variant === 'overlay'
  const sheet = overlay && nativePlatform() === 'ios'
  // On the phone the native back button (iOS bar, Android key) steps out of a
  // skill, then out of the panel, before it leaves the conversation.
  useBackHandler(open && live && overlay && !sheet, () => (skillDetail ? setSkillDetail(null) : onClose()))
  const overlayTop = useMobileBackBarOffset()

  // Mount immediately on open; on close, defer the unmount until the exit finishes.
  useEffect(() => {
    if (open) {
      setRender(true)
      return
    }
    setSkillDetail(null)
    const id = setTimeout(() => setRender(false), PANEL_TRANSITION_MS)
    return () => clearTimeout(id)
  }, [open])

  // Slide to on-screen one frame after mounting; slide off-screen as soon as we close.
  useEffect(() => {
    if (sheet) return
    if (open && render) {
      const id = requestAnimationFrame(() => setActive(true))
      return () => cancelAnimationFrame(id)
    }
    if (!open) setActive(false)
  }, [open, render, sheet])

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
  const teamPaused = peers.data?.stats?.exceeded != null || peers.data?.teams.some(t => t.stats?.exceeded != null)

  // The branch can change under the chat (a checkout in the terminal), so read it
  // from git while the panel is up instead of trusting the workspace record.
  const cwd = facts?.cwd ?? null
  const gitOptions = { enabled: open && live && cwd != null, refetchInterval: open && live ? GIT_POLL_MS : undefined }
  const git = useGitStatus(cwd ?? '', gitOptions)
  const diffStat = useGitDiffStat(cwd ?? '', gitOptions)
  const branchPull = usePrForBranch(cwd ?? '', git.data?.current ?? null, gitOptions.enabled).data?.pr
  const pulls = [...new Set([...(branchPull ? [normalPullUrl(branchPull.url) ?? branchPull.url] : []), ...(facts?.pulls ?? [])])].slice(0, MAX_PULLS)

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
      (tasks.loading || subagents.loading || skills.loading || cron.loading || plugins.loading || extensions.loading || peers.loading))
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
      {!sheet && <div className="flex items-center gap-2">
        <span className="flex-1 text-[13px] font-semibold tracking-tight"><FormattedMessage id="editor.session.title" defaultMessage="Session" /></span>
        {!noSession && !skillDetail && (
          <IconButton onClick={reloadAll} disabled={refreshing} label={refreshLabel}>
            <RefreshIcon className={cn('size-3.5', refreshing && 'animate-spin')} />
          </IconButton>
        )}
        {/* Inline, the top-bar button closes it; in the apps the shell's back does.
            Only a phone browser has nothing else to close it with. */}
        {overlay && !hasNativeTabBar() && (
          <IconButton onClick={onClose} label={intl.formatMessage({ id: 'editor.session.close', defaultMessage: 'Close session panel' })}>
            <X className="h-4 w-4" />
          </IconButton>
        )}
      </div>}
      {/* Workspace facts first: they hold before the first message, too. */}
      <SessionFactRows sheet={sheet} cwd={facts?.sshCwd ?? cwd} git={git.data} diffStat={diffStat.data} model={facts?.model} effort={facts?.effort} nodeId={facts?.nodeId ?? undefined} sshName={facts?.sshName} parentChat={facts?.parentChat} pulls={pulls} live={open && live} />
      {noSession ? (
        <div className={cn("mt-1 text-[11px] leading-relaxed text-muted-foreground", sheet && "mt-3 text-[13px] leading-5")}>
          <div className="font-medium text-foreground/80"><FormattedMessage id="editor.session.none" defaultMessage="No active session" /></div>
          <FormattedMessage
            id="editor.session.noneHint"
            defaultMessage="Send a message to start one — its MCP servers, skills and running work show up here."
          />
        </div>
      ) : (
        <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
          {!anySettled ? (
            <span className="flex items-center gap-1.5 text-muted-foreground">
              <Loader2 className="h-3 w-3 animate-spin" /> <FormattedMessage id="editor.session.loading" defaultMessage="Loading session…" />
            </span>
          ) : (
            <>
              <Stat tone={mcpProblems > 0 ? 'warn' : undefined}>
                MCP {providerId === 'codex' && !servers.length ? '—' : mcpStatusUnknown ? servers.length : `${mcpConnected}/${servers.length}`}
              </Stat>
              {fullSessionInspector ? (
                <>
                  <Stat><FormattedMessage id="editor.session.stat.skills" defaultMessage="{count, plural, one {# skill} other {# skills}}" values={{ count: skillList.length }} /></Stat>
                  {runningTasks > 0 && <Stat tone="info"><FormattedMessage id="editor.session.stat.running" defaultMessage="{count, plural, one {# background task} other {# background tasks}} running" values={{ count: runningTasks }} /></Stat>}
                  {runningAgents > 0 && <Stat tone="info"><FormattedMessage id="editor.session.stat.subagents" defaultMessage="{count, plural, one {# subagent} other {# subagents}}" values={{ count: runningAgents }} /></Stat>}
                  {runningMembers > 0 && <Stat tone="info"><FormattedMessage id="editor.session.stat.teammates" defaultMessage="{count, plural, one {# teammate} other {# teammates}} working" values={{ count: runningMembers }} /></Stat>}
                  {teamPaused && <Stat tone="warn"><FormattedMessage id="editor.session.stat.teamPaused" defaultMessage="team paused" /></Stat>}
                  {cronList.length > 0 && <Stat><FormattedMessage id="editor.session.stat.scheduled" defaultMessage="{count} scheduled" values={{ count: cronList.length }} /></Stat>}
                  {mcpProblems + brokenPlugins + blockedMembers > 0 && (
                    <Stat tone="danger">
                      <FormattedMessage id="editor.session.stat.attention" defaultMessage="{count} need attention" values={{ count: mcpProblems + brokenPlugins + blockedMembers }} />
                    </Stat>
                  )}
                </>
              ) : (
                <>
                  {claudeRunning > 0 && <Stat tone="info"><FormattedMessage id="editor.session.stat.running" defaultMessage="{count, plural, one {# background task} other {# background tasks}} running" values={{ count: claudeRunning }} /></Stat>}
                  {mcpProblems > 0 && (
                    <Stat tone="danger">
                      <FormattedMessage id="editor.session.stat.attention" defaultMessage="{count} need attention" values={{ count: mcpProblems }} />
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
  const agentsSection = showList && childAgents.length > 0 ? (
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
  const detail = skillDetail && <SkillDetail
    skill={skillDetail}
    onBack={sheet ? undefined : () => setSkillDetail(null)}
    onUse={() => {
      onUseSkill?.(skillDetail)
      setSkillDetail(null)
    }}
  />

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
        <section className={cn(CARD, 'flex min-h-0 flex-1 flex-col overflow-hidden')}>
          {detail}
        </section>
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
            emptyText={providerId === 'codex'
              ? <FormattedMessage id="editor.session.mcpUnreported" defaultMessage="No MCP status reported for this session yet." />
              : <FormattedMessage id="editor.session.mcpEmpty" defaultMessage="No MCP servers configured." />}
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
        titleAction={!noSession && !skillDetail && (
          <button type="button" onClick={reloadAll} disabled={refreshing} aria-label={refreshLabel}
            className="grid size-11 place-items-center rounded-full text-foreground active:bg-row-hover disabled:text-muted-foreground">
            <RefreshIcon className={cn('size-[18px]', refreshing && 'animate-spin')} />
          </button>
        )}
        sheetClassName="bg-[#f2f2f7] dark:bg-[#1c1c1e]"
        bodyClassName="relative flex min-h-0 max-h-none flex-auto flex-col overflow-hidden p-0"
      >
        <div className={cn(
          'min-h-0 space-y-3 overflow-y-auto overscroll-contain px-4 pb-[var(--sheet-bottom,1rem)]',
          '[&>section]:rounded-[14px] [&>section]:border-0 [&>section]:bg-background [&>section]:shadow-none dark:[&>section]:bg-[#2c2c2e]',
          '[&>section>[aria-expanded]]:h-11 [&>section>[aria-expanded]>span:first-of-type]:text-sm',
          detail && 'invisible',
        )} inert={!!detail}>
          {cards}
        </div>
        {detail && <div className="absolute inset-x-4 bottom-[var(--sheet-bottom,1rem)] top-0 flex flex-col overflow-hidden rounded-[14px] bg-background dark:bg-[#2c2c2e]">
          {detail}
        </div>}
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
    // surface, no edge line. The chat makes room for it (`SESSION_PANEL_WIDTH`
    // padding in ChatPanel), so nothing sits underneath and clicks never need to
    // pass through. Opened and closed from the window's top bar (TopBarControls).
    <div
      className={cn(
        'absolute inset-y-0 right-0 z-30 flex flex-col',
        SESSION_PANEL_WIDTH_CLASS,
        // In step with ChatPanel's padding, which matches the right panel's animation.
        'transition-[transform,opacity] duration-[220ms] ease-[cubic-bezier(0.22,1,0.36,1)] will-change-transform',
        active ? 'translate-x-0 opacity-100' : 'translate-x-6 opacity-0',
      )}
    >
      <div className="code-scrollbar scroll-fade-y flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto py-3 pl-1 pr-3">{cards}</div>
    </div>
  )
})

type Resource<T> = SessionResource<T>

// ── primitives ───────────────────────────────────────────────────────────────
/** Last few segments of a long path — the full one is in the tooltip. */
function shortPath(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean)
  return parts.length > 3 ? `…/${parts.slice(-3).join('/')}` : path
}

function SessionFactRows({
  sheet,
  cwd,
  git,
  diffStat,
  model,
  effort,
  nodeId,
  sshName,
  parentChat,
  pulls,
  live,
}: {
  sheet: boolean
  pulls: readonly string[]
  live: boolean
  cwd: string | null
  git?: { current: string | null; ahead: number; behind: number; files: unknown[] }
  diffStat?: WorkspaceDiffStat
  model?: SessionFacts['model']
  effort?: string
  nodeId?: string
  sshName?: string
  parentChat?: ParentChatInfo | null
}) {
  const reveal = useContext(AgentChatNavigation)
  const row = cn('flex min-w-0 items-center gap-1.5', sheet && 'gap-2.5')
  const icon = cn('size-3 shrink-0 text-muted-foreground/70', sheet && 'size-4')
  return (
    <div className={cn('mt-1.5 space-y-1 text-xs text-muted-foreground', sheet && 'mt-0 space-y-2 text-sm')}>
      <MachineFactRow nodeId={nodeId} sshName={sshName} row={row} icon={icon} />
      {git && (
        <div className={row}>
          <GitBranch className={icon} />
          <span className="truncate font-mono text-foreground/85">
            {git.current ?? <FormattedMessage id="editor.session.detached" defaultMessage="detached HEAD" />}
          </span>
          {(git.ahead > 0 || git.behind > 0) && (
            <span className="shrink-0 font-mono tabular-nums">
              {git.ahead > 0 && `↑${git.ahead}`}
              {git.ahead > 0 && git.behind > 0 && ' '}
              {git.behind > 0 && `↓${git.behind}`}
            </span>
          )}
          {git.files.length > 0 && (
            <span className="shrink-0 tabular-nums text-foreground/75">
              · <FormattedMessage id="editor.session.uncommitted" defaultMessage="{count} uncommitted" values={{ count: git.files.length }} />
            </span>
          )}
          {/* Only beside an uncommitted count: the two are read separately, and a commit can land between them. */}
          {git.files.length > 0 && diffStat && (
            <DiffStatBadges additions={diffStat.additions} deletions={diffStat.deletions} />
          )}
        </div>
      )}
      {pulls.map((url) => <PullFactRow key={url} url={url} live={live} sheet={sheet} />)}
      {cwd && (
        <div className={row} title={cwd}>
          <Folder className={icon} />
          <span className="truncate font-mono">{shortPath(cwd)}</span>
        </div>
      )}
      {model && (
        <div className={row}>
          {/* The same logo as the composer's model picker, dimmed to the line icons above it. */}
          <span className="shrink-0 opacity-60"><ModelIcon model={model.id} provider={model.provider} size={sheet ? 16 : 12} /></span>
          <span className="truncate">{effort ? `${model.label} · ${effort}` : model.label}</span>
        </div>
      )}
      {parentChat && (
        <button
          type="button"
          data-testid="session-parent-chat"
          onClick={() => void openParentChat(parentChat, nodeId, reveal)}
          title={`Return to parent: ${fileCitationsToText(parentChat.title) || 'Parent conversation'}`}
          className="group -mx-1.5 flex w-[calc(100%+0.75rem)] min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-1.5 py-1 text-left transition-colors hover:bg-row-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
        >
          <CornerUpLeft className="h-3 w-3 shrink-0 text-muted-foreground/70 group-hover:text-foreground" />
          <span className="min-w-0 flex-1 truncate text-foreground/85 group-hover:text-foreground">
            {fileCitationsToText(parentChat.title) || 'Parent conversation'}
          </span>
          <ChevronRight className="h-3 w-3 shrink-0 text-muted-foreground/50 transition-transform group-hover:translate-x-0.5 group-hover:text-foreground/70" />
        </button>
      )}
    </div>
  )
}

/** A pull request of the chat: its number, its title and how its checks stand. */
function PullFactRow({ url, live, sheet }: { url: string; live: boolean; sheet: boolean }) {
  const { data: pr } = usePull(url, live)
  const name = `#${url.split('/').at(-1)}`
  return (
    <button type="button" data-testid="session-pull" title={pr ? `${pr.repo}#${pr.number} ${pr.title}` : url} onClick={() => openPull(url)}
      className={cn('-mx-1.5 flex w-[calc(100%+0.75rem)] min-w-0 items-center gap-1.5 rounded-md px-1.5 py-0.5 text-left transition-colors hover:bg-row-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50', sheet && 'gap-2.5 py-1')}>
      <PullIcon state={pr?.state ?? 'OPEN'} isDraft={pr?.isDraft ?? false} className={sheet ? 'size-4' : 'size-3'} />
      <span className="shrink-0 tabular-nums">{name}</span>
      <span className="min-w-0 flex-1 truncate text-foreground/85">{pr?.title}</span>
      {pr?.checks && pr.checks !== 'skipped' && <CheckIcon state={pr.checks} className={sheet ? 'size-4' : 'size-3'} />}
    </button>
  )
}

/** The machine the session runs on: this one, an SSH host, or another machine of the account. */
function MachineFactRow({ nodeId, sshName, row, icon }: { nodeId?: string; sshName?: string; row: string; icon: string }) {
  const remote = useRemoteMachine(nodeId)
  // In the browser, "this machine" is the one it is signed in to — name it.
  const webMachine = useContext(MachineActionsContext)
  const Icon = sshName ? Server : Monitor
  const name = sshName
    ?? (nodeId ? remote.label : webMachine?.label)
  return (
    <div className={row} data-testid="session-machine">
      <Icon className={icon} />
      <span className="truncate text-foreground/85">
        {name ?? (nodeId
          ? <FormattedMessage id="editor.chat.remote.otherMachine" defaultMessage="Another machine" />
          : <FormattedMessage id="editor.session.thisMachine" defaultMessage="This machine" />)}
      </span>
      {sshName ? (
        <span className="shrink-0 text-muted-foreground/70">SSH</span>
      ) : nodeId ? (
        remote.unreachable ? (
          <span className="shrink-0 text-status-warn"><FormattedMessage id="editor.chat.remote.offline" defaultMessage="Offline" /></span>
        ) : (
          <span className="shrink-0 text-muted-foreground/70"><FormattedMessage id="editor.chat.remote.badge" defaultMessage="Remote" /></span>
        )
      ) : null}
    </div>
  )
}

/** One fact in the overview line. The colour of its words is the only mark it gets:
 *  each fact already says what it is, so a dot in front of it added nothing. */
const STAT_TONE = {
  info: 'text-status-info',
  warn: 'text-status-warn',
  danger: 'font-medium text-destructive',
} as const

function Stat({ tone, children }: { tone?: keyof typeof STAT_TONE; children: React.ReactNode }) {
  return <span className={cn('tabular-nums', tone ? STAT_TONE[tone] : 'text-muted-foreground')}>{children}</span>
}

/** Loading / error / empty for a section body — never all three at once. */
function StateRow({ res, empty, emptyText }: { res: Resource<unknown>; empty: boolean; emptyText: React.ReactNode }) {
  if (!res.settled)
    return (
      <div className={cn(INDENT, 'flex items-center gap-2 py-1.5 text-xs text-muted-foreground/70')}>
        <Loader2 className="h-3.5 w-3.5 animate-spin" /> <FormattedMessage id="common.loading" defaultMessage="Loading…" />
      </div>
    )
  if (res.error)
    return (
      <div className={cn(INDENT, 'flex items-start gap-2 py-1.5 text-xs text-status-error')}>
        <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
        <span className="break-words">{res.error}</span>
      </div>
    )
  if (empty) return <div className={cn(INDENT, 'py-1.5 text-xs text-muted-foreground/70')}>{emptyText}</div>
  return null
}

// ── time helpers ─────────────────────────────────────────────────────────────
function relTime(ts: number | null | undefined): string {
  if (ts == null) return '—'
  const diff = ts - Date.now()
  const abs = Math.abs(diff)
  const min = Math.round(abs / 60000)
  const hr = Math.round(abs / 3600000)
  const day = Math.round(abs / 86400000)
  let body: string
  if (abs < 60000) body = 'just now'
  else if (min < 60) body = `${min}m`
  else if (hr < 24) body = `${hr}h`
  else body = `${day}d`
  if (body === 'just now') return body
  return diff >= 0 ? `in ${body}` : `${body} ago`
}

// ── MCP ──────────────────────────────────────────────────────────────────────
// Broken servers sort to the top — with a dozen connected ones you shouldn't
// have to hunt for the one that isn't.
const MCP_RANK: Record<McpServerDTO['status'], number> = {
  failed: 0,
  'needs-auth': 1,
  'needs-client-registration': 2,
  pending: 3,
  connected: 4,
  disabled: 5,
  cancelled: 6,
  configured: 4,
}

function McpSection({
  chatId,
  res,
  emptyText,
  canReconnect,
  canToggle,
}: {
  emptyText: React.ReactNode
  chatId: number
  res: Resource<{ servers: McpServerDTO[] }>
  canReconnect: boolean
  canToggle: boolean
}) {
  // The session runs on the machine this tab's chat lives on.
  const chat = useChatRef(chatId) ?? { chatId }
  const [expanded, setExpanded] = useState(true)
  const [busyServer, setBusyServer] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const servers = res.data?.servers ?? []
  const sorted = useMemo(
    () => [...servers].sort((a, b) => MCP_RANK[a.status] - MCP_RANK[b.status] || a.name.localeCompare(b.name)),
    [servers],
  )
  const problems = servers.filter(isMcpProblem).length

  const runAction = async (name: string, action: () => Promise<unknown>) => {
    setBusyServer(name)
    setActionError(null)
    try {
      await action()
      res.reload()
    } catch (error) {
      setActionError(error instanceof Error ? error.message : String(error))
    } finally {
      setBusyServer(null)
    }
  }

  return (
    <Section
      icon={McpIcon}
      title={<FormattedMessage id="editor.session.mcp" defaultMessage="MCP servers" />}
      counts={{ total: servers.length, problems }}
      expanded={expanded}
      onToggle={() => setExpanded((v) => !v)}
    >
      <StateRow res={res} empty={servers.length === 0} emptyText={emptyText} />
      {actionError ? (
        <div className={cn(INDENT, 'flex items-start gap-2 py-2 text-[11px] text-destructive')}>
          <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
          <span className="break-words">{actionError}</span>
        </div>
      ) : null}
      <div className={ROWS}>
        {sorted.map((s) => (
          <McpRow
            key={s.name}
            chatId={chatId}
            server={s}
            busy={busyServer === s.name}
            canReconnect={canReconnect}
            canToggle={canToggle}
            onReconnect={() => void runAction(s.name, () => agent.mcpReconnect(chat, s.name))}
            onToggle={(enabled) => void runAction(s.name, () => agent.mcpToggle(chat, s.name, enabled))}
          />
        ))}
      </div>
    </Section>
  )
}

/** Message id per status. Only shown for statuses that need you to do something —
 *  `connected` never renders, but it stays in the map so the record is exhaustive. */
const MCP_STATUS_LABEL: Record<McpServerDTO['status'], { id: string; defaultMessage: string }> = {
  connected: { id: 'editor.session.mcpStatus.connected', defaultMessage: 'Connected' },
  'needs-auth': { id: 'editor.session.mcpStatus.needsAuth', defaultMessage: 'Needs auth' },
  'needs-client-registration': { id: 'editor.session.mcpStatus.needsRegistration', defaultMessage: 'Needs registration' },
  failed: { id: 'editor.session.mcpStatus.failed', defaultMessage: 'Failed' },
  pending: { id: 'editor.session.mcpStatus.pending', defaultMessage: 'Connecting' },
  disabled: { id: 'editor.session.mcpStatus.disabled', defaultMessage: 'Disabled' },
  cancelled: { id: 'editor.session.mcpStatus.cancelled', defaultMessage: 'Cancelled' },
  configured: { id: 'editor.session.mcpStatus.configured', defaultMessage: 'Configured' },
}

/**
 * A server's tools, fetched the first time you open the row.
 *
 * Not part of `mcp.list`: listing tools is a round trip to each server, and the panel
 * polls its list every few seconds — paying for six servers' tool lists on every tick,
 * to render something nobody has asked to see, is the kind of cost that makes a panel
 * feel heavy. Asked for once, then kept.
 */
function useMcpTools(chatId: number, name: string, enabled: boolean) {
  // The session runs on the machine this tab's chat lives on.
  const chat = useChatRef(chatId) ?? { chatId }
  const [tools, setTools] = useState<McpToolDTO[] | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!enabled || tools != null) return
    setError(null)
    let cancelled = false
    agent
      .mcpTools(chat, name)
      .then((r) => !cancelled && setTools(r.tools))
      .catch((e: unknown) => !cancelled && setError(e instanceof Error ? e.message : String(e)))
    return () => {
      cancelled = true
    }
  }, [chatId, name, enabled, tools])

  return { tools, error }
}

function McpRow({
  chatId,
  server,
  busy,
  canReconnect,
  canToggle,
  onReconnect,
  onToggle,
}: {
  chatId: number
  server: McpServerDTO
  busy: boolean
  canReconnect: boolean
  canToggle: boolean
  onReconnect: () => void
  onToggle: (enabled: boolean) => void
}) {
  const intl = useIntl()
  const [open, setOpen] = useState(false)
  const { tools, error: toolsError } = useMcpTools(chatId, server.name, open)
  const needsAttention =
    server.status === 'failed' ||
    server.status === 'needs-auth' ||
    server.status === 'needs-client-registration'
  return (
    // `group` so the row's controls can stay hidden until you point at it. Six copies
    // of the same refresh icon down the right edge read as decoration, not as buttons,
    // and they made every row look busy while nothing was happening.
    <div className={cn(ROW, 'group -mx-1 rounded px-1 hover:bg-secondary-hover')}>
      <div className="flex h-5 items-center gap-2">
        {/* No status dot: a server that needs you already says so in words on the
            right, and a healthy one needs no mark at all. */}
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          disabled={server.status !== 'connected'}
          className="flex min-w-0 flex-1 items-center gap-2 text-left disabled:cursor-default"
        >
          <span className="min-w-0 truncate">{server.name}</span>
          {server.transport && <span className="shrink-0 text-[11px] text-muted-foreground/50">{server.transport}</span>}
          {server.status === 'connected' && (
            <ChevronRight
              className={cn(
                'h-3 w-3 shrink-0 text-muted-foreground/40 transition-[transform,opacity]',
                open ? 'rotate-90 opacity-100' : 'opacity-0 group-hover:opacity-100',
              )}
            />
          )}
        </button>
        {/* "Connected" six times over is noise; a status only earns words when it
            is one you have to do something about. */}
        {server.status !== 'connected' && (
          <span className={cn('shrink-0 text-[11px]', needsAttention ? 'text-status-error' : 'text-muted-foreground')}>
            <FormattedMessage {...MCP_STATUS_LABEL[server.status]} />
          </span>
        )}
        {busy ? (
          <Loader2 className="h-3 w-3 shrink-0 animate-spin text-muted-foreground" />
        ) : (
          <span className="flex shrink-0 items-center opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
            {canReconnect ? (
              <IconButton
                onClick={onReconnect}
                disabled={server.status === 'disabled' || server.status === 'pending'}
                label={intl.formatMessage({ id: 'editor.session.reconnect', defaultMessage: 'Reconnect {name}' }, { name: server.name })}
              >
                <RefreshCw className="h-3 w-3" />
              </IconButton>
            ) : null}
            {canToggle ? (
              server.status === 'disabled' ? (
                <IconButton onClick={() => onToggle(true)} label={intl.formatMessage({ id: 'editor.session.enable', defaultMessage: 'Enable {name}' }, { name: server.name })}>
                  <Power className="h-3 w-3" />
                </IconButton>
              ) : (
                <IconButton onClick={() => onToggle(false)} label={intl.formatMessage({ id: 'editor.session.disable', defaultMessage: 'Disable {name}' }, { name: server.name })}>
                  <PowerOff className="h-3 w-3" />
                </IconButton>
              )
            ) : null}
          </span>
        )}
      </div>
      {server.error && <div className="pb-1 pl-3.5 text-[11px] text-status-error break-words">{server.error}</div>}
      {open && (
        <div className="pb-1 pl-3.5">
          {toolsError ? (
            <div className="py-0.5 text-[11px] text-status-error">{toolsError}</div>
          ) : tools == null ? (
            <div className="flex items-center gap-1.5 py-0.5 text-[11px] text-muted-foreground/70">
              <Loader2 className="h-3 w-3 animate-spin" />{' '}
              <FormattedMessage id="editor.session.loadingTools" defaultMessage="Loading tools…" />
            </div>
          ) : tools.length === 0 ? (
            <div className="py-0.5 text-[11px] text-muted-foreground/70"><FormattedMessage id="editor.session.noTools" defaultMessage="No tools." /></div>
          ) : (
            tools.map((t) => (
              <div key={t.name} className="flex items-baseline gap-2 py-px" title={t.description}>
                <span className="min-w-0 truncate text-xs text-foreground/70">{t.name}</span>
                {t.description && (
                  <span className="min-w-0 flex-1 truncate text-[11px] text-muted-foreground/45">{t.description}</span>
                )}
              </div>
            ))
          )}
        </div>
      )}
    </div>
  )
}

// ── Skills ───────────────────────────────────────────────────────────────────
/**
 * The skills this session can reach — one line each, and each line opens the skill.
 *
 * The description used to sit under every name, which cost a second line per skill (the
 * list ran past the height of the panel and had to grow its own scrollbar) and still
 * showed only a truncated sentence. It moves to the row's tooltip and to the detail
 * view, where there is room to read the whole file.
 */
function SkillsSection({ res, onSelect }: { res: Resource<{ skills: OperonSkillDTO[] }>; onSelect: (skill: OperonSkillDTO) => void }) {
  const [expanded, setExpanded] = useState(false)
  const skills = res.data?.skills ?? []

  return (
    <Section
      icon={SkillIcon}
      title={<FormattedMessage id="editor.session.skills" defaultMessage="Skills" />}
      counts={{ total: skills.length }}
      expanded={expanded}
      onToggle={() => setExpanded((v) => !v)}
    >
      <StateRow res={res} empty={skills.length === 0} emptyText={<FormattedMessage id="editor.session.skillsEmpty" defaultMessage="No skills available." />} />
      {/* Capped so a long skill list can't push the other sections off-screen. */}
      <div className={cn(ROWS, 'code-scrollbar max-h-64 overflow-y-auto')}>
        {skills.map((s) => (
          <button
            key={s.name}
            type="button"
            onClick={() => onSelect(s)}
            title={s.description || s.source}
            className={cn(ROW, 'group -mx-1 flex w-full items-center gap-2 rounded px-1 text-left hover:bg-secondary-hover')}
          >
            <span className="min-w-0 flex-1 truncate text-foreground/85">{s.name}</span>
            {s.disableModelInvocation && <span className="shrink-0 text-[11px] text-muted-foreground/60"><FormattedMessage id="editor.session.manualOnly" defaultMessage="manual" /></span>}
            <ChevronRight className="h-3 w-3 shrink-0 text-muted-foreground/40 opacity-0 transition-opacity group-hover:opacity-100" />
          </button>
        ))}
      </div>
    </Section>
  )
}

// ── Background tasks ─────────────────────────────────────────────────────────
function TasksSection({ chatId, providerId, res }: { chatId: number; providerId: string | undefined; res: Resource<{ tasks: OperonBackgroundTaskDTO[] }> }) {
  const [expanded, setExpanded] = useState(true)
  const tasks = res.data?.tasks ?? []
  const running = tasks.filter((t) => t.status === 'running').length
  const failed = tasks.filter((t) => t.status === 'failed' || t.status === 'timed_out').length
  // Running work first, then most recently started.
  const sorted = useMemo(
    () => [...tasks].sort((a, b) => Number(b.status === 'running') - Number(a.status === 'running') || b.startedAt - a.startedAt),
    [tasks],
  )

  return (
    <Section
      icon={SquareStack}
      title={<FormattedMessage id="editor.session.tasks" defaultMessage="Background tasks" />}
      counts={{ total: tasks.length, active: running, problems: failed, problemKind: 'failed' }}
      expanded={expanded}
      onToggle={() => setExpanded((v) => !v)}
    >
      <StateRow res={res} empty={tasks.length === 0} emptyText={<FormattedMessage id="editor.session.tasksEmpty" defaultMessage="Nothing running in the background." />} />
      <div className={ROWS}>
        {sorted.map((t) => (
          <TaskRow key={t.taskId} chatId={chatId} providerId={providerId} task={t} onChanged={res.reload} />
        ))}
      </div>
    </Section>
  )
}

/** Marks a monitor's row: the same radar the chat draws on the Monitor call and its events. */
function MonitorMark() {
  return <Radar className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
}

const TASK_KIND_LABEL: Record<OperonBackgroundTaskDTO['kind'], string> = {
  process: 'Bash',
  agent: 'Agent',
  question: 'Question',
  workflow: 'Workflow',
  code: 'RunCode',
  mcp: 'MCP tool',
}

const TASK_STATE: Record<OperonBackgroundTaskDTO['status'], RowState> = {
  running: 'running',
  completed: 'done',
  paused: 'paused',
  lost: 'stopped',
  failed: 'failed',
  timed_out: 'failed',
  killed: 'stopped',
}

function TaskRow({ chatId, providerId, task, onChanged }: { chatId: number; providerId: string | undefined; task: OperonBackgroundTaskDTO; onChanged: () => void }) {
  // The session runs on the machine this tab's chat lives on.
  const chat = useChatRef(chatId) ?? { chatId }
  const intl = useIntl()
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const isRunning = task.status === 'running'
  // Read while the row is open, and re-read while the task runs: a monitor's or a
  // background command's log keeps growing, and an open row should keep up with it.
  const output = useTaskOutput(providerId, chatId, task.taskId, { enabled: open, live: isRunning })
  const monitor = task.monitor
  const kind = monitor ? 'Monitor' : TASK_KIND_LABEL[task.kind]
  const title = task.description || kind

  // A live tail reads from the bottom: keep it pinned there as lines arrive.
  const outputRef = useRef<HTMLPreElement>(null)
  useEffect(() => {
    const el = outputRef.current
    if (el && isRunning) el.scrollTop = el.scrollHeight
  }, [output.data, isRunning])

  const stop = async () => {
    setBusy(true)
    try {
      await agent.tasksStop(chat, task.taskId)
      onChanged()
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className={ROW}>
      <div className="flex items-center gap-2">
        <RowStatus state={TASK_STATE[task.status]} />
        {monitor && <MonitorMark />}
        <button
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          title={title}
          className="min-w-0 flex-1 truncate text-left text-foreground/85 transition-colors hover:text-foreground"
        >
          {title}
        </button>
        {monitor && (
          <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground/50">
            <FormattedMessage
              id="editor.session.monitorEvents"
              defaultMessage="monitor · {count, plural, one {# event} other {# events}}"
              values={{ count: monitor.eventsDelivered }}
            />
          </span>
        )}
        {isRunning && (
          <IconButton onClick={stop} disabled={busy} label={intl.formatMessage({ id: 'editor.session.stopTask', defaultMessage: 'Stop task' })}>
            {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : <StopCircle className="h-3 w-3" />}
          </IconButton>
        )}
      </div>
      {open && (
        <div className="mt-1 space-y-1.5 pb-1">
          {task.command && <div className="truncate font-mono text-[11px] text-muted-foreground" title={task.command}>{task.command}</div>}
          {monitor && monitor.eventsSuppressed > 0 && (
            <div className="text-[11px] text-status-warn">
              <FormattedMessage
                id="editor.session.monitorSuppressed"
                defaultMessage="{count, plural, one {# event} other {# events}} dropped — output rate too high"
                values={{ count: monitor.eventsSuppressed }}
              />
            </div>
          )}
          {output.isPending ? (
            <div className="text-[11px] text-muted-foreground">
              <FormattedMessage id="editor.session.loadingOutput" defaultMessage="Loading output…" />
            </div>
          ) : output.error ? (
            <div className="text-[11px] text-status-error">{output.error.message}</div>
          ) : output.data ? (
            <pre
              ref={outputRef}
              className="max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-muted/40 p-2 font-mono text-[11px] leading-relaxed"
            >
              {output.data}
            </pre>
          ) : (
            <div className="text-[11px] text-muted-foreground">
              <FormattedMessage id="editor.session.noOutput" defaultMessage="No output." />
            </div>
          )}
        </div>
      )}
    </div>
  )
}

// ── Claude Code tasks ────────────────────────────────────────────────────────
// Claude Code's own task list — commands that ran for more than a few seconds,
// background shells, sub-agents — pushed on the chat status stream rather than
// polled. Running work on top; finished work below, folded under a count, the
// way Claude's app lists it.

/** Finished rows shown before "Show more". */
const FINISHED_PREVIEW = 5

const CLAUDE_TASK_STATE: Record<BackgroundTaskSummary['status'], RowState> = {
  running: 'running',
  completed: 'done',
  failed: 'failed',
  stopped: 'stopped',
}

/** Claude Code's task kinds, in the panel's words. */
const CLAUDE_TASK_KIND: Record<string, string> = {
  local_bash: 'shell',
  local_agent: 'agent',
  local_workflow: 'workflow',
  monitor: 'monitor',
  mcp_task: 'MCP',
}

const byNewest = (a: BackgroundTaskSummary, b: BackgroundTaskSummary) =>
  (b.endedAt ?? b.startedAt) - (a.endedAt ?? a.startedAt)

function ClaudeTasksSection({ chatId, providerId, tasks }: { chatId: number; providerId: string; tasks: BackgroundTaskSummary[] }) {
  // The session runs on the machine this tab's chat lives on.
  const chat = useChatRef(chatId) ?? { chatId }
  const intl = useIntl()
  const [expanded, setExpanded] = useState(true)
  const [finishedOpen, setFinishedOpen] = useState(true)
  const [showAll, setShowAll] = useState(false)
  const running = useMemo(() => tasks.filter((t) => t.status === 'running').sort(byNewest), [tasks])
  const finished = useMemo(() => tasks.filter((t) => t.status !== 'running').sort(byNewest), [tasks])
  const failed = finished.filter((t) => t.status === 'failed').length
  const shownFinished = showAll ? finished : finished.slice(0, FINISHED_PREVIEW)

  return (
    <Section
      icon={SquareStack}
      title={<FormattedMessage id="editor.session.tasks" defaultMessage="Background tasks" />}
      counts={{ total: tasks.length, active: running.length, problems: failed, problemKind: 'failed' }}
      expanded={expanded}
      onToggle={() => setExpanded((v) => !v)}
    >
      {running.length > 0 && (
        <div className={ROWS}>
          {running.map((t) => (
            <ClaudeTaskRow key={t.taskId} chatId={chatId} providerId={providerId} task={t} />
          ))}
        </div>
      )}
      {finished.length > 0 && (
        <>
          <div className={cn(INDENT, 'flex h-6 items-center gap-2', running.length > 0 && 'mt-1')}>
            <button
              onClick={() => setFinishedOpen((v) => !v)}
              aria-expanded={finishedOpen}
              className="relative flex min-w-0 flex-1 items-center text-left text-xs text-muted-foreground transition-colors hover:text-foreground"
            >
              {/* In the status-dot column, like the rows' dots, so the label starts
                  where their commands do. */}
              <ChevronRight className={cn('absolute -left-4 h-3 w-3 shrink-0 transition-transform', finishedOpen && 'rotate-90')} />
              <FormattedMessage id="editor.session.tasksFinished" defaultMessage="Finished {count}" values={{ count: finished.length }} />
            </button>
            <IconButton
              onClick={() => void agent.tasksClearFinished(chat)}
              label={intl.formatMessage({ id: 'editor.session.clearFinished', defaultMessage: 'Clear finished tasks' })}
            >
              <Trash2 className="h-3 w-3" />
            </IconButton>
          </div>
          {finishedOpen && (
            <div className={ROWS}>
              {shownFinished.map((t) => (
                <ClaudeTaskRow key={t.taskId} chatId={chatId} providerId={providerId} task={t} />
              ))}
              {finished.length > shownFinished.length && (
                <button
                  onClick={() => setShowAll(true)}
                  className="py-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
                >
                  <FormattedMessage id="editor.session.showMore" defaultMessage="Show more" />
                </button>
              )}
            </div>
          )}
        </>
      )}
    </Section>
  )
}

function ClaudeTaskRow({ chatId, providerId, task }: { chatId: number; providerId: string; task: BackgroundTaskSummary }) {
  // The session runs on the machine this tab's chat lives on.
  const chat = useChatRef(chatId) ?? { chatId }
  const intl = useIntl()
  const [open, setOpen] = useState(false)
  const [stopRequested, setStopRequested] = useState(false)
  const isRunning = task.status === 'running'
  // A monitor is a shell command too; its stdout is the event stream.
  const isMonitor = task.taskType === 'monitor'
  const isShell = task.taskType === 'local_bash' || isMonitor
  const output = useTaskOutput(providerId, chatId, task.taskId, { enabled: open && isShell, live: isRunning })
  // A monitor's command is a long watch loop; the row names it by what it watches for.
  const title = isMonitor ? task.description || task.command || '' : task.command ?? task.description
  const titleIsCommand = !!task.command && title === task.command
  const kind = CLAUDE_TASK_KIND[task.taskType] ?? task.taskType
  const elapsed = isRunning || task.endedAt == null ? undefined : formatDuration(task.endedAt - task.startedAt)
  const stopping = stopRequested && isRunning

  // A live tail reads from the bottom: keep it pinned there as lines arrive.
  const outputRef = useRef<HTMLPreElement>(null)
  useEffect(() => {
    const el = outputRef.current
    if (el && isRunning) el.scrollTop = el.scrollHeight
  }, [output.data, isRunning])

  const stop = async () => {
    setStopRequested(true)
    try {
      await agent.tasksStop(chat, task.taskId)
    } catch {
      setStopRequested(false)
    }
  }

  return (
    <div className={ROW}>
      <div className="flex items-center gap-2">
        <RowStatus state={CLAUDE_TASK_STATE[task.status]} />
        {isMonitor && <MonitorMark />}
        <button
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          title={title}
          className={cn('min-w-0 flex-1 truncate text-left text-foreground/85 transition-colors hover:text-foreground', titleIsCommand && 'font-mono text-[12px]')}
        >
          {title}
        </button>
        <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground/50">
          {/* A finished monitor keeps its kind: the duration alone reads like any command's. */}
          {isMonitor ? (elapsed ? `${kind} · ${elapsed}` : kind) : elapsed ?? kind}
        </span>
        {isRunning && (
          <IconButton onClick={stop} disabled={stopping} label={intl.formatMessage({ id: 'editor.session.stopTask', defaultMessage: 'Stop task' })}>
            {stopping ? <Loader2 className="h-3 w-3 animate-spin" /> : <StopCircle className="h-3 w-3" />}
          </IconButton>
        )}
      </div>
      {open && (
        <div className="mt-1 space-y-1.5 pb-1">
          {/* The row shows the command; the model's own words for it go here. A monitor's
              row shows those words, so its command goes here instead. */}
          {titleIsCommand && task.description && <div className="text-xs text-muted-foreground">{task.description}</div>}
          {!titleIsCommand && task.command && (
            <div className="truncate font-mono text-[11px] text-muted-foreground" title={task.command}>{task.command}</div>
          )}
          {isShell ? (
            output.isPending ? (
              <div className="text-[11px] text-muted-foreground">
                <FormattedMessage id="editor.session.loadingOutput" defaultMessage="Loading output…" />
              </div>
            ) : output.error ? (
              <div className="text-[11px] text-status-error">{output.error.message}</div>
            ) : output.data ? (
              <pre
                ref={outputRef}
                className="max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-muted/40 p-2 font-mono text-[11px] leading-relaxed"
              >
                {output.data}
              </pre>
            ) : (
              <div className="text-[11px] text-muted-foreground">
                {isRunning && isMonitor ? (
                  // Claude Code names a monitor's log only once the watch ends; until then its
                  // events are in the chat, one row each.
                  <FormattedMessage id="editor.session.monitorOutputPending" defaultMessage="Events show in the chat as they arrive." />
                ) : isRunning && !task.backgrounded ? (
                  <FormattedMessage id="editor.session.outputPending" defaultMessage="Output shows when the command finishes." />
                ) : (
                  <FormattedMessage id="editor.session.noOutput" defaultMessage="No output." />
                )}
              </div>
            )
          ) : (
            <div className="text-xs text-muted-foreground">
              {task.summary ?? (
                <FormattedMessage
                  id="editor.session.toolUses"
                  defaultMessage="{count, plural, one {# tool call} other {# tool calls}}"
                  values={{ count: task.toolUses ?? 0 }}
                />
              )}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

// ── Subagents ────────────────────────────────────────────────────────────────
const SUBAGENT_STATE: Record<OperonSubagentDTO['status'], RowState> = {
  running: 'running',
  completed: 'done',
  paused: 'paused',
  lost: 'stopped',
  cancelled: 'stopped',
  error: 'failed',
}

function SubagentsSection({ res }: { res: Resource<{ subagents: OperonSubagentDTO[] }> }) {
  // Only rendered when there ARE subagents now, so collapsed would hide the one thing
  // you opened it for.
  const [expanded, setExpanded] = useState(true)
  const subagents = res.data?.subagents ?? []
  const running = subagents.filter((s) => s.status === 'running').length
  const errored = subagents.filter((s) => s.status === 'error').length

  return (
    <Section
      icon={Bot}
      title={<FormattedMessage id="editor.session.subagents" defaultMessage="Subagents" />}
      counts={{ total: subagents.length, active: running, problems: errored, problemKind: 'failed' }}
      expanded={expanded}
      onToggle={() => setExpanded((v) => !v)}
    >
      <StateRow res={res} empty={subagents.length === 0} emptyText={<FormattedMessage id="editor.session.subagentsEmpty" defaultMessage="No delegated agents." />} />
      <div className={ROWS}>
        {subagents.map((s) => (
          <div key={s.agentId} className={cn(ROW, '-mx-1 rounded px-1')} title={s.description || s.address}>
            <div className="flex h-5 items-center gap-2">
              <RowStatus state={SUBAGENT_STATE[s.status]} />
              <span className="min-w-0 flex-1 truncate text-foreground/85">{s.type}</span>
              <span className="max-w-[40%] shrink-0 truncate text-[11px] text-muted-foreground/50">{s.address}</span>
            </div>
          </div>
        ))}
      </div>
    </Section>
  )
}

// ── Cron ─────────────────────────────────────────────────────────────────────
function CronSection({ chatId, res }: { chatId: number; res: Resource<{ tasks: OperonCronTaskDTO[] }> }) {
  // The session runs on the machine this tab's chat lives on.
  const chat = useChatRef(chatId) ?? { chatId }
  const intl = useIntl()
  const [expanded, setExpanded] = useState(false)
  const tasks = res.data?.tasks ?? []
  const [adding, setAdding] = useState(false)
  const [cron, setCron] = useState('')
  const [prompt, setPrompt] = useState('')
  const [busy, setBusy] = useState(false)

  const create = async () => {
    if (!cron.trim() || !prompt.trim()) return
    setBusy(true)
    try {
      await agent.cronCreate(chat, { cron: cron.trim(), prompt: prompt.trim() })
      setCron('')
      setPrompt('')
      setAdding(false)
      res.reload()
    } finally {
      setBusy(false)
    }
  }

  const remove = async (id: string) => {
    await agent.cronDelete(chat, id)
    res.reload()
  }

  return (
    <Section
      icon={Clock}
      title={<FormattedMessage id="editor.session.cron" defaultMessage="Scheduled runs" />}
      counts={{ total: tasks.length }}
      expanded={expanded}
      onToggle={() => setExpanded((v) => !v)}
    >
      {/* No empty line: the 0 in the header and "New schedule" below already say it. */}
      <StateRow res={res} empty={false} emptyText="" />
      <div className={ROWS}>
        {tasks.map((t) => (
          <div key={t.id} className={ROW}>
            <div className="flex items-center gap-2">
              <code className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">{t.cron}</code>
              <span className="flex-1 text-[11px] text-muted-foreground">next {relTime(t.nextFireAt)}</span>
              <IconButton onClick={() => remove(t.id)} label={intl.formatMessage({ id: 'editor.session.deleteSchedule', defaultMessage: 'Delete schedule' })}>
                <Trash2 className="h-3.5 w-3.5" />
              </IconButton>
            </div>
            <div className="mt-0.5 line-clamp-2 text-xs">{t.prompt}</div>
          </div>
        ))}
      </div>
      {adding ? (
        <div className={cn(INDENT, 'pb-1 pt-1.5')}>
          <div className="space-y-2">
            <Input
              value={cron}
              onChange={(e) => setCron(e.target.value)}
              placeholder={intl.formatMessage({ id: 'editor.session.cronPlaceholder', defaultMessage: 'Cron, e.g. 0 9 * * *' })}
              className="h-7 px-2.5 text-xs md:text-xs"
            />
            <Input
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder={intl.formatMessage({ id: 'editor.session.promptPlaceholder', defaultMessage: 'Prompt to run' })}
              className="h-7 px-2.5 text-xs md:text-xs"
            />
            <div className="flex items-center gap-2">
              <Button size="sm" variant="secondary" className="h-7 gap-1.5 text-xs" onClick={create} disabled={busy || !cron.trim() || !prompt.trim()}>
                {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                <FormattedMessage id="common.create" defaultMessage="Create" />
              </Button>
              <Button size="sm" variant="ghost" className="h-7 gap-1.5 text-xs" onClick={() => setAdding(false)}>
                <FormattedMessage id="common.cancel" defaultMessage="Cancel" />
              </Button>
            </div>
          </div>
        </div>
      ) : (
        // A text action on the row grid, like the sections' footer links: a filled
        // button's own padding pushed its label off the column the rows read down.
        <button
          type="button"
          onClick={() => setAdding(true)}
          className={cn(INDENT, 'flex w-full items-center gap-1 py-1.5 text-left text-xs text-muted-foreground/70 hover:text-foreground')}
        >
          <Plus className="h-3 w-3" />
          <FormattedMessage id="editor.session.newSchedule" defaultMessage="New schedule" />
        </button>
      )}
    </Section>
  )
}

// ── Plugins (read-only) ──────────────────────────────────────────────────────
// Session-independent: plugins are installed/enabled globally in Settings → Operon.
// This is just a readout of what's active for the agent right now.
function PluginsSection({ res }: { res: Resource<OperonPluginDTO[]> }) {
  const [expanded, setExpanded] = useState(false)
  const plugins = res.data ?? []
  const broken = plugins.filter((p) => p.hasErrors).length

  return (
    <Section
      icon={Puzzle}
      title={<FormattedMessage id="editor.session.plugins" defaultMessage="Plugins" />}
      counts={{ total: plugins.length, problems: broken }}
      expanded={expanded}
      onToggle={() => setExpanded((v) => !v)}
    >
      <StateRow res={res} empty={plugins.length === 0} emptyText={<FormattedMessage id="editor.session.pluginsEmpty" defaultMessage="No plugins installed." />} />
      <div className={ROWS}>
        {plugins.map((p) => (
          <button
            key={p.id}
            type="button"
            // A github-installed plugin has a repo worth reading; everything else is
            // managed in one place, so send those rows there rather than nowhere.
            onClick={() =>
              p.github
                ? openExternalUrl(`https://github.com/${p.github.owner}/${p.github.repo}`)
                : openPluginsPage(p.id)
            }
            title={p.originalSource ?? p.source}
            className={cn(ROW, 'group -mx-1 flex w-full items-center gap-2 rounded px-1 text-left hover:bg-secondary-hover')}
          >
            <span className="min-w-0 flex-1 truncate text-foreground/85">{p.displayName}</span>
            {/* The counts sit on the same line as the name now. As a second line they
                doubled every plugin's height to carry two numbers nobody scans. */}
            <span className="shrink-0 text-xs text-muted-foreground/50 tabular-nums">
              <FormattedMessage
                id="editor.session.pluginCounts"
                defaultMessage="{skills, plural, one {# skill} other {# skills}} · {enabled}/{total} MCP"
                values={{ skills: p.skillCount, enabled: p.enabledMcpServerCount, total: p.mcpServerCount }}
              />
            </span>
            {!p.enabled && <span className="shrink-0 text-[11px] text-muted-foreground/60"><FormattedMessage id="editor.session.disabled" defaultMessage="disabled" /></span>}
            {p.hasErrors && <AlertTriangle className="h-3 w-3 shrink-0 text-status-warn" />}
            {p.github ? (
              <ExternalLink className="h-3 w-3 shrink-0 text-muted-foreground/40 opacity-0 transition-opacity group-hover:opacity-100" />
            ) : (
              <ChevronRight className="h-3 w-3 shrink-0 text-muted-foreground/40 opacity-0 transition-opacity group-hover:opacity-100" />
            )}
          </button>
        ))}
      </div>
      <SectionLink onClick={() => openPluginsPage()} label={<FormattedMessage id="editor.session.managePlugins" defaultMessage="Manage plugins" />} />
    </Section>
  )
}

// ── Team ─────────────────────────────────────────────────────────────────────
function memberNeedsAttention(member: PeerMemberDTO) {
  return member.pendingApprovals > 0 || member.status === 'error' || member.status === 'interrupted'
}

const MEMBER_STATE: Record<PeerMemberStatus, RowState | null> = {
  running: 'running',
  // Idle is a teammate waiting for work, not a state to look at — it gets no mark;
  // the status word on the right still says so.
  idle: null,
  parked: 'stopped',
  interrupted: 'waiting',
  error: 'failed',
}

/**
 * Teams this session created: every teammate with its status, plus each team's budget.
 * Teammates are independent sessions, so a row opens that teammate's own chat — read it,
 * or type into it to steer.
 */
function TeamSection({ res }: { res: Resource<PeersRosterDTO> }) {
  const api = useChatApi()
  const intl = useIntl()
  const openAgentTab = useOpenAgentTab()
  const openMemberChat = (member: PeerMemberDTO) => {
    if (member.chatId != null) openAgentTab(member.chatId, `${member.name} · ${member.typeTitle}`, 'custom')
  }
  const [expanded, setExpanded] = useState(true)
  /** Team awaiting a disband confirmation; `null` = no dialog. */
  const [confirming, setConfirming] = useState<PeerTeamDTO | null>(null)
  const roster = res.data
  const members = roster?.teams.flatMap((t) => t.members) ?? []
  const running = members.filter((m) => m.status === 'running').length
  const problems = members.filter(memberNeedsAttention).length

  return (
    <Section
      icon={UsersRound}
      title={<FormattedMessage id="editor.session.team" defaultMessage="Team" />}
      counts={{ total: members.length, active: running, problems }}
      expanded={expanded}
      onToggle={() => setExpanded((v) => !v)}
    >
      <StateRow res={res} empty={false} emptyText="" />
      {roster && !roster.available ? (
        <div className={cn(INDENT, 'py-2 text-[11px] text-muted-foreground')}>
          <FormattedMessage
            id="editor.session.teamsOff"
            defaultMessage="Teams are off. Load the Teams extension in Settings → Extensions; conversations started afterwards get the Team tool."
          />
        </div>
      ) : roster && roster.teams.length === 0 ? (
        <div className={cn(INDENT, 'py-2 text-[11px] text-muted-foreground')}>
          <FormattedMessage
            id="editor.session.noTeam"
            defaultMessage="No team yet. Ask the agent to form a team and spawn teammates{types}."
            values={{ types: roster.types.length > 0 ? ` (types: ${roster.types.map((t) => t.id).join(', ')})` : '' }}
          />
        </div>
      ) : null}

      {roster?.teams.map((team) => (
        <div key={team.label}>
          <div className={cn(INDENT, 'flex items-center gap-2 pb-1 pt-2 text-[11px] text-muted-foreground')}>
            <MessageSquare className="h-3 w-3 shrink-0" />
            <span className="truncate font-medium text-foreground/85">{team.name}</span>
            <span className="min-w-0 flex-1 truncate">
              <FormattedMessage id="editor.session.memberCount" defaultMessage="{count, plural, one {# member} other {# members}}" values={{ count: team.members.length }} />
            </span>
            <Button
              variant="ghost"
              size="sm"
              className="h-6 shrink-0 px-2 text-[11px] text-muted-foreground hover:text-destructive"
              title={intl.formatMessage({ id: 'editor.session.disbandHint', defaultMessage: "Disband: free the members' names and close their sessions" })}
              onClick={() => setConfirming(team)}
            >
              <FormattedMessage id="editor.session.disband" defaultMessage="Disband" />
            </Button>
          </div>
          <div className={ROWS}>
            {team.members.map((m) => (
              <div
                key={m.sessionId}
                className={cn(ROW, 'group -mx-1 rounded px-1 hover:bg-secondary-hover')}
                title={m.description || m.typeTitle}
              >
                <div className="flex h-5 items-center gap-2">
                  <RowStatus state={m.pendingApprovals > 0 ? 'waiting' : MEMBER_STATE[m.status]} />
                  <span className="min-w-0 shrink truncate text-foreground/85">{m.name}</span>
                  <span className="min-w-0 flex-1 truncate text-[11px] text-muted-foreground/50">{m.typeTitle}</span>
                  {m.pendingApprovals > 0 ? (
                    <span className="shrink-0 text-[11px] text-status-warn">
                      <FormattedMessage id="editor.session.needsApproval" defaultMessage="needs approval" />
                    </span>
                  ) : (
                    <span className="shrink-0 text-[11px] text-muted-foreground/50">{m.status}</span>
                  )}
                  {m.chatId != null && (
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-5 shrink-0 px-2 text-[11px] opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100 phone:opacity-100"
                      onClick={() => openMemberChat(m)}
                    >
                      <FormattedMessage id="editor.session.open" defaultMessage="Open" />
                    </Button>
                  )}
                </div>
              </div>
            ))}
            {team.members.length === 0 && <div className={cn(ROW, 'text-[11px] text-muted-foreground')}><FormattedMessage id="editor.session.noTeammates" defaultMessage="No teammates spawned yet." /></div>}
          </div>
          {team.stats && <TeamBudget stats={team.stats} />}
        </div>
      ))}

      <DisbandConfirmDialog
        team={confirming}
        onOpenChange={(open) => !open && setConfirming(null)}
        onCancel={() => setConfirming(null)}
        onConfirm={() => {
          const label = confirming?.label
          setConfirming(null)
          if (label) void api.peersDisband(label).then(() => res.reload())
        }}
      />

      {roster?.stats && <TeamBudget stats={roster.stats} />}
    </Section>
  )
}

function TeamBudget({ stats }: { stats: PeersStatsDTO }) {
  const { maxWakes, maxTotalCost } = stats.budget
  const percent = (value: number, limit: number | undefined) =>
    limit === undefined ? null : limit === 0 ? 100 : Math.min(100, Math.round(value / limit * 100))
  const wakePct = percent(stats.totals.wakes, maxWakes)
  const costPct = percent(stats.totals.cost, maxTotalCost)
  if (!stats.exceeded && wakePct === null && costPct === null && !stats.totals.totalTokens) return null
  return (
    <div className={cn(INDENT, 'space-y-1.5 pb-2.5 pt-2')}>
      {stats.exceeded && (
        <div className="flex items-start gap-2 py-1.5 text-[11px] text-status-warn">
          <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
          <span>
            <FormattedMessage
              id="editor.session.teamPaused"
              defaultMessage="Team paused: {reason}. Raise the budget in Settings → Extensions → Teams to resume."
              values={{ reason: stats.exceeded }}
            />
          </span>
        </div>
      )}
      {wakePct != null && (
        <BudgetBar label={<FormattedMessage id="editor.session.wakes" defaultMessage="Wakes" />} pct={wakePct} value={`${stats.totals.wakes} / ${maxWakes}`} />
      )}
      <SpendBreakdown stats={stats} pct={costPct} />
    </div>
  )
}

function SpendBreakdown({ stats, pct }: { stats: PeersStatsDTO; pct: number | null }) {
  const intl = useIntl()
  const [open, setOpen] = useState(false)
  const agents = stats.agents ?? []
  // With a cost ceiling the bar below fills against it, so say so next to the tokens.
  const total = stats.budget.maxTotalCost !== undefined
    ? `${compactNumber(stats.totals.totalTokens)} · $${stats.totals.cost.toFixed(2)} / $${stats.budget.maxTotalCost}`
    : compactNumber(stats.totals.totalTokens)

  return (
    <div className="text-[11px] text-muted-foreground">
      <button
        type="button"
        disabled={agents.length === 0}
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center justify-between gap-2 text-left disabled:cursor-default"
        title={intl.formatMessage({ id: 'editor.session.tokensHint', defaultMessage: 'Cumulative tokens across every model call — not the size of any one conversation' })}
      >
        <span className="flex items-center gap-1">
          <FormattedMessage id="editor.session.tokens" defaultMessage="Tokens" />
          {agents.length > 0 && (
            <ChevronRight className={cn('h-3 w-3 transition-transform', open && 'rotate-90')} />
          )}
        </span>
        <span className="tabular-nums">{total}</span>
      </button>
      {pct != null && (
        <div className="mt-1 h-1 overflow-hidden rounded-full bg-muted">
          <div className={cn('h-full rounded-full transition-[width]', budgetTone(pct))} style={{ width: `${pct}%` }} />
        </div>
      )}
      {open && (
        <div className="mt-1.5 space-y-1 border-l border-border/40 pl-2">
          <div className="text-[10px] text-muted-foreground/70">
            <FormattedMessage
              id="editor.session.spendHint"
              defaultMessage="Every model call added up, cache reads included — a turn spends its whole context on each step."
            />
          </div>
          {agents.map((a) => (
            <div key={a.agentId} className="flex items-center justify-between gap-2">
              <span className="min-w-0 truncate">
                {a.label}
                {a.kind === 'other' && (
                  <span className="ml-1 text-muted-foreground/60">
                    <FormattedMessage id="editor.session.notInTeam" defaultMessage="(not in this team)" />
                  </span>
                )}
                {a.kind === 'lead' && (
                  <span className="ml-1 text-muted-foreground/60">
                    <FormattedMessage id="editor.session.lead" defaultMessage="(lead)" />
                  </span>
                )}
              </span>
              <span className="shrink-0 tabular-nums">{compactNumber(a.totalTokens)}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

/** Fill colour of a budget bar by how much of the budget is gone. */
/** A section's footer: says where the full thing lives, and goes there. */
function SectionLink({ onClick, label }: { onClick: () => void; label: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(INDENT, 'flex w-full items-center gap-1 py-1.5 text-left text-[11px] text-muted-foreground/55 hover:text-foreground')}
    >
      {label}
      <ChevronRight className="h-3 w-3" />
    </button>
  )
}

function budgetTone(pct: number): string {
  return pct >= 100 ? 'bg-status-error' : pct >= 80 ? 'bg-status-warn' : 'bg-status-ok/70'
}

function BudgetBar({ label, pct, value }: { label: React.ReactNode; pct: number; value: string }) {
  const tone = budgetTone(pct)
  return (
    <div className="text-[11px] text-muted-foreground">
      <div className="flex items-center justify-between">
        <span>{label}</span>
        <span className="tabular-nums">{value}</span>
      </div>
      <div className="mt-1 h-1 overflow-hidden rounded-full bg-muted">
        <div className={cn('h-full rounded-full transition-[width]', tone)} style={{ width: `${pct}%` }} />
      </div>
    </div>
  )
}

function compactNumber(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1)}M`
  if (n >= 1_000) return `${(n / 1_000).toFixed(n >= 10_000 ? 0 : 1)}k`
  return String(n)
}

// ── Extensions ───────────────────────────────────────────────────────────────
/**
 * What THIS session was born with. Loading an extension in Settings only reaches
 * sessions opened afterwards — this is where that shows.
 */
function ExtensionsSection({ res }: { res: Resource<{ extensions: OperonSessionExtensionDTO[] }> }) {
  const [expanded, setExpanded] = useState(false)
  const list = res.data?.extensions ?? []

  return (
    <Section
      icon={Blocks}
      title={<FormattedMessage id="editor.session.extensions" defaultMessage="Extensions" />}
      counts={{ total: list.length }}
      expanded={expanded}
      onToggle={() => setExpanded((v) => !v)}
    >
      <StateRow res={res} empty={list.length === 0} emptyText={<FormattedMessage id="editor.session.extensionsEmpty" defaultMessage="No extensions attached to this session." />} />
      <div className={ROWS}>
        {list.map((e) => (
          <button
            key={e.id}
            type="button"
            onClick={() => openSettingsTab('extensions')}
            title={e.uses.length > 0 ? `uses ${e.uses.join(', ')}` : undefined}
            className={cn(ROW, 'group -mx-1 flex w-full items-center gap-2 rounded px-1 text-left hover:bg-secondary-hover')}
          >
            <span className="min-w-0 flex-1 truncate text-foreground/85">{e.id}</span>
            <span className="shrink-0 text-[11px] text-muted-foreground/50">
              {e.builtin
                ? <FormattedMessage id="editor.session.builtin" defaultMessage="built-in" />
                : <FormattedMessage id="editor.session.fileExt" defaultMessage="file" />}
            </span>
            <ChevronRight className="h-3 w-3 shrink-0 text-muted-foreground/40 opacity-0 transition-opacity group-hover:opacity-100" />
          </button>
        ))}
      </div>
      <SectionLink onClick={() => openSettingsTab('extensions')} label={<FormattedMessage id="editor.session.manageExtensions" defaultMessage="Load or configure in Settings" />} />
    </Section>
  )
}
