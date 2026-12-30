import { taskSubtreeIds } from '@shared/task-tree'
import { create } from 'zustand'
import { createContext, useContext } from 'react'
import { replaceEqualDeep } from '@tanstack/react-query'
import { api as localApi, apiFor } from '@/lib/api'
import { useProjectStore } from '@/stores/project-store'
import { trackEvent } from '@/lib/analytics'
import type {
  CreateTaskInput,
  CreateTaskLabelInput,
  TaskAttachment,
  TaskDetail,
  TaskDispatchInput,
  TaskLabel,
  TaskListItem,
  UpdateTaskInput,
} from '@/types/task'

export interface TaskStore {
  syncedAt?: number
  loadFailed?: boolean
  /** The board's scope: one project, or null for every project's tasks. */
  projectId: number | null
  tasks: TaskListItem[]
  labels: TaskLabel[]
  detail: TaskDetail | null
  /**
   * The task being opened, from the tap until its detail arrives (or fails), so
   * the page can switch at once instead of sitting on the list over a slow link.
   */
  detailPending: { id: number; error: string | null } | null
  loading: boolean

  load: (projectId: number | null) => Promise<void>
  reload: () => Promise<void>
  cancelReads: () => void
  openDetail: (taskId: number) => Promise<void>
  closeDetail: () => void
  /** projectId defaults to the board's scope; a board over every project must name one. */
  create: (input: Omit<CreateTaskInput, 'projectId'> & { projectId?: number }) => Promise<TaskDetail>
  update: (taskId: number, updates: UpdateTaskInput) => Promise<void>
  setArchived: (taskId: number, archived: boolean) => Promise<void>
  dispatch: (taskId: number, input: TaskDispatchInput) => Promise<void>
  /** Wake a dispatched task's agent in its existing session to carry on. */
  comment: (taskId: number, body: string, attachments?: TaskAttachment[]) => Promise<void>
  /** Apply a live task_upsert from the SSE stream (agent or other-window change). */
  applyUpsert: (task: TaskListItem) => void
  createLabel: (input: CreateTaskLabelInput) => Promise<TaskLabel>
  /** Create a sub-task under a parent (epic path) and refresh the parent's detail. */
  createSubtask: (parentId: number, title: string) => Promise<void>
}

function toListItem(t: TaskDetail): TaskListItem {
  const { activity: _activity, ...rest } = t
  return rest
}

/** Drop labelIds (not a field on the row) for optimistic patching. */
function patchFields(u: UpdateTaskInput): Partial<TaskListItem> {
  const { labelIds: _labelIds, ...rest } = u
  return rest as Partial<TaskListItem>
}

function upsertTask(tasks: TaskListItem[], task: TaskListItem): TaskListItem[] {
  const exists = tasks.some((t) => t.id === task.id)
  if (!exists) return [task, ...tasks]
  return tasks.map((t) => (t.id === task.id ? task : t))
}

