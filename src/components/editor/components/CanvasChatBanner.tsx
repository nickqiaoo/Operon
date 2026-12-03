import { FormattedMessage } from 'react-intl'
import { LayoutDashboard } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useNavigationStore } from '@/stores/navigation-store'
import { queryClient } from "@/lib/query-client"
import { canvasRunQuery } from "@/lib/canvas-workflow-queries"
import { parseCanvasChatId } from '@/lib/canvas-utils'

interface CanvasChatBannerProps {
  chatId: string
}

export function CanvasChatBanner({ chatId }: CanvasChatBannerProps) {
  const canvasInfo = parseCanvasChatId(chatId)

  if (!canvasInfo) return null

  return (
    <div className="mx-4 mt-2 space-y-1">
      <div className="px-3 py-2 rounded-lg bg-brand-muted border border-brand/10 flex items-center justify-between">
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <LayoutDashboard className="h-3.5 w-3.5 text-brand" />
          <span><FormattedMessage id="editor.canvas.fromNode" defaultMessage="This conversation is from a workflow node." /></span>
        </div>
        <Button
          variant="ghost"
          size="sm"
          className="text-brand hover:text-brand hover:bg-brand-muted"
          onClick={async () => {
            const nav = useNavigationStore.getState()
            nav.closePage('settings')
            const destination = { kind: 'canvas' } as const
            nav.showMain(destination)
            const run = await queryClient.fetchQuery(canvasRunQuery(canvasInfo.runId)).catch(() => null)
            if (run && useNavigationStore.getState().main === destination) nav.selectWorkflow(run.workflowId)
          }}
        >
          <FormattedMessage id="editor.canvas.viewInWorkflow" defaultMessage="View in Workflow" />
        </Button>
      </div>
      <div className="text-xs text-muted-foreground/60 px-3">
        <FormattedMessage id="editor.canvas.continueHint" defaultMessage="You can continue the conversation here. Changes will not affect the workflow execution." />
      </div>
    </div>
  )
}
