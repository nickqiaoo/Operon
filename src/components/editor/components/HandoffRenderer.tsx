import { useState } from 'react'
import { ArrowLeftRight } from 'lucide-react'
import { FormattedMessage } from 'react-intl'
import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceDescription,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from '@/components/ui/trace'
import { toolNameOf } from './TaskCreatedRenderer'
import type { ToolPartLike } from './toolName'

/** The step the server puts in front of a chat's first turn on a new agent (`operon_handoff`). */
export const HANDOFF_TOOL = 'operon_handoff'

export interface HandoffStep {
  /** The previous agent's name. */
  from: string
  /** The note it wrote, once it has. */
  note?: string
  /** No note came back: the new agent started from the recent conversation. */
  fallback: boolean
  running: boolean
}

function record(value: unknown): Record<string, unknown> | undefined {
  if (typeof value === 'string') {
    try {
      return record(JSON.parse(value))
    } catch {
      return undefined
    }
  }
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : undefined
}

export function handoffStep(toolPart: ToolPartLike): HandoffStep | null {
  if (toolNameOf(toolPart) !== HANDOFF_TOOL) return null
  const part = toolPart as { input?: unknown; output?: unknown; state?: string }
  const output = record(part.output)
  const from = output?.from ?? record(part.input)?.from
  const note = typeof output?.note === 'string' ? output.note : undefined
  return {
    from: typeof from === 'string' ? from : '',
    note,
    fallback: output?.fallback === true,
    running: !output,
  }
}

/**
 * "Handoff from Claude Code": the previous agent writing its note, then the note
 * itself, folded. When it wrote none, the line says what the new agent started
 * from instead.
 */
export function HandoffRenderer({ step }: { step: HandoffStep }) {
  const [open, setOpen] = useState(false)
  const title = (
    <TraceTitle>
      <FormattedMessage id="editor.handoff.title" defaultMessage="Handoff from {agent}" values={{ agent: step.from }} />
    </TraceTitle>
  )

  if (step.running || !step.note) {
    return (
      <Trace>
        <div>
          <TraceLine status={step.running ? 'running' : undefined}>
            <TraceIcon>
              <ArrowLeftRight />
            </TraceIcon>
            {title}
            <TraceDescription className="min-w-0 shrink truncate">
              {step.running ? (
                <FormattedMessage id="editor.handoff.writing" defaultMessage="Writing a handoff note" />
              ) : (
                <FormattedMessage
                  id="editor.handoff.fallback"
                  defaultMessage="No note, continued from recent messages"
                />
              )}
            </TraceDescription>
          </TraceLine>
        </div>
      </Trace>
    )
  }

  return (
    <Trace>
      <TraceCollapsible open={open} onOpenChange={setOpen}>
        <TraceCollapsibleTrigger>
          <TraceLine>
            <TraceIcon>
              <ArrowLeftRight />
            </TraceIcon>
            {title}
          </TraceLine>
        </TraceCollapsibleTrigger>
        <TraceCollapsibleContent className="whitespace-pre-wrap text-sm">{step.note}</TraceCollapsibleContent>
      </TraceCollapsible>
    </Trace>
  )
}
