import { useCallback, useRef, useState } from 'react'
import { useIntl } from 'react-intl'
import { useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { useChatApi } from '@/lib/chat-api-context'
import { gitKeys } from '@/lib/git-queries'
import { openExternalUrl } from '@/lib/open-external'
import { openPull } from '@/lib/open-pull'

export type PrAction = 'pr' | 'draft' | 'browser'

/**
 * `summary` is the only cancellable phase — once git starts pushing, stopping
 * would leave the remote in a state the UI just claimed it abandoned.
 */
export type PrPhase = 'summary' | 'publishing'

export interface ExistingPr {
  number: number
  url: string
  title: string
  isDraft: boolean
}

export interface StartPrInput {
  thread?: import('@shared/project-delivery').ThreadPrSource
  action: PrAction
  branch: string
  base: string
  title: string
  body: string
  commitLocalChanges: boolean
}

/**
 * Runs the create-PR sequence outside the dialog, so the dialog can close the
 * moment the user picks an action and the toolbar carries the progress (and the
 * Stop affordance) the way Codex does.
 */
export function usePrCreation(rootPath: string) {
  const api = useChatApi()
  const intl = useIntl()
  const queryClient = useQueryClient()
  const [phase, setPhase] = useState<PrPhase | null>(null)
  const abortRef = useRef<AbortController | null>(null)

  const cancel = useCallback(() => {
    abortRef.current?.abort()
  }, [])

  const start = useCallback(
    async (input: StartPrInput) => {
      if (abortRef.current) return
      const controller = new AbortController()
      abortRef.current = controller
      const failed = (fallback: string) => (error: unknown) => {
        // A Stop is the user's own doing — nothing to report back to them.
        if (!controller.signal.aborted) toast.error(error instanceof Error ? error.message : fallback)
      }
      const publish = async (title: string, body: string) => {
        const shared = {
          repoPath: rootPath,
          branchName: input.branch,
          baseBranch: input.base,
          commitLocalChanges: input.commitLocalChanges,
          commitMessage: title || undefined,
        }

        if (input.action === 'browser') {
          const { compareUrl } = await api.integrationGithubPushForPR(shared)
          openExternalUrl(compareUrl)
          return
        }

        const res = await api.integrationGithubCreatePR({
          ...shared,
          ...(input.thread && { thread: input.thread }),
          title,
          body,
          draft: input.action === 'draft',
        })
        toast.success(
          intl.formatMessage({ id: 'pr.created', defaultMessage: 'PR #{number} created' }, { number: res.pr.number }),
          {
            action: {
              label: intl.formatMessage({ id: 'common.open', defaultMessage: 'Open' }),
              onClick: () => openPull(res.pr.url),
            },
          },
        )
      }

      const typed = { title: input.title.trim(), body: input.body.trim() }
      let text: typeof typed | void = typed
      // GitHub's compare form has its own title/body fields, so spending a
      // model call before handing off there would be wasted.
      if (input.action !== 'browser' && (!typed.title || !typed.body)) {
        setPhase('summary')
        text = await api
          .gitGeneratePrSummary(rootPath, input.base, controller.signal)
          .then((summary) => ({ title: typed.title || summary.title, body: typed.body || summary.body }))
          .catch(
            failed(
              intl.formatMessage({ id: 'pr.error.generate', defaultMessage: 'Failed to generate the PR summary' }),
            ),
          )
      }
      if (text) {
        setPhase('publishing')
        await publish(text.title, text.body).catch(
          failed(intl.formatMessage({ id: 'pr.error.create', defaultMessage: 'Failed to create PR' })),
        )
      }
      abortRef.current = null
      setPhase(null)
      await queryClient.invalidateQueries({ queryKey: gitKeys.all(rootPath) })
    },
    [api, intl, queryClient, rootPath],
  )

  return { phase, running: phase != null, start, cancel }
}
