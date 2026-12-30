import { BellDot, ChevronRight } from 'lucide-react'
import { inputLabel, reviewBotInput, type BotInput } from '@/lib/bot-input'
import { FormattedMessage } from 'react-intl'

export function BotInputBar({ inputs }: { inputs: BotInput[] }) {
  if (!inputs.length) return null
  return (
    <div
      className="mb-2 max-h-36 overflow-y-auto rounded-xl bg-status-warn/[0.07] ring-1 ring-inset ring-status-warn/15"
      data-testid="bot-input-bar"
    >
      {inputs.map((input) => (
        <button
          key={input.chatId + ':' + input.approvalId}
          type="button"
          onClick={() => reviewBotInput(input)}
          className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-sm hover:bg-status-warn/10 focus-visible:outline-ring"
        >
          <BellDot className="size-4 shrink-0 text-status-warn" />
          <span className="min-w-0 flex-1">
            <span className="block font-medium">{inputLabel(input)}</span>
            <span className="block truncate text-xs text-muted-foreground">
              {input.bot.threadTitle || input.bot.name} · {input.toolName}
            </span>
          </span>
          <span className="inline-flex items-center gap-0.5 text-xs font-medium text-status-warn">
            <FormattedMessage id="focus.reviewApproval" defaultMessage="Review" /> <ChevronRight className="size-3.5" />
          </span>
        </button>
      ))}
    </div>
  )
}
