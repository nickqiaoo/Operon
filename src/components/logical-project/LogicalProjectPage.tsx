import { PullRequests, type DeliveryTarget } from './PullRequests'
import { LoadFailed, Loading } from '@/components/ui/load-state'
import { useState } from 'react'
import { useIntl } from 'react-intl'
import { Plus, SlidersHorizontal, CircleAlert, LoaderCircle } from 'lucide-react'
import { toast } from 'sonner'
import { useProjectMachines } from '@/lib/coordinator-machines'
import type { LogicalProject } from '@shared/coordinators'
import { TitlebarCrumb, TitlebarCurrent } from '@/components/app-shell/TitlebarCrumbs'
import { TitlebarRow } from '@/components/app-shell/TitlebarRow'
import { usePhonePanels, usePhoneTitle } from '@/components/coordinator/PhonePanels'
import { CoordinatorPanel, selectCoordinatorTab as selectDesktopTab } from '@/components/coordinator/CoordinatorPanels'
import { TopBarControlsReserve } from '@/components/app-shell/TopBarControlsReserve'
import { CoordinatorChatStack } from '@/components/coordinator/CoordinatorChatStack'
import { openSnapshotReview, openTurnReview } from '@/lib/open-turn-review'
import { findWorkspaceOn, useProjectStore } from '@/stores/project-store'
import { apiOn } from '@/lib/chat-api-context'
import type { OpenChat } from '@/lib/active-conversations'
import {
  coordinatorErrorMessage,
  groupWork,
  storeLogicalProject,
  useCoordinatorWork,
  useLogicalProject,
} from '@/lib/coordinator-queries'
import { useNavigationStore } from '@/stores/navigation-store'
import { Button } from '@/components/ui/button'
import { ProjectMark, ChatWelcome } from '@/components/coordinator/Identity'
import { AddExistingChatDialog } from './AddExistingChatDialog'
import { NewThreadDialog } from './NewThreadDialog'
import { ProjectThreads, useThreadSelection } from './project-thread-context'
import { ProjectOverview } from './ProjectOverview'
import { ProjectContext } from './ProjectContext'

/**
 * A Project: its main chat in the middle, Overview and Context on the right.
 * Stays mounted once opened (like the other pages); the chats of Projects
 * opened before stay mounted beneath, so switching back keeps draft and scroll.
 */
export function LogicalProjectPage({ active, onOpenChat }: { active: boolean; onOpenChat: OpenChat }) {
  const intl = useIntl()
  const main = useNavigationStore((s) => s.main)
  const [location, setLocation] = useState(main.kind === 'project' ? main : null)
  if (main.kind === 'project' && main !== location) setLocation(main)
  const projectId = location?.logicalProjectId ?? null
  const remoteHost = location?.nodeId
  const { data: project, isPending, isError, refetch } = useLogicalProject(projectId, remoteHost)
  if (!projectId) return null
  if (!project) {
    return (
      <div className="flex h-full min-h-0 flex-col">
        <TitlebarRow className="drag-region h-10 shrink-0" />
        <div className="m-auto flex items-center gap-2 text-sm text-muted-foreground">
          {isError ? (
            <LoadFailed retry={refetch} />
          ) : isPending ? (
            <Loading />
          ) : (
            intl.formatMessage({ id: 'project.unavailable', defaultMessage: 'This project is no longer available.' })
          )}
        </div>
      </div>
    )
  }
  return (
    <ProjectView
      key={project.logicalProjectId}
      remoteHost={remoteHost}
      project={project}
      active={active}
      onOpenChat={onOpenChat}
    />
  )
}

