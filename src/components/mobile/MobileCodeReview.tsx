import { useState, type ReactNode } from 'react'
import { FormattedMessage, useIntl } from 'react-intl'
import { ExternalLink, Laptop } from 'lucide-react'
import { useQueryClient } from '@tanstack/react-query'
import { SignIn } from '@/components/code-review/CodeReviewPage'
import { PullListFilterMenu, PullResults, PullSearch } from '@/components/code-review/PullListPane'
import { Button } from '@/components/ui/button'
import { LoadFailed, Loading } from '@/components/ui/load-state'
import { useBackHandler } from '@/hooks/useAndroidBackButton'
import { ChatApiProvider } from '@/lib/chat-api-context'
import type { NodeKey } from '@/lib/chat-ref'
import { codeReviewKeys } from '@/lib/code-review-queries'
import { openExternalUrl } from '@/lib/open-external'
import { usePageVisible } from '@/lib/page-visibility'
import { useCodeReviewStore } from '@/stores/code-review-store'
import { MobilePageBar, useFloatingHeaderOffset, type MobileHeaderMenu } from './MobileHeader'
import { MobilePull, pullName } from './MobilePull'
import { PullToRefresh } from './PullToRefresh'
import { useReviewMachine, type ReviewMachine } from './use-review-machine'

/** What the page has open: its list, if that is where it began, and the pull requests entered since. */
export interface OpenPulls {
  list: boolean
  urls: readonly string[]
}

/**
 * GitHub pull requests on the phone: the list, one pull request, one file, each a page
 * over the last. A link leads straight to its pull request, and Back from there
 * to where the link was.
 */
export function MobileCodeReview({
  open,
  keyboardOpen,
  onChange,
  onBack,
  onPreviewUnder,
}: {
  open: OpenPulls
  keyboardOpen: boolean
  onChange: (open: OpenPulls) => void
  onBack: () => void
  /** Shows what lies under this page while a swipe back is under way, where that can be shown. */
  onPreviewUnder?: (show: boolean) => void
}) {
  const visible = usePageVisible()
  const { list, urls } = open
  const url = urls.at(-1)
  const [previewingList, setPreviewingList] = useState(false)
  const back = () => (urls.length + Number(list) > 1 ? onChange({ list, urls: urls.slice(0, -1) }) : onBack())
  // The list stays mounted under the first pull request; one that a second was opened from does not.
  const preview = !url ? onPreviewUnder : list && urls.length === 1 ? setPreviewingList : undefined
  useBackHandler(true, back, { preview: preview && { id: `pulls:${urls.length}`, show: preview } })

  const review = useReviewMachine(visible)
  // Once there is one it stays: a machine that drops out must not turn the page into another's.
  const [held, hold] = useState<NodeKey>()
  if (held === undefined && review.found) hold(review.found.key)
  const machine = review.machines.find((m) => m.key === held) ?? review.found
  const pick = (key: string) => {
    useCodeReviewStore.getState().setMachine(key)
    hold(key)
  }
  const menu = useMachineMenu(review.machines, machine ?? review.fallback, pick)

  const listShown = !url || previewingList
  if (!machine || (machine.state !== 'signed-in' && machine.state !== 'asking')) {
    return (
      <Page
        title={url ? pullName(url).number : undefined}
        subtitle={url && pullName(url).repo}
        menu={menu}
        onBack={back}
      >
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center overflow-y-auto">
          {review.asking && !machine ? (
            <Loading />
          ) : (
            <NoGithub machine={machine ?? review.fallback} retry={review.retry} />
          )}
          {/* A link still leads somewhere. */}
          {url && !(review.asking && !machine) && <ViewOnGithub url={url} />}
        </div>
      </Page>
    )
  }
  return (
    <ChatApiProvider nodeId={machine.nodeId}>
      {list && (
        <div className="h-full" hidden={!listShown}>
          <PullList
            key={machine.key}
            active={visible && listShown}
            machine={review.machines.length > 1 ? machine.label : undefined}
            menu={menu}
            onBack={back}
            onSelect={(next) => onChange({ list, urls: [next] })}
          />
        </div>
      )}
      {url && (
        <div className="h-full" hidden={previewingList}>
          <MobilePull
            key={`${machine.key} ${url}`}
            url={url}
            active={visible && !previewingList}
            keyboardOpen={keyboardOpen}
            onBack={back}
          />
        </div>
      )}
    </ChatApiProvider>
  )
}

