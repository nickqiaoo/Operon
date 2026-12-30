import { startTransition, useEffect, useLayoutEffect, useMemo, useState, type ReactNode } from 'react'
import { usePhonePanels } from '@/components/coordinator/PhonePanels'
import { useBackHandler } from '@/hooks/useAndroidBackButton'
import { useIntl } from 'react-intl'
import { ArrowLeft, ArrowUpRight, ListPlus, Loader2 } from 'lucide-react'
import { MobileHeader, MobilePageHeader } from '@/components/mobile/MobileHeader'
import { ResponsiveDialog } from '@/components/mobile/ResponsiveDialog'
import { ThreadTaskForm } from './ProjectTasks'
import type { LogicalProject, WorkItem } from '@shared/coordinators'
import type { EditorTab } from '@/types/editor'
import { rightPanelResizing } from '@/components/app-shell/use-panel-animation'
import { ChatPanel } from '@/components/editor/ChatPanel'
import { workTitle } from '@/components/coordinator/WorkList'
import { Button } from '@/components/ui/button'
import { chatKey, chatTabId, chatRefOf } from '@/lib/chat-ref'
import { workStateLabel } from '@/lib/coordinator-queries'
import { useAppShellStore } from '@/stores/app-shell-store'
import { useCoordinatorUiStore } from '@/stores/coordinator-ui-store'
import { useEditorStore } from '@/stores/editor-store'
import { findWorkspaceOn, useProjectStore } from '@/stores/project-store'
import { useTabsStore } from '@/stores/tabs-store'

