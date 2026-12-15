import { CreateOnMachine } from "@/components/coordinator/MachineTarget"
import { useNavigationStore } from "@/stores/navigation-store"
import { useMachineBoards, boardKey } from "@/lib/machine-task-queries"
import { LOCAL_NODE } from "@/lib/chat-ref"
import { useLogicalProject } from "@/lib/coordinator-queries"
import { projectsOn, useProjectStore } from "@/stores/project-store"
import { Fragment, useEffect, useState } from "react"
import { toast } from "sonner"
import { ArrowLeft, Bot, Folder, Hash, ListFilter, Plus, Settings2 } from "lucide-react"
import { FormattedMessage, useIntl } from "react-intl"
import { cn } from "@/lib/utils"
import { ChannelScope } from "@/components/channel/ChannelScope"
import { useScopedChannelStore } from "@/stores/channel-store"
import { ChannelChat } from "@/components/channel/ChannelChat"
import { ProjectAgentDialog } from "@/components/channel/AgentMenu"
import { AgentManageDialog } from "@/components/channel/AgentManageDialog"
import { AgentStackIcon } from "@/components/icons/AgentStackIcon"
import { AgentAvatar } from "@/components/icons/AgentAvatar"
import type { Agent } from "@/types/channel"
import { UNREAD_CAP } from "@/types/channel"
import { attentionOf, hasUnread, useChannelUnreadMap } from "@/lib/channel-queries"
import { TasksPage, type GroupBy, type TaskViewControls } from "@/components/task/TasksPage"
import { STATUS_MESSAGES, priorityMessage } from "@/components/task/task-i18n"
import { TASK_PRIORITIES, TASK_STATUSES } from "@/types/task"
import { MobileNewTaskPage } from "./MobileNewTaskPage"
import { useTaskStore } from "@/stores/task-store"
import { MobileSheet } from "./MobileSheet"
import { hasNativeTabBar, NativeShell } from "@/lib/native"
import { useBackHandler } from "@/hooks/useAndroidBackButton"
import { MobileHeader, useMobileContentBottom, useMobileContentOffset, useMobileTopInset, type MobileMenuNode } from "./MobileHeader"
import type { SpecChatRef } from "@shared/spec"

type Section = "tasks" | "channels"

const DEFAULT_CONTROLS: TaskViewControls = {
  groupBy: "status",
  status: "all",
  priority: "all",
  assignee: "all",
  showArchived: false,
}

type BoardProps = {
  /** Opens a conversation a task links to (a spec's agents and tickets). */
  onOpenChat?: (chat: SpecChatRef) => void
  /** Soft keyboard is up — the channel/thread composers lift above it. */
  keyboardOpen?: boolean
  /** A conversation is open: the shell hides its bars, as for a chat. */
  onImmersiveChange?: (immersive: boolean) => void
  /** One project's tasks and channels, or null for every project's. */
  projectFilter: number | null
  onProjectFilterChange: (projectId: number | null) => void
  /** Inbox deep-link: open this task's detail on the board. */
  openTaskId?: number | null
  openTaskNode?: string
  logicalProjectId?: string
  projectNode?: string
  onDeepLinkConsumed?: () => void
}

type ChannelTarget = { nodeId?: string; channelId?: number; messageId?: number | null }

