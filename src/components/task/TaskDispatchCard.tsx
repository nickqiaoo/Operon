import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { ChevronRightIcon, ClipboardList, Send } from 'lucide-react'
import { FormattedMessage } from 'react-intl'
import { Button } from '@/components/ui/button'
import { Trace, TraceDescription, TraceIcon, TraceLine, TraceTitle } from '@/components/ui/trace'
import { ChatApiProvider } from '@/lib/chat-api-context'
import { taskKeys, useAssignableAgents, useTask } from '@/lib/task-queries'
import { requestOpenTask } from '@/lib/task-navigation'
import { DispatchTaskDialog } from './DispatchTaskDialog'

/**
 * A board task created from a conversation: opens the task, and while it is still
 * todo dispatches it through the board's own form without another round of chat.
 */
export function TaskDispatchCard({
  projectId,
  taskId,
  taskNumber,
  title,
}: {
  projectId: number
  taskId: number
  taskNumber: number
  title: string
}) {
  const [open, setOpen] = useState(false)
  const queryClient = useQueryClient()
  const { data: task } = useTask(taskId)
  const { data: agents = [] } = useAssignableAgents(open)

  const canDispatch = task?.status === 'todo' && task.specStage == null
  const assignee =
    task && task.status !== 'todo'
      ? task.assignedAgent
        ? `@${task.assignedAgent.name}`
        : task.conversation && task.executionAgent?.name
      : undefined

  return (
    <Trace>
      <div className="flex min-w-0 items-center gap-2">
        <button type="button" className="min-w-0 flex-1" onClick={() => requestOpenTask({ projectId, taskId })}>
          <TraceLine>
            <TraceIcon>
              <ClipboardList />
            </TraceIcon>
            <TraceTitle>
              <FormattedMessage
                id="editor.taskCreated.named"
                defaultMessage="Created task {title}"
                values={{ title: task?.title ?? title }}
              />
            </TraceTitle>
            <TraceDescription className="font-mono">
              #{taskNumber}
              {assignee ? ` · ${assignee}` : ''}
            </TraceDescription>
            <TraceIcon>
              <ChevronRightIcon />
            </TraceIcon>
          </TraceLine>
        </button>
        {canDispatch && (
          <Button size="sm" variant="secondary" className="h-7 shrink-0 gap-1.5 text-xs" onClick={() => setOpen(true)}>
            <Send className="h-3.5 w-3.5" />
            <FormattedMessage id="task.detail.dispatch" defaultMessage="Dispatch" />
          </Button>
        )}
      </div>
      {open && task && (
        // Board tasks here are this machine's, whichever machine the conversation runs on.
        <ChatApiProvider nodeId={undefined}>
          <DispatchTaskDialog
            task={task}
            agents={agents}
            onClose={() => setOpen(false)}
            onDispatched={() => void queryClient.invalidateQueries({ queryKey: taskKeys.detail(taskId) })}
          />
        </ChatApiProvider>
      )}
    </Trace>
  )
}
