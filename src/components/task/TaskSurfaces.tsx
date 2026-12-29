import { useState } from 'react'
import {
  ExternalLink,
  Check,
  Loader2,
} from 'lucide-react'
import { LinearIcon } from '@/components/icons/LinearIcon'
import { GithubIcon } from '@/components/icons/GithubIcon'
import { toast } from 'sonner'
import { useChatApi } from '@/lib/chat-api-context'
import { openExternalUrl } from '@/lib/open-external'
import { openPull } from '@/lib/open-pull'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { type GithubLinkInfo } from '@/components/ai-elements/github-link-chip'
import { githubLinkKey } from '@/lib/github-links'
import { useIntl, FormattedMessage, type IntlShape } from 'react-intl'
import type { TaskDetail, TaskSurface } from '@/types/task'
import type { LinearPublishOptions } from '@/types/integrations'
import { cn } from '@/lib/utils'
import { toastTaskError } from './task-error-toast'
import { FIELD, FIELD_BUTTON } from './TaskProperties'

/**
 * Where else this task is visible (docs/linear-github/design.md §13): the
 * Linear issue, the agent session on it, the pull request. Tasks without a
 * Linear issue can be published from here.
 */
export function SurfacesBlock({ detail }: { detail: TaskDetail }) {
  const api = useChatApi()
  const intl = useIntl()
  const [open, setOpen] = useState(false)
  const [options, setOptions] = useState<LinearPublishOptions | null>(null)
  const [loading, setLoading] = useState(false)
  const [publishing, setPublishing] = useState<string | null>(null)
  const hasIssue = detail.surfaces.some((s) => s.kind === 'linear_issue')

  // The team is chosen at publish time (there is no project ↔ team binding);
  // the one used last for this project is marked as the suggestion.
  const load = async () => {
    setLoading(true)
    try {
      setOptions(await api.integrationLinearPublishOptions(detail.projectId))
    } catch (error) {
      toastTaskError(error, 'Could not load Linear teams')
      setOpen(false)
    } finally {
      setLoading(false)
    }
  }

  const publish = async (teamId: string) => {
    setPublishing(teamId)
    try {
      const res = await api.integrationLinearPublishTask({ taskId: detail.id, teamId })
      const url = res.issue.url
      const subtasks = res.issue.subtasks ?? { published: 0, failed: 0 }
      toast.success(
        <span className="flex items-center gap-2">
          {subtasks.published > 0 ? (
            <FormattedMessage
              id="task.surfaces.publishedWithSubtasks"
              defaultMessage="Published to Linear as {identifier} with {count, plural, one {# sub-issue} other {# sub-issues}}"
              values={{ identifier: res.issue.identifier, count: subtasks.published }}
            />
          ) : (
            <FormattedMessage
              id="task.surfaces.published"
              defaultMessage="Published to Linear as {identifier}"
              values={{ identifier: res.issue.identifier }}
            />
          )}
          {url && (
            <button type="button" className="underline" onClick={() => openExternalUrl(url)}>
              <FormattedMessage id="task.surfaces.open" defaultMessage="Open" />
            </button>
          )}
        </span>,
      )
      if (subtasks.failed > 0) {
        toast.warning(
          intl.formatMessage(
            {
              id: 'task.surfaces.subtasksFailed',
              defaultMessage: '{count, plural, one {# subtask} other {# subtasks}} could not be published; they will be retried later.',
            },
            { count: subtasks.failed },
          ),
        )
      }
      setOpen(false)
    } catch (error) {
      toastTaskError(error, 'Publish to Linear failed')
    } finally {
      setPublishing(null)
    }
  }

  // One row: the issue. The agent session lives on that same Linear page, so
  // it gets no row of its own; pull requests have their own block.
  return (
    <div className="space-y-0.5">
      {detail.surfaces
        .filter((s) => s.kind === 'linear_issue')
        .map((s) => (
          <SurfaceRow key={s.id} surface={s} />
        ))}
      {!hasIssue && (
        <Popover
          open={open}
          onOpenChange={(next) => {
            setOpen(next)
            if (next && !options) void load()
          }}
        >
          <PopoverTrigger asChild>
            <button type="button" className={cn(FIELD_BUTTON, 'text-muted-foreground hover:text-foreground')}>
              <LinearIcon className="w-3.5 h-3.5 shrink-0" />
              <FormattedMessage id="task.surfaces.publish" defaultMessage="Publish to Linear" />
            </button>
          </PopoverTrigger>
          <PopoverContent
            align="start"
            sideOffset={6}
            className="w-60 overflow-hidden p-0"
          >
            <div className="px-2 pt-2 pb-1 text-[11px] text-muted-foreground">
              <FormattedMessage id="task.surfaces.pickTeam" defaultMessage="Publish to which Linear team?" />
            </div>
            <div className="max-h-52 overflow-y-auto p-1">
              {loading && (
                <div className="flex items-center gap-2 px-2 py-1.5 text-xs text-muted-foreground">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  <FormattedMessage id="common.loading" defaultMessage="Loading…" />
                </div>
              )}
              {!loading && options?.teams.length === 0 && (
                <div className="px-2 py-1.5 text-xs text-muted-foreground">
                  <FormattedMessage id="task.surfaces.noTeams" defaultMessage="No teams in this workspace." />
                </div>
              )}
              {options?.teams.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  disabled={publishing !== null}
                  onClick={() => void publish(t.id)}
                  className="w-full flex items-center gap-2 px-2 py-1.5 rounded-lg hover:bg-row-hover text-sm transition-colors disabled:opacity-60"
                >
                  <span className="font-mono text-[11px] text-muted-foreground w-10 shrink-0 text-left">{t.key}</span>
                  <span className="flex-1 text-left truncate">{t.name}</span>
                  {publishing === t.id ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" />
                  ) : (
                    options.defaultTeamId === t.id && <Check className="w-3.5 h-3.5 text-primary" />
                  )}
                </button>
              ))}
            </div>
          </PopoverContent>
        </Popover>
      )}
    </div>
  )
}

