import { useContext } from 'react'
import { ChevronRight, CornerUpLeft, Folder, GitBranch, Monitor, Server } from 'lucide-react'
import { FormattedMessage, useIntl } from 'react-intl'
import { cn } from '@/lib/utils'
import { ModelIcon } from '@/components/icons/ProviderLabel'
import { useRemoteMachine } from '@/lib/machine-reachability'
import { MachineActionsContext } from '@/components/web/MachineSwitcher'

import { type WorkspaceDiffStat } from '@/lib/git-queries'
import { usePull } from '@/lib/code-review-queries'
import { openPull } from '@/lib/open-pull'
import { CheckIcon, PullIcon } from '@/components/code-review/parts'
import { DiffStatBadges } from '@/components/app-shell/content/review/DiffStats'
import { AgentChatNavigation } from '@/lib/agent-chat-navigation'
import { openParentChat, type ParentChatInfo } from '@/hooks/useChatChildren'
import { fileCitationsToText } from '@/lib/file-citation'
import { shortPath } from './section-state'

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
  /** The pull requests the chat's replies link to, latest first. */
  pulls?: readonly string[]
  /** The parent conversation that dispatched this child agent, if any. */
  parentChat?: ParentChatInfo | null
}

export function SessionFactRows({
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
  const intl = useIntl()
  const reveal = useContext(AgentChatNavigation)
  const parentTitle =
    (parentChat && fileCitationsToText(parentChat.title)) ||
    intl.formatMessage({ id: 'chat.parent.untitled', defaultMessage: 'Parent conversation' })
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
              ·{' '}
              <FormattedMessage
                id="editor.session.uncommitted"
                defaultMessage="{count} uncommitted"
                values={{ count: git.files.length }}
              />
            </span>
          )}
          {/* Only beside an uncommitted count: the two are read separately, and a commit can land between them. */}
          {git.files.length > 0 && diffStat && (
            <DiffStatBadges additions={diffStat.additions} deletions={diffStat.deletions} />
          )}
        </div>
      )}
      {pulls.map((url) => (
        <PullFactRow key={url} url={url} live={live} sheet={sheet} />
      ))}
      {cwd && (
        <div className={row} title={cwd}>
          <Folder className={icon} />
          <span className="truncate font-mono">{shortPath(cwd)}</span>
        </div>
      )}
      {model && (
        <div className={row}>
          {/* The same logo as the composer's model picker, dimmed to the line icons above it. */}
          <span className="shrink-0 opacity-60">
            <ModelIcon model={model.id} provider={model.provider} size={sheet ? 16 : 12} />
          </span>
          <span className="truncate">{effort ? `${model.label} · ${effort}` : model.label}</span>
        </div>
      )}
      {parentChat && (
        <button
          type="button"
          data-testid="session-parent-chat"
          onClick={() => void openParentChat(parentChat, nodeId, reveal)}
          title={intl.formatMessage(
            { id: 'chat.parent.return', defaultMessage: 'Return to parent: {title}' },
            { title: parentTitle },
          )}
          className="group -mx-1.5 flex w-[calc(100%+0.75rem)] min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-1.5 py-1 text-left transition-colors hover:bg-row-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
        >
          <CornerUpLeft className="h-3 w-3 shrink-0 text-muted-foreground/70 group-hover:text-foreground" />
          <span className="min-w-0 flex-1 truncate text-foreground/85 group-hover:text-foreground">{parentTitle}</span>
          <ChevronRight className="h-3 w-3 shrink-0 text-muted-foreground/70 transition-transform group-hover:translate-x-0.5 group-hover:text-foreground/70" />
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
    <button
      type="button"
      data-testid="session-pull"
      title={pr ? `${pr.repo}#${pr.number} ${pr.title}` : url}
      onClick={() => openPull(url)}
      className={cn(
        '-mx-1.5 flex w-[calc(100%+0.75rem)] min-w-0 items-center gap-1.5 rounded-md px-1.5 py-0.5 text-left transition-colors hover:bg-row-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50',
        sheet && 'gap-2.5 py-1',
      )}
    >
      <PullIcon state={pr?.state ?? 'OPEN'} isDraft={pr?.isDraft ?? false} className={sheet ? 'size-4' : 'size-3'} />
      <span className="shrink-0 tabular-nums">{name}</span>
      <span className="min-w-0 flex-1 truncate text-foreground/85">{pr?.title}</span>
      {pr?.checks && pr.checks !== 'skipped' && <CheckIcon state={pr.checks} className={sheet ? 'size-4' : 'size-3'} />}
    </button>
  )
}

/** The machine the session runs on: this one, an SSH host, or another machine of the account. */
function MachineFactRow({
  nodeId,
  sshName,
  row,
  icon,
}: {
  nodeId?: string
  sshName?: string
  row: string
  icon: string
}) {
  const remote = useRemoteMachine(nodeId)
  // In the browser, "this machine" is the one it is signed in to — name it.
  const webMachine = useContext(MachineActionsContext)
  const Icon = sshName ? Server : Monitor
  const name = sshName ?? (nodeId ? remote.label : webMachine?.label)
  return (
    <div className={row} data-testid="session-machine">
      <Icon className={icon} />
      <span className="truncate text-foreground/85">
        {name ??
          (nodeId ? (
            <FormattedMessage id="editor.chat.remote.otherMachine" defaultMessage="Another machine" />
          ) : (
            <FormattedMessage id="editor.session.thisMachine" defaultMessage="This machine" />
          ))}
      </span>
      {sshName ? (
        <span className="shrink-0 text-muted-foreground">SSH</span>
      ) : nodeId ? (
        remote.unreachable ? (
          <span className="shrink-0 text-status-warn">
            <FormattedMessage id="editor.chat.remote.offline" defaultMessage="Offline" />
          </span>
        ) : (
          <span className="shrink-0 text-muted-foreground">
            <FormattedMessage id="editor.chat.remote.badge" defaultMessage="Remote" />
          </span>
        )
      ) : null}
    </div>
  )
}