// Each backend owns its id space, pending requests and optimistic updates.
export function createTaskStore(nodeId?: string) {
  let listRequestSeq = 0
  let detailRequestSeq = 0
  const api = nodeId ? apiFor(nodeId) : localApi
  return create<TaskStore>((set, get) => ({
    projectId: null,
    tasks: [],
    labels: [],
    detail: null,
    detailPending: null,
    loading: false,

    cancelReads: () => {
      ++listRequestSeq
      ++detailRequestSeq
      set({ loading: false, detailPending: null })
    },

    load: async (projectId) => {
      // Re-entering the same scope keeps what's on screen (and a deep-linked detail
      // that opened first) and refreshes underneath; a new scope starts clean.
      const same = get().projectId === projectId && (get().tasks.length > 0 || !!get().syncedAt)
      const seq = ++listRequestSeq
      set((s) =>
        same
          ? { projectId, loading: false }
          : {
              projectId,
              loading: true,
              tasks: [],
              labels: [],
              syncedAt: undefined,
              loadFailed: false,
              detail: null,
              detailPending: s.detailPending,
            },
      )
      const atStart = get().tasks
      try {
        const [{ tasks }, { labels }] = await Promise.all([
          // Fetch archived too — the board filters them client-side via the
          // "Show archived" toggle, so toggling needs no refetch.
          api.taskList(projectId, { includeArchived: true }),
          api.taskLabelList(projectId),
        ])
        // Another project was opened (or this one reloaded) while this was on its
        // way: a late answer must not paint the previous project's board.
        if (seq !== listRequestSeq) return
        set({
          tasks: reconcileSnapshot(atStart, get().tasks, tasks),
          labels,
          loading: false,
          syncedAt: Date.now(),
          loadFailed: false,
        })
      } catch {
        if (seq === listRequestSeq) set({ loading: false, loadFailed: true })
      }
    },

    reload: async () => {
      const projectId = get().projectId
      const seq = ++listRequestSeq
      const atStart = get().tasks
      const { tasks } = await api.taskList(projectId, { includeArchived: true })
      if (seq === listRequestSeq) set({ tasks: reconcileSnapshot(atStart, get().tasks, tasks) })
    },

    openDetail: async (taskId) => {
      const seq = ++detailRequestSeq
      set({ detailPending: { id: taskId, error: null } })
      // Closed, or another task opened, while this one was on its way: drop it.
      const stillWanted = () => seq === detailRequestSeq && get().detailPending?.id === taskId
      try {
        const { task } = await api.taskGet(taskId)
        if (stillWanted()) set({ detail: task, detailPending: null })
      } catch (e) {
        if (stillWanted()) set({ detailPending: { id: taskId, error: e instanceof Error ? e.message : String(e) } })
      }
    },

    closeDetail: () => set({ detail: null, detailPending: null }),

    create: async (input) => {
      const pid = input.projectId ?? get().projectId
      if (pid == null) throw new Error('Pick a project for the task')
      const { task } = await api.taskCreate({ ...input, projectId: pid })
      set((s) => ({ tasks: upsertTask(s.tasks, toListItem(task)) }))
      return task
    },

    update: async (taskId, updates) => {
      const prev = get().tasks
      const prevDetail = get().detail
      const prevStatus = prev.find((t) => t.id === taskId)?.status
      // Optimistic
      set((s) => ({
        tasks: s.tasks.map((t) => (t.id === taskId ? { ...t, ...patchFields(updates) } : t)),
        detail: s.detail && s.detail.id === taskId ? { ...s.detail, ...patchFields(updates) } : s.detail,
      }))
      const optimistic = get()
      try {
        const { task } = await api.taskUpdate(taskId, updates)
        // Reaching a terminal state is the outcome of the work, as opposed to the
        // creation events that only record it being started.
        if (
          updates.status &&
          updates.status !== prevStatus &&
          (updates.status === 'done' || updates.status === 'cancelled')
        ) {
          trackEvent('task_status_settled', { status: updates.status, from: prevStatus })
        }
        set((s) => ({
          tasks: s.tasks.map((t) => (t.id === taskId ? toListItem(task) : t)),
          detail: s.detail && s.detail.id === taskId ? task : s.detail,
        }))
      } catch (e) {
        set((s) => rollback(s, optimistic, prev, prevDetail))
        throw e
      }
    },

    setArchived: async (taskId, archived) => {
      const prev = get().tasks
      const prevDetail = get().detail
      const archivedAt = archived ? Date.now() : null
      // Restoring brings back the descendants archived together with the task
      // (same stamp); ones archived on their own earlier stay archived.
      const stampOf = new Map(prev.map((t) => [t.id, t.archivedAt]))
      const ownStamp = stampOf.get(taskId)
      const affectedIds = archived
        ? taskSubtreeIds(prev, taskId)
        : new Set(
            [...taskSubtreeIds(prev, taskId)].filter(
              (id) => id === taskId || (ownStamp != null && stampOf.get(id) === ownStamp),
            ),
          )
      // Optimistic — the whole subtree leaves (or returns to) the default view immediately.
      set((s) => ({
        tasks: s.tasks.map((t) =>
          affectedIds.has(t.id) && (!archived || t.archivedAt == null) ? { ...t, archivedAt } : t,
        ),
        detail:
          s.detail && affectedIds.has(s.detail.id) && (!archived || s.detail.archivedAt == null)
            ? { ...s.detail, archivedAt }
            : s.detail,
      }))
      const optimistic = get()
      try {
        const result = await api.taskSetArchived(taskId, archived)
        let task = result.task
        let tasks = result.tasks
        // A hot-reloaded frontend may still talk to a server without cascading
        // archive responses. Read its full tree and finish the cascade there too.
        if (!tasks) {
          const snapshot = await api.taskList(task.projectId, { includeArchived: true })
          const subtree = archived ? taskSubtreeIds(snapshot.tasks, taskId) : new Set([taskId])
          const descendants = snapshot.tasks.filter(
            (row) => subtree.has(row.id) && row.id !== taskId && row.archivedAt == null,
          )
          if (archived && descendants.length > 0) {
            await Promise.all(descendants.map((row) => api.taskSetArchived(row.id, true)))
            const [freshList, freshDetail] = await Promise.all([
              api.taskList(task.projectId, { includeArchived: true }),
              api.taskGet(taskId),
            ])
            tasks = freshList.tasks.filter((row) => subtree.has(row.id))
            task = freshDetail.task
          } else {
            tasks = snapshot.tasks.filter((row) => subtree.has(row.id))
          }
        }
        const updated = new Map(tasks.map((row) => [row.id, row]))
        if (!nodeId)
          for (const row of tasks) useProjectStore.getState().setWorkspaceTaskArchived(row.id, row.archivedAt)
        set((s) => ({
          tasks: s.tasks.map((t) => updated.get(t.id) ?? t),
          detail:
            s.detail?.id === taskId
              ? task
              : s.detail && updated.has(s.detail.id)
                ? { ...s.detail, ...updated.get(s.detail.id) }
                : s.detail,
        }))
      } catch (e) {
        set((s) => rollback(s, optimistic, prev, prevDetail))
        throw e
      }
    },

    dispatch: async (taskId, input) => {
      const { task } = await api.taskDispatch(taskId, input)
      set((s) => ({
        tasks: s.tasks.map((t) => (t.id === taskId ? toListItem(task) : t)),
        detail: s.detail && s.detail.id === taskId ? task : s.detail,
      }))
      // Its worktree is a workspace of the sidebar from here on.
      const projects = useProjectStore.getState()
      if (nodeId) void projects.loadRemoteProjects(nodeId)
      else void projects.loadProjects().catch(() => undefined)
    },

    applyUpsert: (task) => {
      if (!nodeId) useProjectStore.getState().setWorkspaceTaskArchived(task.id, task.archivedAt)
      const scope = get().projectId
      if (scope != null && task.projectId !== scope) return
      const previous = get().tasks.find((entry) => entry.id === task.id)
      // Reconnect snapshots and workflow heartbeats often repeat the same task.
      if (!previous || replaceEqualDeep(previous, task) !== previous) {
        set((s) => ({ tasks: upsertTask(s.tasks, task) }))
      }
      // A comment can change activity without changing the task row itself.
      // If this task's detail is open, refetch it to pull fresh activity-feed rows
      // (status/dispatch/comment events the agent just produced).
      const { detail } = get()
      if (detail?.id === task.id && (!get().detailPending || get().detailPending?.id === task.id))
        void get().openDetail(task.id)
    },

    comment: async (taskId, body, attachments) => {
      const { activity } = await api.taskComment(taskId, body, attachments)
      set((s) => ({
        detail:
          s.detail && s.detail.id === taskId
            ? { ...s.detail, activity: [...s.detail.activity.filter((a) => a.id !== activity.id), activity] }
            : s.detail,
      }))
    },

    createLabel: async (input) => {
      const { label } = await api.taskLabelCreate(input)
      set((s) => ({ labels: [...s.labels, label] }))
      return label
    },

    createSubtask: async (parentId, title) => {
      // A sub-task lives in its parent's project, whatever the board's scope.
      const open = get().detail
      const pid = open?.id === parentId ? open.projectId : (await api.taskGet(parentId)).task.projectId
      await api.taskCreate({ projectId: pid, title, parentTaskId: parentId })
      // Refresh the parent detail so the new child shows up.
      if (get().detail?.id === parentId && !get().detailPending) await get().openDetail(parentId)
    },
  }))
}

