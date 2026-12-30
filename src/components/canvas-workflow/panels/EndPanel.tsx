import { FormattedMessage } from 'react-intl'
import type { CanvasEndNodeData } from '@/types/canvas-workflow'
import { useVariablesHint, labelClass } from './fields'
import { KeyValueList } from './KeyValueList'

export function EndPanel({
  nodeData,
  onUpdate,
}: {
  nodeData: CanvasEndNodeData
  onUpdate: (updates: Partial<CanvasEndNodeData>) => void
}) {
  const variables = useVariablesHint()
  return (
    <div className="space-y-1.5">
      <label className={labelClass}>
        <FormattedMessage id="canvas.panel.outputs" defaultMessage="Outputs" />
      </label>
      <KeyValueList
        entries={nodeData.outputs ?? []}
        onChange={(outputs) => onUpdate({ outputs })}
        keyPlaceholder="key"
        valuePlaceholder="{{ summary }}"
        addLabel="Add output"
      />
      <p className="text-[10px] text-muted-foreground">
        <FormattedMessage
          id="canvas.panel.outputsHint"
          defaultMessage="These become the run's outputs, which a parent workflow receives when it calls this one. {variables}"
          values={{ variables }}
        />
      </p>
    </div>
  )
}