/** The word SurfaceRow puts after a PR: nothing while open, `merged` / `closed` after. */
function pullRequestStateLabel(meta: Record<string, unknown>, intl: IntlShape): string | null {
  return meta.merged
    ? intl.formatMessage({ id: 'task.surfaces.state.merged', defaultMessage: 'merged' })
    : meta.state === 'closed'
      ? intl.formatMessage({ id: 'task.surfaces.state.closed', defaultMessage: 'closed' })
      : null
}

/** The task's PRs, for the GitHub chips in its description and comments. */
export function githubLinkInfo(surfaces: TaskSurface[], intl: IntlShape): GithubLinkInfo {
  const states: Record<string, string> = {}
  let repo: string | undefined
  for (const s of surfaces) {
    if (s.kind !== 'github_pr') continue
    const key = /^([\w.-]+)\/([\w.-]+)#(\d+)$/.exec(s.externalId)
    if (!key) continue
    repo ??= `${key[1]}/${key[2]}`
    const state = pullRequestStateLabel(s.meta ?? {}, intl)
    if (state) states[githubLinkKey(key[1], key[2], Number(key[3]))] = state
  }
  return { repo, states }
}

export function SurfaceRow({ surface: s }: { surface: TaskSurface }) {
  const intl = useIntl()
  const meta = s.meta ?? {}
  let label: string
  let state: string | null = null
  if (s.kind === 'linear_issue') {
    label = String(meta.identifier ?? intl.formatMessage({ id: 'task.surfaces.linearIssue', defaultMessage: 'Linear issue' }))
  } else if (s.kind === 'linear_session') {
    return null
  } else {
    const n = meta.number ?? s.externalId.split('#')[1]
    label = `PR #${String(n ?? '')}`
    // Open is the normal case and says nothing; only merged / closed is worth a word.
    state = pullRequestStateLabel(meta, intl)
  }
  // Same shape as the Linear row: label, then the link icon right next to it.
  const Brand = s.kind === 'github_pr' ? GithubIcon : LinearIcon
  const inner = (
    <>
      <Brand className="w-3.5 h-3.5 shrink-0 text-muted-foreground" />
      <span className="truncate">{label}</span>
      {state && <span className="text-muted-foreground shrink-0">· {state}</span>}
      {s.url && <ExternalLink className="w-3 h-3 shrink-0 text-muted-foreground" />}
    </>
  )
  if (s.url) {
    const url = s.url
    return (
      <button type="button" className={FIELD_BUTTON} onClick={() => openPull(url)}>
        {inner}
      </button>
    )
  }
  return <div className={FIELD}>{inner}</div>
}