function ProjectView({
  project,
  active,
  onOpenChat,
  remoteHost,
}: {
  remoteHost?: string
  project: LogicalProject
  active: boolean
  onOpenChat: OpenChat
}) {
  const intl = useIntl()
  const chatId = project.coordinatorRef.chatId
  const { data: work, error: workError } = useCoordinatorWork(chatId, {
    enabled: active,
    nodeId: remoteHost,
    host: project.coordinatorRef.nodeId,
  })
  const items = work?.items ?? []
  const machines = useProjectMachines(project.coordinatorRef.nodeId, remoteHost)
  const phone = usePhonePanels()
  const selectCoordinatorTab = phone?.select ?? selectDesktopTab
  const selection = useThreadSelection(project.coordinatorRef.nodeId, chatId)
  const showOverview = (thread?: number, nodeId = project.coordinatorRef.nodeId) => {
    const main = useNavigationStore.getState().main
    if (main.kind !== 'project' || main.logicalProjectId !== project.logicalProjectId || main.nodeId !== remoteHost)
      return
    setPullTarget(undefined)
    selection.setState({ chat: thread == null ? undefined : { nodeId, chatId: thread } })
    selectCoordinatorTab('overview')
  }
  const [dialog, setDialog] = useState<'thread' | 'chat' | null>(null)
  const pageKey = `${remoteHost ?? ''}:${chatId}:${active}`
  const [shownPage, setShownPage] = useState(pageKey)
  if (shownPage !== pageKey) {
    setShownPage(pageKey)
    setDialog(null)
  }
  const [target, setTarget] = useState<DeliveryTarget>()
  const [pullTarget, setPullTarget] = useState<DeliveryTarget>()
  const openDelivery = (linkId: string, url?: string) => {
    if (!url && !phone) {
      const item = items.find((row) => row.linkId === linkId)
      const machine = machines.find((m) => m.nodeId === item?.chat.nodeId)
      if (!item?.changes || !machine?.online) {
        toast.error(
          intl.formatMessage({
            id: 'project.threadChangesUnavailable',
            defaultMessage: 'Thread changes are unavailable',
          }),
        )
        return
      }
      const title = intl.formatMessage({ id: 'tab.review.label', defaultMessage: 'Review' })
      const id = item.chat.chatId
      const uid = item.changes.messageUid
      const workspace = !machine.remoteId && findWorkspaceOn(useProjectStore.getState(), undefined, item.workspaceId)
      if (workspace && !workspace.missing) openTurnReview(workspace.worktreePath, id, uid, title, false, linkId)
      else openSnapshotReview({ nodeId: machine.remoteId, chatId: id, linkId, messageUid: uid }, title)
      return
    }
    const item = items.find((row) => row.linkId === linkId)
    if (
      url &&
      item &&
      !project.archived &&
      !workError &&
      machines.some((m) => m.online && m.nodeId === item.chat.nodeId) &&
      !work?.unavailableNodes?.includes(item.chat.nodeId) &&
      (item.allowed.includes('send') || item.allowed.includes('stop'))
    ) {
      setTarget(undefined)
      setPullTarget({ linkId, url })
      selection.setState({ chat: item.chat })
      selectCoordinatorTab('overview')
      return
    }
    setTarget({ linkId, url })
    selectCoordinatorTab('pulls')
  }
  const groups = groupWork(items)
  const needs = groups.needs.length
  const running = groups.working.filter((item) => item.state === 'working').length
  const failed = groups.failed.length
  usePhoneTitle(
    project.name,
    [
      machines[0]?.label,
      needs ? needs + ' pending' : '',
      running ? running + ' running' : '',
      failed ? failed + ' failed' : '',
    ]
      .filter(Boolean)
      .join(' · '),
  )
  const unarchive = async () => {
    try {
      storeLogicalProject(
        await apiOn(remoteHost).logicalProjectUpdate(project.logicalProjectId, {
          version: project.version,
          archived: false,
        }),
        remoteHost,
      )
    } catch (error) {
      toast.error(coordinatorErrorMessage(intl, error))
    }
  }

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="logical-project-page">
      {!phone && (
        <div className="drag-region flex h-10 shrink-0 items-center">
          <TitlebarRow className="flex min-w-0 flex-1 items-center gap-1.5 pr-3 text-xs text-muted-foreground">
            <TitlebarCrumb onClick={() => useNavigationStore.getState().showMain({ kind: 'projects' })}>
              {intl.formatMessage({ id: 'sidebar.projects', defaultMessage: 'Projects' })}
            </TitlebarCrumb>
            <button
              type="button"
              className="no-drag flex min-w-0 items-center gap-1.5 rounded-md px-1 py-1 hover:bg-row-hover"
              onClick={() => selectCoordinatorTab('context')}
              title={intl.formatMessage({ id: 'project.tab.context', defaultMessage: 'Context' })}
            >
              {remoteHost && <span className="max-w-40 truncate">{machines[0]?.label} ·</span>}
              <ProjectMark id={project.logicalProjectId} className="size-4" />
              <TitlebarCurrent data-testid="project-title">{project.name}</TitlebarCurrent>
            </button>
          </TitlebarRow>
          <div className="no-drag mr-2 flex shrink-0 items-center gap-1">
            {(needs > 0 || failed > 0 || running > 0) && (
              <button
                type="button"
                data-testid="project-pending"
                onClick={() => showOverview()}
                className="flex h-6 items-center gap-1.5 rounded-full bg-muted/50 px-2 text-xs font-medium transition-colors hover:bg-accent-hover"
              >
                {needs || failed ? (
                  <CircleAlert className={needs ? 'size-3.5 text-status-warn' : 'size-3.5 text-status-error'} />
                ) : (
                  <LoaderCircle className="size-3.5 motion-safe:animate-spin text-status-info" />
                )}
                {needs
                  ? intl.formatMessage({ id: 'project.pending', defaultMessage: '{count} pending' }, { count: needs })
                  : failed
                    ? intl.formatMessage(
                        { id: 'project.failedCount', defaultMessage: '{count} failed' },
                        { count: failed },
                      )
                    : intl.formatMessage(
                        { id: 'project.runningCount', defaultMessage: '{count} running' },
                        { count: running },
                      )}
              </button>
            )}
            <TopBarControlsReserve closed={76} open={0} />
          </div>
        </div>
      )}
      {project.archived && (
        <div
          className="flex shrink-0 items-center gap-3 border-y border-border/40 bg-muted/40 px-4 py-2 text-xs text-muted-foreground"
          style={{ marginTop: phone?.contentOffset }}
        >
          {intl.formatMessage({ id: 'project.archived', defaultMessage: 'This project is archived.' })}
          <button
            type="button"
            className="font-medium text-foreground/85 hover:text-foreground"
            onClick={() => void unarchive()}
          >
            {intl.formatMessage({ id: 'project.unarchive', defaultMessage: 'Unarchive' })}
          </button>
        </div>
      )}
      <ProjectThreads.Provider
        value={{ nodeId: project.coordinatorRef.nodeId, items, open: showOverview, openDelivery, machines }}
      >
        <div className="relative min-h-0 flex-1">
          <CoordinatorChatStack
            ownerKind="project"
            current={{ chatId, nodeId: remoteHost, title: project.name }}
            active={active}
          >
            <ChatWelcome
              icon={<ProjectMark id={project.logicalProjectId} className="size-14" />}
              name={project.name}
              description={
                project.description ||
                intl.formatMessage({
                  id: 'project.welcome',
                  defaultMessage:
                    'Describe your goal here. Start a separate thread for work you want to follow independently.',
                })
              }
            >
              {!project.archived && (
                <>
                  <Button
                    variant="outline"
                    size="sm"
                    className="rounded-full border-border/60 shadow-none"
                    onClick={() => setDialog('thread')}
                  >
                    <Plus className="size-3.5" />
                    {intl.formatMessage({ id: 'thread.new.title', defaultMessage: 'New thread' })}
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    className="rounded-full border-border/60 shadow-none"
                    onClick={() => selectCoordinatorTab('context')}
                  >
                    <SlidersHorizontal className="size-3.5" />
                    {intl.formatMessage({ id: 'project.manageContext', defaultMessage: 'Manage context' })}
                  </Button>
                </>
              )}
            </ChatWelcome>
          </CoordinatorChatStack>
        </div>
        {active && (
          <>
            <NewThreadDialog
              remoteHost={remoteHost}
              project={project}
              open={dialog === 'thread'}
              onClose={() => setDialog(null)}
              onStarted={showOverview}
            />
            <AddExistingChatDialog
              remoteHost={remoteHost}
              project={project}
              open={dialog === 'chat'}
              onClose={() => setDialog(null)}
            />
            <CoordinatorPanel section="overview">
              <ProjectOverview
                pullTarget={pullTarget}
                onBackToPulls={() => {
                  setPullTarget(undefined)
                  selectCoordinatorTab('pulls')
                }}
                key={`${remoteHost ?? 'local'}/${project.logicalProjectId}`}
                remoteHost={remoteHost}
                project={project}
                work={work}
                error={workError}
                machines={machines}
                selection={selection}
                onOpenChat={onOpenChat}
                onCreate={setDialog}
              />
            </CoordinatorPanel>
            <CoordinatorPanel section="pulls">
              <PullRequests
                project={project}
                items={items}
                machines={machines}
                remoteHost={remoteHost}
                target={target}
                onSelect={(next) => (next ? openDelivery(next.linkId, next.url) : setTarget(undefined))}
                onOpen={showOverview}
              />
            </CoordinatorPanel>
            <CoordinatorPanel section="context">
              <ProjectContext
                key={`${remoteHost ?? 'local'}/${project.logicalProjectId}`}
                remoteHost={remoteHost}
                project={project}
              />
            </CoordinatorPanel>
          </>
        )}
      </ProjectThreads.Provider>
    </div>
  )
}