export function MobileChannelScreen(props: BoardProps) {
  const [section, setSection] = useState<Section>("tasks")
  const [channel, setChannel] = useState<ChannelTarget>({})
  const [channelProject, setChannelProject] = useState<number | null>(null)
  const [machine, setMachine] = useState("all")
  const [controls, setControls] = useState<TaskViewControls>(DEFAULT_CONTROLS)
  const [task, setTask] = useState<{ id: number; nodeId?: string }>()
  const machines = useMachineBoards(true)
  const channels = section === "channels" && props.openTaskId == null && !props.logicalProjectId
  const nodeId = channels ? channel.nodeId : undefined
  const leave = () => setSection("tasks")
  const selectChannel = (target: ChannelTarget) => {
    if (target.nodeId !== channel.nodeId) setChannelProject(null)
    setChannel(target)
    setSection("channels")
  }
  const top = useMobileTopInset()
  if (nodeId && !machines.boards.some(b => b.nodeId === nodeId && b.online)) {
    return <div className="space-y-4 px-5" style={{ paddingTop: top }}>
      <button className="h-12 text-tint" onClick={leave}>Back to tasks</button>
      <p>This machine is offline.</p>
      <button className="h-12 text-tint" onClick={() => selectChannel({})}>Switch to {machines.currentLabel ?? "this machine"}</button>
    </div>
  }
  return <ChannelScope nodeId={nodeId} onExit={leave}>
    <BoardContent {...props} machines={machines} section={channels ? "channels" : "tasks"}
      machine={machine} setMachine={setMachine} controls={controls} setControls={setControls}
      channel={channels ? channel : undefined} selectChannel={selectChannel} setSection={setSection}
      projectFilter={channels ? channelProject : props.projectFilter}
      onProjectFilterChange={channels ? setChannelProject : props.onProjectFilterChange}
      openTaskId={props.openTaskId ?? task?.id} openTaskNode={props.openTaskId != null ? props.openTaskNode : task?.nodeId}
      onChannelTask={id => { setTask({ id, nodeId }); leave() }}
      onDeepLinkConsumed={() => { setTask(undefined); props.onDeepLinkConsumed?.() }}
    />
  </ChannelScope>
}

