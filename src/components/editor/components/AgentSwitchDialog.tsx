import { FormattedMessage } from 'react-intl'
import { Loader2 } from 'lucide-react'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import type { DynamicModel } from '../hooks/useModelManagement'

/**
 * Moving a chat to another agent is not a model change: the new agent starts
 * a session of its own and knows only what the previous one writes in its
 * handoff note. Effort and permission mode go back to the new agent's
 * defaults. Worth one confirmation, since it cannot be taken back in place.
 */
export function AgentSwitchDialog({
  target,
  from,
  saving,
  onCancel,
  onConfirm,
}: {
  target: DynamicModel | null
  /** The current agent's name. */
  from: string
  saving: boolean
  onCancel: () => void
  onConfirm: () => void
}) {
  const to = target?.group ?? ''
  return (
    <Dialog
      open={target !== null}
      onOpenChange={(open) => {
        if (!open && !saving) onCancel()
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            <FormattedMessage
              id="editor.agentSwitch.title"
              defaultMessage="Move this chat to {agent}?"
              values={{ agent: to }}
            />
          </DialogTitle>
          <DialogDescription>
            <FormattedMessage
              id="editor.agentSwitch.desc"
              defaultMessage="On your next message, {agent} starts a new session using {model}. It uses a handoff note from {from} or recent messages if the note is unavailable. Effort and permission mode reset to the new agent's defaults."
              values={{ from, agent: to, model: target?.label ?? '' }}
            />
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button size="sm" variant="ghost" className="h-8" onClick={onCancel} disabled={saving}>
            <FormattedMessage id="common.cancel" defaultMessage="Cancel" />
          </Button>
          <Button size="sm" variant="secondary" className="h-8 gap-1.5" onClick={onConfirm} disabled={saving}>
            {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            <FormattedMessage id="editor.agentSwitch.confirm" defaultMessage="Move to {agent}" values={{ agent: to }} />
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
