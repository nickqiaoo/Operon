import { useIntl } from 'react-intl'
import type { CanvasTemplateNodeData } from '@/types/canvas-workflow'
import { Field, TextAreaField, useVariablesHint } from './fields'

export function TemplatePanel({
  nodeData,
  onUpdate,
}: {
  nodeData: CanvasTemplateNodeData
  onUpdate: (updates: Partial<CanvasTemplateNodeData>) => void
}) {
  const intl = useIntl()
  const variables = useVariablesHint()
  return (
    <Field
      label={intl.formatMessage({ id: 'canvas.panel.template', defaultMessage: 'Template' })}
      hint={intl.formatMessage(
        {
          id: 'canvas.panel.templateHint',
          defaultMessage: '{variables} Filters: | tojson, | lines. Skipped nodes are undefined: {example}.',
        },
        { variables, example: '{{ a or b }}' },
      )}
    >
      <TextAreaField
        value={nodeData.template || ''}
        onChange={(template) => onUpdate({ template })}
        placeholder={'Summary:\n{{ review }}\n\nTests:\n{{ tests }}'}
        minHeight="min-h-[160px]"
      />
    </Field>
  )
}