function BoardContent({
  machines: { boards, currentLabel }, section, setSection, channel, selectChannel, onChannelTask,
  machine, setMachine, controls, setControls,
  keyboardOpen = false,
  projectFilter,
  onProjectFilterChange,
  openTaskId, openTaskNode, logicalProjectId, projectNode,
  onDeepLinkConsumed,
  onImmersiveChange,
  onOpenChat,
}: BoardProps & {
  machines: ReturnType<typeof useMachineBoards>
  section: Section
  setSection: (section: Section) => void
  channel?: ChannelTarget
  selectChannel: (target: ChannelTarget) => void
  onChannelTask: (id: number) => void
  machine: string
  setMachine: (id: string) => void
  controls: TaskViewControls
  setControls: React.Dispatch<React.SetStateAction<TaskViewControls>>
}) {
  const intl = useIntl()
  const projects = useProjectStore(s => projectsOn(s, channel?.nodeId))
  const setActiveWorkspace = useProjectStore((s) => s.setActiveWorkspace)
  const loadTasks = useTaskStore((s) => s.load)
  const [taskDetailOpen, setTaskDetailOpen] = useState(false)
  const scoped = useLogicalProject(logicalProjectId ?? null, projectNode)
  const linkedTaskIds = logicalProjectId ? new Set(scoped.data?.links.flatMap(({ target }) =>
    target.kind === "task" && target.nodeId === scoped.data?.coordinatorRef.nodeId ? [target.id] : [])) : undefined

  const channels = useScopedChannelStore((s) => s.channels)
  const unreadByChannel = useChannelUnreadMap()
  const activeChannelId = useScopedChannelStore((s) => s.activeChannelId)
  const setActiveChannel = useScopedChannelStore((s) => s.setActiveChannel)
  const loadAgents = useScopedChannelStore((s) => s.loadAgents)
  const loadChannels = useScopedChannelStore((s) => s.loadChannels)
  const loadSessions = useScopedChannelStore((s) => s.loadSessions)
  const createChannel = useScopedChannelStore((s) => s.createChannel)

  // The agents the tasks are assigned to, pushed over either half.
  const [agentsOpen, setAgentsOpen] = useState(false)
  const [manageAgents, setManageAgents] = useState(false)
  const [creating, setCreating] = useState(false)
  const [newName, setNewName] = useState("")
  // A new channel lives in a project: the filtered one, else picked in the sheet.
  const [newProjectId, setNewProjectId] = useState<number | null>(null)
  // Deep-link target forwarded to TasksPage.
  const [pendingTask, setPendingTask] = useState<{ id: number; nodeId?: string }>()
  const [channelFocus, setChannelFocus] = useState<number | null>(null)
  const [newTaskOpen, setNewTaskOpen] = useState(false)
  const agents = useScopedChannelStore((s) => s.agents)
  const topInset = useMobileTopInset()
  const contentOffset = useMobileContentOffset()
  const contentBottom = useMobileContentBottom()

  const showingTaskDetail = section === "tasks" && taskDetailOpen
  const immersive = activeChannelId != null || newTaskOpen || agentsOpen || showingTaskDetail
  useEffect(() => {
    onImmersiveChange?.(immersive)
  }, [immersive, onImmersiveChange])
  useEffect(() => () => onImmersiveChange?.(false), [onImmersiveChange])

  useEffect(() => {
    setActiveChannel(channel?.channelId ?? null)
    setChannelFocus(channel?.messageId ?? null)
    if (!channel?.nodeId) void Promise.all([loadAgents(), loadChannels(null), loadSessions(null), loadTasks(null)])
  }, [loadAgents, loadChannels, loadSessions, loadTasks, setActiveChannel, channel])

  const openTask = (id: number) => {
    setActiveChannel(null)
    onChannelTask(id)
  }

  // Deep-link: a task notification lands on the tasks, out from under any open
  // channel, and hands the target down to TasksPage. Declared after the load
  // effect so it wins when both fire on entry.
  useEffect(() => {
    if (openTaskId == null) return
    setActiveChannel(null)
    setAgentsOpen(false)
    setManageAgents(false)
    setSection("tasks")
    setPendingTask({ id: openTaskId, nodeId: openTaskNode })
    onDeepLinkConsumed?.()
  }, [openTaskId, openTaskNode, onDeepLinkConsumed, setActiveChannel, setSection])

  // Android back / the iOS top bar's back pops one page at a time.
  useBackHandler(activeChannelId != null || agentsOpen || newTaskOpen, () => {
    if (newTaskOpen) setNewTaskOpen(false)
    else if (activeChannelId != null) { setActiveChannel(null); selectChannel({ nodeId: channel?.nodeId }) }
    else setAgentsOpen(false)
  })

  const openWorkspace = (workspaceId: number, nodeId = channel?.nodeId) => {
    const project = projectsOn(useProjectStore.getState(), nodeId).find((p) => p.workspaces.some((w) => w.id === workspaceId))
    if (project) setActiveWorkspace(workspaceId, project.id, nodeId)
  }

  if (newTaskOpen) {
    const cancel = () => setNewTaskOpen(false)
    const initial = projectFilter != null ? LOCAL_NODE : machine === "all" ? undefined : machine
    return <CreateOnMachine initial={initial} onClose={cancel}>{(nodeId) => {
      const board = boards.find(b => b.nodeId === nodeId)
      if (nodeId && !board?.online) return <div className="grid h-full place-content-center gap-3 text-center">
        This machine is unavailable.
        <button className="p-3 text-tint" onClick={cancel}>Back</button>
      </div>
      return <MobileNewTaskPage
        nodeId={nodeId}
        taskStore={board?.store}
        agents={board?.agents ?? agents}
        defaultProjectId={nodeId ? null : projectFilter}
        keyboardOpen={keyboardOpen}
        onCancel={cancel}
        onCreated={(id) => {
          setNewTaskOpen(false)
          setSection("tasks")
          setPendingTask({ id, nodeId })
        }}
      />
    }}</CreateOnMachine>
  }

  // A channel is open → full-screen conversation. With the shell's bars gone the
  // safe-area insets are ours; the bottom one is dropped while the keyboard is
  // up, where the composer lifts itself above it.
  if (activeChannelId != null) {
    return (
      <div
        className="flex h-full flex-col"
        // The bottom inset is the floating composer's to clear (ChannelChat):
        // the transcript runs on to the screen's edge under it.
        style={{ paddingTop: topInset }}
      >
        <div className="min-h-0 flex-1">
          <ChannelChat
            key={activeChannelId}
            channelId={activeChannelId}
            onBack={() => { setActiveChannel(null); selectChannel({ nodeId: channel?.nodeId }) }}
            mobileKeyboardOpen={keyboardOpen}
            onOpenTask={openTask}
            focusMessageId={channelFocus}
            onFocusConsumed={() => setChannelFocus(null)}
          />
        </div>
      </div>
    )
  }

  if (agentsOpen) {
    return <AgentsPage projectId={projectFilter} onBack={() => setAgentsOpen(false)} onOpenWorkspace={openWorkspace} />
  }

  const createNew = async (projectId: number | null, nameArg?: string) => {
    const name = (nameArg ?? newName).trim()
    if (!name || projectId == null) return
    try {
      const channel = await createChannel(projectId, name)
      setNewName("")
      setCreating(false)
      setActiveChannel(channel.id)
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Failed to create channel")
    }
  }

  // Packaged apps: the system alert with a text field is the native shape of
  // "name one thing" — when the project is already known. Across projects the
  // web sheet asks for both.
  const startCreating = async () => {
    const filtered = projects.find((p) => p.id === projectFilter) ?? null
    if (!filtered || !hasNativeTabBar()) {
      setNewProjectId(filtered?.id ?? null)
      setCreating(true)
      return
    }
    try {
      const { value } = await NativeShell.promptText({
        title: intl.formatMessage(
          { id: "mobile.channel.newChannelIn", defaultMessage: "New channel in {project}" },
          { project: filtered.name },
        ),
        placeholder: intl.formatMessage({ id: "mobile.channel.namePlaceholder", defaultMessage: "channel-name" }),
        confirmLabel: intl.formatMessage({ id: "common.create", defaultMessage: "Create" }),
        cancelLabel: intl.formatMessage({ id: "common.cancel", defaultMessage: "Cancel" }),
      })
      if (value) await createNew(filtered.id, value)
    } catch {
      setNewProjectId(filtered.id)
      setCreating(true)
    }
  }

  const createSheet = (
    <MobileSheet
      open={creating}
      onClose={() => setCreating(false)}
      title={intl.formatMessage({ id: "mobile.channel.newChannel", defaultMessage: "New channel" })}
    >
      <div className="min-w-0 space-y-3 px-2 py-1">
        {/* Agents in a channel work in its project's repository, so it needs one. */}
        <div className="flex flex-wrap gap-1.5">
          {projects.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => setNewProjectId(p.id)}
              className={cn(
                "flex min-w-0 items-center gap-1.5 rounded-full border px-3 py-1.5 text-[13px] transition-colors",
                newProjectId === p.id
                  ? "border-border bg-row-selected text-foreground"
                  : "border-border/50 text-muted-foreground hover:bg-row-hover",
              )}
            >
              <Folder className="size-3.5 shrink-0" />
              <span className="truncate">{p.name}</span>
            </button>
          ))}
        </div>
        <input
          value={newName}
          onChange={(e) => setNewName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") void createNew(newProjectId)
          }}
          placeholder={intl.formatMessage({ id: "mobile.channel.namePlaceholder", defaultMessage: "channel-name" })}
          className="w-full min-w-0 rounded-lg border border-border/50 bg-background px-3 py-2 text-base outline-none focus:border-border"
        />
        <button
          type="button"
          onClick={() => void createNew(newProjectId)}
          disabled={!newName.trim() || newProjectId == null}
          className="w-full min-w-0 rounded-lg border border-border/50 bg-muted/30 px-4 py-2 text-base font-medium text-foreground/85 hover:bg-row-hover disabled:opacity-40"
        >
          <FormattedMessage id="common.create" defaultMessage="Create" />
        </button>
      </div>
    </MobileSheet>
  )

  const visibleProjects = projectFilter == null ? projects : projects.filter((p) => p.id === projectFilter)
  const groups = visibleProjects
    .map((project) => ({ project, list: channels.filter((c) => c.projectId === project.id) }))
    .filter((g) => g.list.length > 0)


  const filtering =
    projectFilter != null ||
    (section === "tasks" &&
      (controls.status !== "all" || controls.priority !== "all" || controls.assignee !== "all" || controls.showArchived))

  // The header's filter menu. The project narrows both halves; the rest is the
  // desktop toolbar's grouping and filters, for the tasks.
  const choice = (id: string, label: string, selected: boolean): MobileMenuNode => ({ kind: "item", id, label, selected })
  // A submenu's row names its current choice.
  const submenu = (id: string, label: string, children: MobileMenuNode[]): MobileMenuNode => ({
    kind: "group",
    id,
    label,
    detail: children.find((c) => c.kind === "item" && c.selected)?.label,
    children,
  })
  const allProjects = intl.formatMessage({ id: "board.allProjects", defaultMessage: "All projects" })
  const menuNodes: MobileMenuNode[] = [
    {
      kind: "group",
      id: "project",
      label: intl.formatMessage({ id: "task.new.project", defaultMessage: "Project" }),
      inline: true,
      children: [
        choice("project:all", allProjects, projectFilter == null),
        ...projects.map((p) => choice(`project:${p.id}`, p.name, p.id === projectFilter)),
      ],
    },
  ]
  if (section === "channels" && boards.length) menuNodes.unshift({
    kind: "group", id: "channel-machine", label: "Machine", inline: true,
    children: [choice("host:local", currentLabel ?? "This machine", !channel?.nodeId),
      ...boards.filter(b => b.online).map(b => choice("host:" + b.nodeId, b.label, channel?.nodeId === b.nodeId))],
  })
  if (section === "tasks") {
    if (!logicalProjectId && boards.length) menuNodes.unshift({
      kind: "group", id: "machines", label: "Machine", inline: true,
      children: [choice("machine:all", "All machines", machine === "all"),
        choice("machine:local", currentLabel ?? "This machine", machine === LOCAL_NODE),
        ...boards.map(board => choice("machine:" + board.nodeId, board.label, machine === board.nodeId))],
    })
    const all = (id: string, fallback: string) => intl.formatMessage({ id, defaultMessage: fallback })
    menuNodes.push({
      kind: "group",
      id: "view",
      label: intl.formatMessage({ id: "mobile.board.menu.view", defaultMessage: "View" }),
      inline: true,
      children: [
        submenu("groupBy", intl.formatMessage({ id: "mobile.board.menu.groupBy", defaultMessage: "Group by" }), (
          [["status", "Status"], ["priority", "Priority"], ["assignee", "Assignee"]] as const
        ).map(([key, fallback]) => choice(`groupBy:${key}`, intl.formatMessage({ id: `task.groupBy.${key}`, defaultMessage: fallback }), controls.groupBy === key))),
        submenu("status", intl.formatMessage({ id: "task.groupBy.status", defaultMessage: "Status" }), [
          choice("status:all", all("task.toolbar.allStatus", "All status"), controls.status === "all"),
          ...TASK_STATUSES.map((st) => choice(`status:${st}`, intl.formatMessage(STATUS_MESSAGES[st]), controls.status === st)),
        ]),
        submenu("priority", intl.formatMessage({ id: "task.groupBy.priority", defaultMessage: "Priority" }), [
          choice("priority:all", all("task.toolbar.allPriority", "All priority"), controls.priority === "all"),
          ...[...TASK_PRIORITIES].reverse().map((p) => choice(`priority:${p}`, intl.formatMessage(priorityMessage(p)), controls.priority === String(p))),
        ]),
        submenu("assignee", intl.formatMessage({ id: "task.assignee", defaultMessage: "Assignee" }), [
          choice("assignee:all", all("task.toolbar.allAssignees", "All assignees"), controls.assignee === "all"),
          choice("assignee:unassigned", intl.formatMessage({ id: "task.unassigned", defaultMessage: "Unassigned" }), controls.assignee === "unassigned"),
          ...agents.map((a) => choice("assignee:" + a.id, a.name, controls.assignee === String(a.id))),
          ...boards.flatMap(b => b.agents.map(a => {
            const key = boardKey(b.nodeId, a.id)
            return choice("assignee:" + key, a.name + " · " + b.label, controls.assignee === key)
          })),
        ]),
        choice("archived", intl.formatMessage({ id: "mobile.board.menu.showArchived", defaultMessage: "Show archived" }), controls.showArchived),
      ],
    })
    // A command, not a choice: no `selected`, so nothing ticks it.
    menuNodes.push({ kind: "item", id: "agents", label: intl.formatMessage({ id: "channel.section.agents", defaultMessage: "Agents" }) })
  }

  const selectMenu = (id: string) => {
    const [key, ...parts] = id.split(":")
    const value = parts.join(":")
    if (key === "host") {
      selectChannel({ nodeId: value === LOCAL_NODE ? undefined : value })
    } else if (key === "machine") {
      setMachine(id.slice("machine:".length))
      onProjectFilterChange(null)
    } else if (key === "project") {
      if (section === "tasks") setMachine(value === "all" ? "all" : LOCAL_NODE)
      onProjectFilterChange(value === "all" ? null : Number(value))
    } else if (key === "groupBy") setControls((c) => ({ ...c, groupBy: value as GroupBy }))
    else if (key === "status" || key === "priority" || key === "assignee") setControls((c) => ({ ...c, [key]: value }))
    else if (key === "archived") setControls((c) => ({ ...c, showArchived: !c.showArchived }))
    else if (key === "agents") setAgentsOpen(true)
  }

  return (
    <div className="flex h-full flex-col">
      {/* One row: the two halves as equals (the desktop gives each its own sidebar
          entry), then the filter menu, New for whichever half is showing, and the bell.
          An open task is a page pushed over the list: no header, just its own back row. */}
      {!showingTaskDetail && <MobileHeader
        navigation={logicalProjectId ? {
          title: scoped.data?.name ?? "Project tasks",
          subtitle: "Tasks",
          onBack: () => useNavigationStore.getState().showMain({ kind: "project", logicalProjectId, nodeId: projectNode }),
          onTitlePress: () => useNavigationStore.getState().showMain({ kind: "project", logicalProjectId, nodeId: projectNode }),
        } : undefined}
        segments={{
          items: [
            { id: "tasks", label: intl.formatMessage({ id: "mobile.board.tasks", defaultMessage: "Tasks" }) },
            { id: "channels", label: intl.formatMessage({ id: "mobile.channel.channels", defaultMessage: "Channels" }) },
          ],
          selected: section,
          onSelect: (id) => setSection(id === "channels" ? "channels" : "tasks"),
        }}
        menu={{
          label: intl.formatMessage({ id: "mobile.board.filter", defaultMessage: "Filter" }),
          // Filled while anything narrows the list, so a short list explains itself.
          icon: <ListFilter className={cn("size-[18px]", filtering && "text-foreground")} />,
          symbol: filtering ? "line.3.horizontal.decrease.circle.fill" : "line.3.horizontal.decrease.circle",
          nodes: logicalProjectId ? menuNodes.filter(n => n.id !== "project" && n.id !== "agents") : menuNodes,
          onSelect: selectMenu,
        }}
        actions={logicalProjectId ? [] : [{
          id: "manage-agents",
          label: intl.formatMessage({ id: "channel.manageAgents", defaultMessage: "Manage Agents" }),
          icon: <AgentStackIcon className="size-[18px]" />,
          symbol: "AgentStack",
          onClick: () => setManageAgents(true),
        }, {
          id: "new",
          label: section === "tasks"
            ? intl.formatMessage({ id: "task.toolbar.newTask", defaultMessage: "New Task" })
            : intl.formatMessage({ id: "mobile.channel.newChannel", defaultMessage: "New channel" }),
          icon: <Plus className="size-[18px]" />,
          symbol: "plus",
          onClick: () => (section === "tasks" ? setNewTaskOpen(true) : void startCreating()),
        }]}
      />}

      {/* Lists scroll under a floating native bar (they pad their first row below
          it); an open task's back row only has the status bar to clear. */}
      <div
        className="min-h-0 flex-1"
        style={showingTaskDetail ? { paddingTop: topInset } : undefined}
      >
        {section === "tasks" ? (
          <TasksPage
            projectFilter={projectFilter}
            onOpenWorkspace={openWorkspace}
            onOpenChat={onOpenChat}
            onOpenChannel={(channelId, messageId, nodeId) => {
              selectChannel({ channelId, messageId, nodeId })
            }}
            initialTaskId={pendingTask?.id}
            initialTaskNode={pendingTask?.nodeId}
            onInitialTaskConsumed={() => setPendingTask(undefined)}
            onDetailChange={setTaskDetailOpen}
            boards={boards}
            linkedTaskIds={linkedTaskIds}
            pendingScope={!!logicalProjectId && scoped.isPending}
            machine={logicalProjectId ? projectNode ?? LOCAL_NODE : projectFilter != null ? LOCAL_NODE : machine}
            localLabel={currentLabel}
            initialView="list"
            showNewTask={false}
            controls={controls}
            listTopOffset={contentOffset}
            listBottomOffset={contentBottom}
          />
        ) : groups.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 px-8 text-center" style={{ paddingTop: contentOffset }}>
            <Hash className="size-6 text-muted-foreground/60" />
            <p className="text-base font-medium text-foreground/85">
              <FormattedMessage id="mobile.channel.emptyTitle" defaultMessage="No channels yet" />
            </p>
            <p className="text-[13px] text-muted-foreground/70">
              <FormattedMessage id="mobile.channel.emptyDesc" defaultMessage="Create one to start collaborating." />
            </p>
          </div>
        ) : (
          <div className="h-full overflow-y-auto p-2" style={{ paddingTop: `calc(${contentOffset} + 0.5rem)`, paddingBottom: `calc(${contentBottom} + 0.5rem)` }}>
            {groups.map(({ project, list }) => (
              <Fragment key={project.id}>
                {/* One project's list needs no heading: the bar above already names it. */}
                {projectFilter == null && (
                  <div className="px-3 pb-1 pt-3 text-[13px] font-medium text-muted-foreground/80 first:pt-1">{project.name}</div>
                )}
                {list.map((channel) => {
                  const entry = unreadByChannel.get(channel.id)
                  const attention = attentionOf(entry)
                  const unread = hasUnread(entry) || attention > 0
                  const mainCount = entry?.unread ?? 0
                  return (
                    <button
                      key={channel.id}
                      type="button"
                      onClick={() => setActiveChannel(channel.id)}
                      className="flex w-full items-center gap-2 rounded-lg px-3 py-3 text-left hover:bg-secondary-hover"
                    >
                      <Hash className="size-4 shrink-0 text-muted-foreground/60" />
                      <span className={cn("min-w-0 flex-1 truncate text-base", unread ? "font-semibold text-foreground" : "text-foreground/85")}>{channel.name}</span>
                      {/* Waiting on you: amber count. Else main-timeline messages get a count; unread only in threads, a dot. */}
                      {attention > 0 ? (
                        <span className="min-w-5 shrink-0 rounded-full bg-accent-warm px-1.5 text-center text-xs font-medium leading-5 tabular-nums text-white">{attention > 99 ? "99+" : attention}</span>
                      ) : mainCount > 0 ? (
                        <span className="shrink-0 text-[13px] font-medium tabular-nums text-tint">{mainCount >= UNREAD_CAP ? "99+" : mainCount}</span>
                      ) : unread ? (
                        <span className="size-2 shrink-0 rounded-full bg-tint" />
                      ) : null}
                    </button>
                  )
                })}
              </Fragment>
            ))}
          </div>
        )}
      </div>
      {createSheet}
      {manageAgents && <AgentManageDialog open onClose={() => setManageAgents(false)} />}
    </div>
  )
}