export function ProjectThread({
  item,
  activity = false,
  dispatched,
  backToList = true,
  onBack,
  onExpand,
  nodeId,
  machine,
  task,
  composerHeader,
  useHostFolder = true,
}: {
  activity?: boolean
  backToList?: boolean
  useHostFolder?: boolean
  nodeId?: string
  machine?: string
  task?: { project: LogicalProject; remoteHost?: string }
  composerHeader?: ReactNode
  item: WorkItem
  dispatched: boolean
  onBack: () => void
  onExpand: () => void
}) {
  const intl = useIntl()
  const phone = usePhonePanels()
  const [creating, setCreating] = useState(false)
  const create = intl.formatMessage({ id: 'task.new.create', defaultMessage: 'Create task' })
  const title = workTitle(intl, item)
  const stateLabel = workStateLabel(intl, item.state, activity)
  const back = activity
    ? intl.formatMessage({ id: 'bots.activityBack', defaultMessage: 'Back to activity' })
    : intl.formatMessage({ id: 'project.thread.back', defaultMessage: 'Back to threads' })
  const expand =
    dispatched && item.workspaceId == null
      ? intl.formatMessage({ id: 'thread.expand', defaultMessage: 'Expand conversation' })
      : intl.formatMessage({ id: 'project.thread.expand', defaultMessage: 'Open in workbench' })
  const open = useAppShellStore((s) => s.rightPanelOpen)
  const inOverview = useTabsStore((s) => {
    const tab = s.right.tabs.find((t) => t.tabId === s.right.activeTabId)
    return tab?.payload.type === 'coordinator' && tab.payload.section === (activity ? 'activity' : 'overview')
  })
  const projectCwd = useTabsStore(
    (s) => s.coordinator?.rootCwd ?? (s.coordinator?.workspaceId == null ? s.coordinator?.cwd : undefined),
  )
  const workspace = useProjectStore((s) =>
    item.workspaceId == null ? undefined : findWorkspaceOn(s, nodeId, item.workspaceId),
  )
  const cwd = item.cwd ?? (item.workspaceId == null && useHostFolder ? projectCwd : workspace?.worktreePath)
  const chatId = item.chat.chatId
  const ref = chatRefOf(chatId, nodeId)!
  // A chat first created in Workbench may still have its original draft tab id.
  const tabId = useEditorStore((s) => s.findChatTab(ref)?.tabId ?? chatTabId(ref))
  // Keep the worker mounted while UIKit slides its snapshot over the list.
  // A thread entered from a PR returns to a different, unmounted panel.
  useBackHandler(!!phone, onBack, {
    preview: phone && backToList ? { id: tabId, show: phone.setPreviewingThreads } : undefined,
  })
  const tab = useMemo<EditorTab>(
    () => ({
      id: tabId,
      type: 'chat',
      chatId,
      nodeId,
      title,
      providerId: item.providerId,
      isSubAgent: dispatched,
      isSideChat: true,
    }),
    [tabId, chatId, nodeId, title, item.providerId, dispatched],
  )
  const ownsChat = useCoordinatorUiStore((s) => s.embeddedThreadTabId === tabId)
  useLayoutEffect(() => {
    useCoordinatorUiStore.setState({ embeddedThreadTabId: tabId, embeddedBrowserChatId: nodeId ? undefined : chatId })
    return () => {
      useCoordinatorUiStore.setState({ embeddedThreadTabId: undefined, embeddedBrowserChatId: undefined })
    }
  }, [tabId, chatId, nodeId])

  // Claim the stream and show the header immediately. A history render can
  // occupy several frames, so wait until the panel has painted its final width.
  const [readyTab, setReadyTab] = useState<string>()
  useEffect(() => {
    if (!ownsChat) return
    const mount = () => startTransition(() => setReadyTab(tabId))
    if (!rightPanelResizing.get()) return mount()
    // A new resize can interrupt this one in the same commit.
    let frame: number | undefined
    const unsubscribe = rightPanelResizing.on('change', (moving) => {
      if (frame != null) cancelAnimationFrame(frame)
      if (!moving) frame = requestAnimationFrame(mount)
    })
    return () => {
      unsubscribe()
      if (frame != null) cancelAnimationFrame(frame)
    }
  }, [ownsChat, tabId])
  // A remote assignment can create a workspace before the remote tree
  // has been opened here. Fetch only that machine, after the resize.
  useEffect(() => {
    if (readyTab === tabId && nodeId && item.workspaceId && !workspace) {
      void useProjectStore.getState().loadRemoteProjects(nodeId)
    }
  }, [readyTab, tabId, nodeId, item.workspaceId, workspace])
  const subtitle = [stateLabel, machine, workspace?.name].filter(Boolean).join(' · ')
  const phoneActions = task
    ? [
        {
          id: 'thread-create-task',
          label: create,
          symbol: 'text.badge.plus',
          icon: <ListPlus />,
          onClick: () => setCreating(true),
        },
      ]
    : []
  const coordinator = useMemo(
    () => ({
      key: `coordinator/thread/${chatKey({ chatId, nodeId })}` as const,
      workspaceId: item.workspaceId,
      cwd,
    }),
    [chatId, nodeId, item.workspaceId, cwd],
  )

  return (
    <section
      data-testid="project-thread"
      className={phone?.previewingThreads ? 'hidden' : 'flex min-h-0 flex-1 flex-col'}
    >
      {phone ? (
        !phone.previewingThreads &&
        (phone.native ? (
          <MobileHeader navigation={{ title, subtitle, onBack }} actions={phoneActions} />
        ) : (
          <MobilePageHeader
            title={title}
            subtitle={subtitle}
            onBack={onBack}
            backTestId="project-thread-back"
            actions={phoneActions}
          />
        ))
      ) : (
        <header className="mx-2 flex shrink-0 items-center gap-2 border-b border-border/40 py-2">
          <Button
            variant="ghost"
            size="icon"
            className="size-7 shrink-0 rounded-lg text-muted-foreground"
            data-testid="project-thread-back"
            onClick={onBack}
            aria-label={back}
            title={back}
          >
            <ArrowLeft className="size-4" />
          </Button>
          <div className="min-w-0 flex-1">
            <h3 className="truncate text-sm font-medium" title={title}>
              {title}
            </h3>
            <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
              {item.state === 'working' && <Loader2 className="size-3 animate-spin text-status-info" />}
              <span className="shrink-0">{stateLabel}</span>
              {machine && (
                <span className="truncate" title={machine}>
                  · {machine}
                </span>
              )}
              {workspace && (
                <span className="truncate" title={cwd}>
                  · {workspace.name}
                </span>
              )}
            </div>
          </div>
          {task && (
            <Button
              variant="ghost"
              size="icon"
              className="size-7 shrink-0 rounded-lg text-muted-foreground"
              title={create}
              aria-label={create}
              aria-haspopup="dialog"
              data-testid="thread-create-task"
              onClick={() => setCreating(true)}
            >
              <ListPlus className="size-4" />
            </Button>
          )}
          <Button
            variant="ghost"
            size="icon"
            className="size-7 shrink-0 rounded-lg text-muted-foreground"
            data-testid="project-thread-expand"
            onClick={onExpand}
            aria-label={expand}
            title={expand}
          >
            <ArrowUpRight className="size-4" />
          </Button>
        </header>
      )}
      {task && (
        <ResponsiveDialog
          open={creating}
          onClose={() => setCreating(false)}
          closeButton
          testId="thread-task-dialog"
          className="sm:max-w-[460px]"
        >
          <ThreadTaskForm {...task} item={item} onClose={() => setCreating(false)} />
        </ResponsiveDialog>
      )}
      <div className="relative min-h-0 flex-1">
        {ownsChat && readyTab === tabId ? (
          <ChatPanel
            key={tabId}
            chatId={tabId}
            providerId={tab.providerId}
            embeddedThread={tab}
            coordinator={coordinator}
            composerHeader={composerHeader}
            floatingHeader={phone?.native}
            mobileKeyboardOpen={phone?.keyboardOpen}
            visible={phone ? !phone.previewingThreads : open && inOverview}
          />
        ) : (
          <div className="flex h-full items-center justify-center" aria-busy="true">
            <Loader2 className="size-4 text-muted-foreground motion-safe:animate-spin" />
          </div>
        )}
      </div>
    </section>
  )
}