// A list request may have left before a push or optimistic edit arrived.
function reconcileSnapshot(start: TaskListItem[], current: TaskListItem[], snapshot: TaskListItem[]) {
  if (start === current) return snapshot
  const before = new Map(start.map((t) => [t.id, t]))
  const changes = new Map(current.filter((t) => before.get(t.id) !== t).map((t) => [t.id, t]))
  const rows = snapshot.map((row) => {
    const changed = changes.get(row.id)
    changes.delete(row.id)
    return changed && changed.updatedAt >= row.updatedAt ? changed : row
  })
  return [...changes.values(), ...rows]
}

function rollback(current: TaskStore, optimistic: TaskStore, tasks: TaskListItem[], detail: TaskDetail | null) {
  // A concurrent mutation, event or navigation may already have replaced a row.
  const before = new Map(tasks.map((t) => [t.id, t]))
  const after = new Map(optimistic.tasks.map((t) => [t.id, t]))
  return {
    tasks: current.tasks.map((t) => (t === after.get(t.id) ? (before.get(t.id) ?? t) : t)),
    detail: current.detail === optimistic.detail ? detail : current.detail,
  }
}

export const useTaskStore = createTaskStore()
export const TaskStoreContext = createContext(useTaskStore)

export function useScopedTaskStore<T>(select: (store: TaskStore) => T) {
  const useStore = useContext(TaskStoreContext)
  return useStore(select)
}