/**
 * The agents tasks are assigned to, pushed over the tasks: one opens its sessions here (stop /
 * reset); the button in the bar creates and edits them.
 */
function AgentsPage({
  projectId,
  onBack,
  onOpenWorkspace,
}: {
  projectId: number | null
  onBack: () => void
  onOpenWorkspace: (workspaceId: number) => void
}) {
  const intl = useIntl()
  const agents = useScopedChannelStore((s) => s.agents)
  const topInset = useMobileTopInset()
  const contentBottom = useMobileContentBottom()
  const [detail, setDetail] = useState<Agent | null>(null)
  const [manage, setManage] = useState(false)

  return (
    <div className="flex h-full flex-col">
      {/* No bar above it any more: this row clears the status bar itself. */}
      <div className="shrink-0 border-b border-border/50" style={{ paddingTop: topInset }}>
      <div className="flex h-11 items-center gap-1 px-2">
        <button
          type="button"
          onClick={onBack}
          className="flex items-center gap-1 rounded-lg px-2 py-1.5 text-base text-muted-foreground hover:bg-secondary-hover hover:text-foreground"
        >
          <ArrowLeft className="size-4" />
          <FormattedMessage id="mobile.tab.channel" defaultMessage="Board" />
        </button>
        <span className="min-w-0 flex-1 truncate text-center text-base font-semibold text-foreground/90">
          <FormattedMessage id="channel.section.agents" defaultMessage="Agents" />
        </span>
        <button
          type="button"
          onClick={() => setManage(true)}
          className="flex size-9 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-secondary-hover hover:text-foreground"
          aria-label={intl.formatMessage({ id: "channel.manageAgents", defaultMessage: "Manage Agents" })}
        >
          <Settings2 className="size-4" />
        </button>
      </div>
      </div>

      <div className="min-h-0 flex-1">
        {agents.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 px-8 text-center">
            <Bot className="size-6 text-muted-foreground/60" />
            <p className="text-base font-medium text-foreground/85">
              <FormattedMessage id="channel.noAgents" defaultMessage="No agents yet" />
            </p>
          </div>
        ) : (
          <div className="h-full overflow-y-auto p-2" style={{ paddingBottom: `calc(${contentBottom} + 0.5rem)` }}>
            {agents.map((agent) => (
              <button
                key={agent.id}
                type="button"
                onClick={() => setDetail(agent)}
                className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left hover:bg-secondary-hover"
              >
                <AgentAvatar provider={agent.provider} size="md" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-base text-foreground/85">{agent.name}</span>
                  <span className="block truncate text-[13px] text-muted-foreground/70">
                    {agent.provider}
                    {agent.model ? ` · ${agent.model}` : ""}
                  </span>
                </span>
              </button>
            ))}
          </div>
        )}
      </div>

      {detail && (
        <ProjectAgentDialog
          agent={detail}
          projectId={projectId}
          onClose={() => setDetail(null)}
          onOpenWorkspace={(id) => {
            setDetail(null)
            onOpenWorkspace(id)
          }}
        />
      )}
      {manage && <AgentManageDialog open onClose={() => setManage(false)} />}
    </div>
  )
}
