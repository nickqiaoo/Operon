import { useIntl } from "react-intl"
import { CREATABLE_NODE_TYPES, NODE_TYPES, type CreatableNodeType } from "./node-registry"

interface NodePaletteProps {
  onAddNode: (type: CreatableNodeType) => void
}

export function NodePalette({ onAddNode }: NodePaletteProps) {
  const intl = useIntl()

  return (
    <div>
      {CREATABLE_NODE_TYPES.map((type) => {
        const meta = NODE_TYPES[type]
        const Icon = meta.icon
        if (!meta.paletteLabel) return null
        return (
          <button
            type="button"
            key={type}
            className="flex h-8 w-full items-center justify-start gap-2 rounded-lg px-2 text-left text-sm whitespace-nowrap text-muted-foreground transition-colors hover:bg-row-hover hover:text-foreground"
            onClick={() => onAddNode(type)}
          >
            <Icon className="h-4 w-4" />
            <span>{intl.formatMessage(meta.paletteLabel)}</span>
          </button>
        )
      })}
    </div>
  )
}
