import { useMemo } from 'react'
import { FormattedMessage, useIntl } from 'react-intl'
import { Loader2 } from 'lucide-react'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { useCanvasWorkflows } from '@/lib/canvas-workflow-queries'
import type { CanvasSubWorkflowNodeData } from '@/types/canvas-workflow'
import { useVariablesHint, labelClass, selectTriggerClass } from './fields'
import { KeyValueList } from './KeyValueList'

export function SubWorkflowPanel({
  nodeData,
  currentWorkflowId,
  onUpdate,
}: {
  nodeData: CanvasSubWorkflowNodeData
  currentWorkflowId?: number
  onUpdate: (updates: Partial<CanvasSubWorkflowNodeData>) => void
}) {
  const intl = useIntl()
  const variables = useVariablesHint()
  // The library list the canvas page already holds; null while it first loads.
  const { workflows: all, isPending } = useCanvasWorkflows()
  const workflows = useMemo(
    () => (isPending ? null : all.filter((w) => w.id !== currentWorkflowId)),
    [isPending, all, currentWorkflowId],
  )

  const select = (value: string) => {
    const id = Number(value)
    const picked = workflows?.find((w) => w.id === id)
    onUpdate({ workflowId: id, workflowName: picked?.name })
  }

  return (
    <div className="space-y-4">
      <div className="space-y-1.5">
        <label className={labelClass}>
          <FormattedMessage id="cronjob.editor.workflowLabel" defaultMessage="Workflow" />
        </label>
        {workflows === null ? (
          <div className="flex items-center gap-2 text-muted-foreground text-sm">
            <Loader2 className="h-4 w-4 animate-spin" />{' '}
            <FormattedMessage id="common.loading" defaultMessage="Loading…" />
          </div>
        ) : (
          <Select value={nodeData.workflowId ? String(nodeData.workflowId) : ''} onValueChange={select}>
            <SelectTrigger className={selectTriggerClass}>
              <SelectValue
                placeholder={intl.formatMessage({
                  id: 'canvas.panel.selectWorkflow',
                  defaultMessage: 'Select a workflow',
                })}
              />
            </SelectTrigger>
            <SelectContent>
              {workflows.map((w) => (
                <SelectItem key={w.id} value={String(w.id)}>
                  {w.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
        <p className="text-[10px] text-muted-foreground">
          <FormattedMessage
            id="canvas.panel.childOutputs"
            defaultMessage="The child's End node outputs become this node's output: {example}."
            values={{ example: '{{ call.summary }}' }}
          />
        </p>
      </div>

      <div className="space-y-1.5">
        <label className={labelClass}>
          <FormattedMessage id="canvas.panel.childVariables" defaultMessage="Variables for the child" />
        </label>
        <KeyValueList
          entries={nodeData.inputs ?? []}
          onChange={(inputs) => onUpdate({ inputs })}
          keyPlaceholder="name"
          valuePlaceholder="{{ item }}"
          addLabel="Add variable"
        />
        <p className="text-[10px] text-muted-foreground">
          <FormattedMessage
            id="canvas.panel.childVariablesHint"
            defaultMessage="Inside the child workflow these are plain variables: a row named {name} is {example} there. {variables}"
            values={{ name: <code>file</code>, example: '{{ file }}', variables }}
          />
        </p>
      </div>
    </div>
  )
}
