import { useEffect, useRef } from 'react'
import { FormattedMessage, useIntl } from 'react-intl'
import { GitPullRequest, Loader2 } from 'lucide-react'
import { useQueryClient } from '@tanstack/react-query'
import { TitlebarRow } from '@/components/app-shell/TitlebarRow'
import { Button } from '@/components/ui/button'
import { LoadFailed, Loading } from '@/components/ui/load-state'
import { codeReviewKeys, pullTitleFromLists, useCheckGithubLogin, useGithubLogin } from '@/lib/code-review-queries'
import { usePageVisible } from '@/lib/page-visibility'
import { cn } from '@/lib/utils'
import { useCodeReviewStore } from '@/stores/code-review-store'
import { useNavigationStore } from '@/stores/navigation-store'
import { useAssistantActivity, useWiderThan } from './parts'
import { PullDetail } from './PullDetail'
import { PullListPane } from './PullListPane'

/** The user's pull requests on GitHub and, beside them, the one being looked at. */
export function CodeReviewPage() {
  const visible = usePageVisible()
  const wanted = useNavigationStore((s) => s.pullUrl)
  const login = useGithubLogin()
  const root = useRef<HTMLDivElement>(null)
  const both = useWiderThan(root, 720)
  useRenewedReports()

  const select = (next: string | undefined) => {
    // The window belongs to what it was opened on; a pinned one follows along.
    const { assistant, setAssistant } = useCodeReviewStore.getState()
    if (assistant === 'floating' && next !== wanted) setAssistant('closed')
    useNavigationStore.getState().showMain({ kind: 'code-review', ...(next && { url: next }) })
  }
  const signedIn = login.data?.isInstalled && login.data.isAuthenticated
  return (
    <div ref={root} className="flex h-full min-h-0 min-w-0">
      {!signedIn ? (
        <div className="flex min-w-0 flex-1 flex-col">
          <TitlebarRow className="drag-region flex h-10 shrink-0 items-center">
            <h1 className="text-sm font-medium">
              <FormattedMessage id="codeReview.title" defaultMessage="Code Review" />
            </h1>
          </TitlebarRow>
          <div className="flex min-h-0 flex-1 items-center justify-center">
            {login.isPending ? (
              <Loading />
            ) : login.isError ? (
              <LoadFailed retry={login.refetch} />
            ) : (
              <SignIn installed={login.data.isInstalled} />
            )}
          </div>
        </div>
      ) : (
        <>
          {(both || !wanted) && (
            <div
              className={cn(
                'flex min-h-0 flex-col',
                both ? 'w-[300px] shrink-0 border-r border-border/50' : 'min-w-0 flex-1',
              )}
            >
              <PullListPane active={visible} selected={wanted} onSelect={select} />
            </div>
          )}
          {wanted ? (
            <PullDetail
              key={wanted}
              url={wanted}
              title={pullTitleFromLists(wanted)}
              active={visible}
              onBack={both ? undefined : () => select(undefined)}
            />
          ) : (
            both && (
              <div className="flex min-w-0 flex-1 flex-col">
                <div className="drag-region h-10 shrink-0" />
                <div className="flex flex-1 flex-col items-center justify-center gap-3 pb-10 text-sm text-muted-foreground">
                  <GitPullRequest className="size-6" strokeWidth={1.5} />
                  <FormattedMessage id="codeReview.pick" defaultMessage="Choose a pull request to look at" />
                </div>
              </div>
            )
          )}
        </>
      )}
    </div>
  )
}

/** Reads a review's findings again when its conversation comes to rest. */
function useRenewedReports() {
  const client = useQueryClient()
  const activity = useAssistantActivity()
  const last = useRef(activity)
  useEffect(() => {
    const busy = (map: typeof activity, url: string) => map.get(url) === 'running' || map.get(url) === 'waiting'
    for (const url of last.current.keys()) {
      if (busy(last.current, url) && !busy(activity, url))
        void client.invalidateQueries({ queryKey: codeReviewKeys.report(url) })
    }
    last.current = activity
  }, [activity, client])
}

/** `machine`: the computer it is about, where that is not the one in front of the user. */
export function SignIn({ installed, machine }: { installed: boolean; machine?: string }) {
  const intl = useIntl()
  const check = useCheckGithubLogin()
  const command = installed ? 'gh auth login' : 'brew install gh && gh auth login'
  return (
    <div className="flex max-w-sm flex-col items-center gap-4 px-6 pb-10 text-center">
      <GitPullRequest className="size-6 text-muted-foreground" strokeWidth={1.5} />
      <div className="space-y-1.5">
        <h2 className="text-sm font-medium">
          {installed
            ? intl.formatMessage({ id: 'codeReview.signIn.title', defaultMessage: 'Sign in to GitHub' })
            : intl.formatMessage({ id: 'codeReview.install.title', defaultMessage: 'Install the GitHub CLI' })}
        </h2>
        <p className="text-sm text-muted-foreground">
          {machine ? (
            <FormattedMessage
              id="codeReview.signIn.aboutMachine"
              defaultMessage="Pull requests are read and reviewed through the GitHub CLI on {machine}. Run this in a terminal there:"
              values={{ machine }}
            />
          ) : (
            <FormattedMessage
              id="codeReview.signIn.about"
              defaultMessage="Pull requests are read and reviewed through the GitHub CLI on this computer. Run this in a terminal:"
            />
          )}
        </p>
      </div>
      <code className="select-all rounded-lg bg-muted px-3 py-1.5 font-mono text-xs">{command}</code>
      <Button
        variant="secondary"
        size="sm"
        className="h-8 gap-1.5 phone:h-11"
        disabled={check.isPending}
        onClick={() => check.mutate()}
      >
        {check.isPending && <Loader2 className="size-3.5 animate-spin" />}
        <FormattedMessage id="codeReview.signIn.check" defaultMessage="Check again" />
      </Button>
      {check.isError && (
        <p role="alert" className="text-xs text-status-error">
          {check.error.message}
        </p>
      )}
    </div>
  )
}
