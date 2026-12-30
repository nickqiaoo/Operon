import { FormattedMessage, useIntl } from 'react-intl'
import type { CanvasApprovalNodeData } from '@/types/canvas-workflow'
import { Field, NumberField, TextAreaField, useVariablesHint } from './fields'

export function ApprovalPanel({
  nodeData,
  onUpdate,
}: {
  nodeData: CanvasApprovalNodeData
  onUpdate: (updates: Partial<CanvasApprovalNodeData>) => void
}) {
  const intl = useIntl()
  const variables = useVariablesHint()
  return (
    <div className="space-y-4">
      <Field
        label={intl.formatMessage({ id: 'canvas.panel.request', defaultMessage: 'Request' })}
        hint={intl.formatMessage(
          {
            id: 'canvas.panel.approvalRequestHint',
            defaultMessage: 'Shown in the inbox and on the results panel, where you approve or reject. {variables}',
          },
          { variables },
        )}
      >
        <TextAreaField
          value={nodeData.message || ''}
          onChange={(message) => onUpdate({ message })}
          placeholder={'Deploy {{ version }} to production?\n\nChanges:\n{{ summary }}'}
          minHeight="min-h-[120px]"
        />
      </Field>
      <Field
        label={intl.formatMessage({ id: 'canvas.panel.timeout', defaultMessage: 'Timeout (ms)' })}
        hint={intl.formatMessage({
          id: 'canvas.panel.approvalTimeoutHint',
          defaultMessage: 'Optional. Without it the run waits until the app restarts.',
        })}
      >
        <NumberField
          value={nodeData.timeoutMs}
          onChange={(timeoutMs) => onUpdate({ timeoutMs })}
          placeholder="no timeout"
        />
      </Field>
      <p className="text-[10px] text-muted-foreground">
        <FormattedMessage
          id="canvas.panel.approvalHint"
          defaultMessage="Approve passes the run on; reject fails this node and skips everything after it. A restart while waiting loses the run."
        />
      </p>
    </div>
  )
}
