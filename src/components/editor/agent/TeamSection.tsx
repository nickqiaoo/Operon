import { useState } from 'react'
import { AlertTriangle, ChevronRight, MessageSquare, UsersRound } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { FormattedMessage, useIntl } from 'react-intl'
import { cn } from '@/lib/utils'

import { useOpenAgentTab } from '@/lib/agent-chat-navigation'
import type { PeerMemberDTO, PeerMemberStatus, PeersRosterDTO, PeersStatsDTO, PeerTeamDTO } from '@/types/peers'
import { INDENT, ROW, ROWS, RowStatus, Section, type RowState } from './session-panel-parts'
import { DisbandConfirmDialog } from './DisbandConfirmDialog'
import { useChatApi } from '@/lib/chat-api-context'
import { type Resource, StateRow } from './section-state'

// ── Team ─────────────────────────────────────────────────────────────────────
export function memberNeedsAttention(member: PeerMemberDTO) {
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
export function TeamSection({ res }: { res: Resource<PeersRosterDTO> }) {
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
              <FormattedMessage
                id="editor.session.memberCount"
                defaultMessage="{count, plural, one {# member} other {# members}}"
                values={{ count: team.members.length }}
              />
            </span>
            <Button
              variant="ghost"
              size="sm"
              className="h-6 shrink-0 px-2 text-[11px] text-muted-foreground hover:text-destructive"
              title={intl.formatMessage({
                id: 'editor.session.disbandHint',
                defaultMessage: "Disband: free the members' names and close their sessions",
              })}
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
                  <span className="min-w-0 flex-1 truncate text-[11px] text-muted-foreground">{m.typeTitle}</span>
                  {m.pendingApprovals > 0 ? (
                    <span className="shrink-0 text-[11px] text-status-warn">
                      <FormattedMessage id="editor.session.needsApproval" defaultMessage="needs approval" />
                    </span>
                  ) : (
                    <span className="shrink-0 text-[11px] text-muted-foreground">{m.status}</span>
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
            {team.members.length === 0 && (
              <div className={cn(ROW, 'text-[11px] text-muted-foreground')}>
                <FormattedMessage id="editor.session.noTeammates" defaultMessage="No teammates spawned yet." />
              </div>
            )}
          </div>
          {team.stats && <TeamBudget stats={team.stats} />}
        </div>
      ))}

      <DisbandConfirmDialog
        team={confirming}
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
    limit === undefined ? null : limit === 0 ? 100 : Math.min(100, Math.round((value / limit) * 100))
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
        <BudgetBar
          label={<FormattedMessage id="editor.session.wakes" defaultMessage="Wakes" />}
          pct={wakePct}
          value={`${stats.totals.wakes} / ${maxWakes}`}
        />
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
  const total =
    stats.budget.maxTotalCost !== undefined
      ? `${compactNumber(stats.totals.totalTokens)} · $${stats.totals.cost.toFixed(2)} / $${stats.budget.maxTotalCost}`
      : compactNumber(stats.totals.totalTokens)

  return (
    <div className="text-[11px] text-muted-foreground">
      <button
        type="button"
        disabled={agents.length === 0}
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center justify-between gap-2 text-left disabled:cursor-default"
        title={intl.formatMessage({
          id: 'editor.session.tokensHint',
          defaultMessage: 'Cumulative tokens across every model call — not the size of any one conversation',
        })}
      >
        <span className="flex items-center gap-1">
          <FormattedMessage id="editor.session.tokens" defaultMessage="Tokens" />
          {agents.length > 0 && <ChevronRight className={cn('h-3 w-3 transition-transform', open && 'rotate-90')} />}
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
          <div className="text-[10px] text-muted-foreground">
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
                  <span className="ml-1 text-muted-foreground">
                    <FormattedMessage id="editor.session.notInTeam" defaultMessage="(not in this team)" />
                  </span>
                )}
                {a.kind === 'lead' && (
                  <span className="ml-1 text-muted-foreground">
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
