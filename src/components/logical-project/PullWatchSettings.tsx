import { useMutation } from '@tanstack/react-query'
import { ChevronDown, GitPullRequest } from 'lucide-react'
import { useState } from 'react'
import { defineMessages, useIntl, type MessageDescriptor } from 'react-intl'
import { toast } from 'sonner'
import type { LogicalProject } from '@shared/coordinators'
import { defaultPullPolicy, type PullPolicy } from '@shared/project-delivery'
import { apiOn } from '@/lib/chat-api-context'
import { storeLogicalProject } from '@/lib/coordinator-queries'
import { Switch } from '@/components/ui/switch'

const m = defineMessages({
  watch: { id: 'project.pull.watch', defaultMessage: 'Watch pull requests' },
  watchHint: {
    id: 'project.pull.watchHint',
    defaultMessage: 'Check CI and comments while Operon runs on the thread’s machine.',
  },
  fixCI: { id: 'project.pull.fixCI', defaultMessage: 'Auto-fix failed checks' },
  fixCIHint: {
    id: 'project.pull.fixCIHint',
    defaultMessage: 'Allow the original thread to fix and push changes. Up to three attempts.',
  },
  addressReviews: { id: 'project.pull.addressReviews', defaultMessage: 'Address review comments' },
  addressReviewsHint: {
    id: 'project.pull.addressReviewsHint',
    defaultMessage: 'Allow code changes and pushes for new feedback.',
  },
  reply: { id: 'project.pull.reply', defaultMessage: 'Reply on GitHub' },
  replyHint: {
    id: 'project.pull.replyHint',
    defaultMessage: 'Allow the agent to post a reply visible to everyone with PR access.',
  },
})

export function PullWatchSettings({
  value,
  disabled,
  onChange,
}: {
  value: PullPolicy
  disabled: boolean
  onChange: (policy: PullPolicy) => void
}) {
  const intl = useIntl()
  const option = (key: keyof PullPolicy, labelMessage: MessageDescriptor, hintMessage: MessageDescriptor) => {
    const label = intl.formatMessage(labelMessage)
    const hint = intl.formatMessage(hintMessage)
    return (
      <label className="flex items-center justify-between gap-3 py-2">
        <span className="min-w-0">
          <span className="block text-[13px] font-medium">{label}</span>
          {hint && <span className="mt-0.5 block text-xs leading-4 text-muted-foreground">{hint}</span>}
        </span>
        <Switch
          aria-label={label}
          disabled={disabled}
          checked={value[key]}
          onCheckedChange={(checked) =>
            onChange({ ...value, [key]: checked, ...(key === 'addressReviews' && !checked && { reply: false }) })
          }
        />
      </label>
    )
  }
  return (
    <div className="divide-y divide-border/40">
      {option('watch', m.watch, m.watchHint)}
      {value.watch && (
        <>
          {option('fixCI', m.fixCI, m.fixCIHint)}
          {option('addressReviews', m.addressReviews, m.addressReviewsHint)}
          {value.addressReviews && option('reply', m.reply, m.replyHint)}
        </>
      )}
    </div>
  )
}

export function ProjectPullDefaults({ project, remoteHost }: { project: LogicalProject; remoteHost?: string }) {
  const intl = useIntl()
  const [open, setOpen] = useState(false)
  const value = project.pullPolicy ?? defaultPullPolicy
  const save = useMutation({
    mutationFn: (pullPolicy: PullPolicy) =>
      apiOn(remoteHost).logicalProjectUpdate(project.logicalProjectId, { version: project.version, pullPolicy }),
    onSuccess: (result) => storeLogicalProject(result, remoteHost),
    onError: () =>
      toast.error(
        intl.formatMessage({
          id: 'project.pull.defaultsFailed',
          defaultMessage: 'Could not save pull request defaults. Refresh the project and try again.',
        }),
      ),
  })
  return (
    <section>
      <button
        type="button"
        className="flex w-full items-center gap-2 text-sm font-medium"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
      >
        <GitPullRequest className="size-4 text-muted-foreground" />
        {intl.formatMessage({ id: 'project.pull.defaults', defaultMessage: 'Pull request defaults' })}
        <span className="ml-auto text-xs font-normal text-muted-foreground">
          {!value.watch
            ? intl.formatMessage({ id: 'project.pull.off', defaultMessage: 'Off' })
            : value.fixCI || value.addressReviews
              ? intl.formatMessage({ id: 'project.pull.automated', defaultMessage: 'Automated' })
              : intl.formatMessage({ id: 'project.pull.watching', defaultMessage: 'Watching' })}
        </span>
        <ChevronDown className={open ? 'size-4 rotate-180' : 'size-4'} />
      </button>
      {open && (
        <div className="mt-2">
          <p className="text-xs text-muted-foreground">
            {intl.formatMessage({
              id: 'project.pull.defaultsHint',
              defaultMessage: 'Applies to all project PRs without individual settings.',
            })}
          </p>
          <PullWatchSettings value={value} disabled={save.isPending || project.archived} onChange={save.mutate} />
        </div>
      )}
    </section>
  )
}
