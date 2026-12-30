import { useContext } from 'react'
import { useIntl } from 'react-intl'
import { toast } from 'sonner'
import { ProjectThreads } from '@/components/logical-project/project-thread-context'
import { apiOn, useChatNodeId } from '@/lib/chat-api-context'
import { chatTabId, localChat } from '@/lib/chat-ref'
import { isDispatchedChat, openWorkItem } from '@/lib/coordinator-navigation'
import { coordinatorKeys, logicalProjectsQuery } from '@/lib/coordinator-queries'
import { queryClient } from '@/lib/query-client'
import { activateWorkspace } from '@/lib/workspace-nav'
import { useEditorStore } from '@/stores/editor-store'
import { useNavigationStore } from '@/stores/navigation-store'
import { useProjectStore } from '@/stores/project-store'

async function openLocalChat({
  chatId,
  workspaceId,
  title,
  subAgent,
}: {
  chatId: number
  workspaceId?: number
  title?: string
  subAgent?: boolean
}) {
  // Already open somewhere: that tab, in whatever workspace holds it.
  const existing = useEditorStore.getState().findChatTab(localChat(chatId))
  const target = existing ? existing.workspaceId : workspaceId
  if (target != null) await activateWorkspace(target)
  else useProjectStore.getState().setActiveWorkspace(null)
  useNavigationStore.getState().showWorkbench()
  useEditorStore
    .getState()
    .openChatTab(existing?.tabId ?? chatTabId(localChat(chatId)), title, undefined, undefined, subAgent)
}

/**
 * Opens a thread of a Project by its link id, which is how threads name each other
 * (`project_thread_send`): in the Project's own panel when this chat is shown there,
 * else wherever that thread's conversation lives.
 */
export function useOpenProjectThread(): (linkId: string) => Promise<void> {
  const intl = useIntl()
  const page = useContext(ProjectThreads)
  const nodeId = useChatNodeId()
  return async (linkId) => {
    const shown = page?.items.find((item) => item.linkId === linkId)
    if (page && shown) return page.open(shown.chat.chatId, shown.chat.nodeId)
    const gone = intl.formatMessage({
      id: 'project.thread.gone',
      defaultMessage: 'This thread is no longer on the project',
    })
    const open = async () => {
      const api = apiOn(nodeId)
      const projects = await queryClient.fetchQuery({
        ...logicalProjectsQuery,
        queryKey: coordinatorKeys.projects(nodeId),
        queryFn: async () => (await api.logicalProjectList()).items,
      })
      const project = projects.find((entry) => entry.links.some((link) => link.linkId === linkId))
      const item =
        project &&
        (await api.coordinatorWork(project.coordinatorRef.chatId)).items.find((entry) => entry.linkId === linkId)
      if (!project || !item) {
        toast.message(gone)
        return
      }
      openWorkItem(item, {
        // Seen from another machine, none of its threads are this machine's.
        localNodeId: nodeId ? '' : project.coordinatorRef.nodeId,
        origin: { kind: 'project', logicalProjectId: project.logicalProjectId, title: project.name, nodeId },
        openChat: (target) => void openLocalChat(target),
        dispatched: isDispatchedChat(project, item.chat.chatId, item.chat.nodeId),
        unavailableMessage: gone,
      })
    }
    await open().catch(() =>
      toast.error(
        intl.formatMessage({ id: 'project.thread.openFailed', defaultMessage: 'Could not open this thread' }),
      ),
    )
  }
}