function Page({
  title,
  subtitle,
  menu,
  onBack,
  children,
}: {
  title?: string
  subtitle?: string
  menu?: MobileHeaderMenu
  onBack: () => void
  children: ReactNode
}) {
  const intl = useIntl()
  return (
    <div className="flex h-full min-h-0 flex-col">
      <MobilePageBar
        menu={menu}
        navigation={{
          title: title ?? intl.formatMessage({ id: 'codeReview.title', defaultMessage: 'Code Review' }),
          subtitle,
          onBack,
        }}
      />
      {children}
    </div>
  )
}

function PullList({
  active,
  machine,
  menu,
  onBack,
  onSelect,
}: {
  active: boolean
  machine?: string
  menu?: MobileHeaderMenu
  onBack: () => void
  onSelect: (url: string) => void
}) {
  const client = useQueryClient()
  const offset = useFloatingHeaderOffset()
  const [text, setText] = useState('')
  return (
    <div className="flex h-full min-h-0 flex-col">
      {active && <Bar machine={machine} menu={menu} onBack={onBack} />}
      <PullToRefresh
        onRefresh={() => client.invalidateQueries({ queryKey: codeReviewKeys.lists() })}
        indicatorTop={offset}
        className="px-3"
        style={{
          paddingTop: offset ? `calc(${offset} + 0.75rem)` : '0.75rem',
          paddingBottom: 'calc(max(env(safe-area-inset-bottom), var(--keyboard-height)) + 1rem)',
        }}
      >
        <div className="flex items-center gap-1.5 px-1 pb-2">
          <div className="min-w-0 flex-1">
            <PullSearch text={text} onText={setText} onSelect={onSelect} />
          </div>
          <PullListFilterMenu />
        </div>
        <PullResults text={text} onText={setText} active={active} onSelect={onSelect} />
      </PullToRefresh>
    </div>
  )
}

function Bar({ machine, menu, onBack }: { machine?: string; menu?: MobileHeaderMenu; onBack: () => void }) {
  const intl = useIntl()
  return (
    <MobilePageBar
      menu={menu}
      navigation={{
        title: intl.formatMessage({ id: 'codeReview.title', defaultMessage: 'Code Review' }),
        subtitle: machine,
        onBack,
      }}
    />
  )
}

/** Which machine is asked, where there is more than one to ask. */
function useMachineMenu(
  machines: readonly ReviewMachine[],
  current: ReviewMachine | undefined,
  onSelect: (key: string) => void,
): MobileHeaderMenu | undefined {
  const intl = useIntl()
  if (machines.length < 2) return undefined
  const notes: Partial<Record<ReviewMachine['state'], string>> = {
    'signed-out': intl.formatMessage({ id: 'codeReview.machine.signedOut', defaultMessage: 'Not signed in to GitHub' }),
    'not-installed': intl.formatMessage({
      id: 'codeReview.machine.signedOut',
      defaultMessage: 'Not signed in to GitHub',
    }),
    outdated: intl.formatMessage({ id: 'codeReview.machine.outdated', defaultMessage: 'Needs a newer Operon' }),
  }
  return {
    label: intl.formatMessage({ id: 'machine.select', defaultMessage: 'Select machine' }),
    icon: <Laptop />,
    symbol: 'laptopcomputer',
    nodes: machines.map(({ key, label, online, state }) => {
      const note = online
        ? notes[state]
        : intl.formatMessage({ id: 'settings.remote.machines.offline', defaultMessage: 'Offline' })
      return { kind: 'item', id: key, label: note ? `${label} · ${note}` : label, selected: key === current?.key }
    }),
    onSelect: (key) => {
      if (machines.some((m) => m.key === key && m.online)) onSelect(key)
    },
  }
}

function NoGithub({ machine, retry }: { machine: ReviewMachine | undefined; retry: () => void }) {
  if (!machine || machine.state === 'failed' || machine.state === 'asking') return <LoadFailed retry={retry} />
  if (machine.state === 'outdated')
    return (
      <p className="max-w-xs px-6 pb-6 text-center text-sm text-muted-foreground">
        <FormattedMessage
          id="codeReview.outdated"
          defaultMessage="Update Operon on {machine} to review pull requests from your phone."
          values={{ machine: machine.label }}
        />
      </p>
    )
  return (
    <ChatApiProvider nodeId={machine.nodeId}>
      <SignIn installed={machine.state === 'signed-out'} machine={machine.label} />
    </ChatApiProvider>
  )
}

function ViewOnGithub({ url }: { url: string }) {
  return (
    <Button variant="ghost" size="sm" className="h-11 gap-1.5" onClick={() => openExternalUrl(url)}>
      <ExternalLink className="size-3.5" />
      <FormattedMessage id="project.pull.viewOnGitHub" defaultMessage="View on GitHub" />
    </Button>
  )
}
