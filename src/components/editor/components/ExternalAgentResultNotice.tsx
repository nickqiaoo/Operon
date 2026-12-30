import { ArrowUpRight } from 'lucide-react'
import { FormattedMessage, useIntl } from 'react-intl'
import { codingAgentName } from '@/components/assistant/CodingAgentCard'
import { CodeBlock, CodeBlockContent } from '@/components/ui/code-block'
import { IconButton } from '@/components/ui/icon-button'
import { MarkdownRenderer } from '@/components/ui/markdown-renderer'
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
import { useChatNodeId } from '@/lib/chat-api-context'
import { chatTabId } from '@/lib/chat-ref'
import { externalAgentKey, useExternalAgentsStore } from '@/stores/external-agents-store'
import { useOpenAgentChat } from './ExternalAgentRenderer'
import type { ExternalAgentResult } from './external-agent-result'
import { ProviderIcon } from './ModelSelectorPanel'

/**
 * An external agent's answer, where the agent that dispatched it read it mid-turn. It is
 * user-role text on the wire, but nobody typed it: one step line saying who came back, which
 * opens onto the answer, with the message the model was given one level further in.
 */
export function ExternalAgentResultList({ results }: { results: readonly ExternalAgentResult[] }) {
  return (
    <Trace className="mt-1">
      {results.map((result, index) => (
        <ResultRow key={index} result={result} />
      ))}
    </Trace>
  )
}

function ResultRow({ result }: { result: ExternalAgentResult }) {
  const intl = useIntl()
  const nodeId = useChatNodeId()
  const live = useExternalAgentsStore((state) =>
    result.agentId ? state.agents.get(externalAgentKey(nodeId, result.agentId)) : undefined,
  )
  // The message names another machine by its label, not its id, so a conversation there can
  // only be opened while that agent is still listed.
  const chatNodeId = live?.remote?.nodeId ?? nodeId
  const chatId = live?.childChatId ?? (result.machine ? undefined : result.chatId)
  const open = useOpenAgentChat({
    live,
    nodeId: chatNodeId,
    tabId: chatId ? chatTabId({ nodeId: chatNodeId, chatId }) : undefined,
    description: result.description,
    providerId: result.agentType,
    dbChatId: result.chatId,
  })
  const agent = codingAgentName(result.agentType)
  const failed = result.status === 'failed'

  return (
    <TraceCollapsible data-testid="external-agent-result">
      <div className="flex min-w-0 items-center gap-1">
        <TraceCollapsibleTrigger>
          <TraceLine status={failed ? 'error' : undefined}>
            <TraceIcon>
              <ProviderIcon id={result.agentType} size={16} />
            </TraceIcon>
            <TraceTitle title={result.description || undefined}>{result.description || agent}</TraceTitle>
            <TraceDescription className={failed ? 'text-status-error' : undefined}>
              {result.status === 'completed' ? (
                <FormattedMessage id="editor.external.replied" defaultMessage="{agent} replied" values={{ agent }} />
              ) : failed ? (
                <FormattedMessage id="editor.external.failed" defaultMessage="{agent} failed" values={{ agent }} />
              ) : (
                <FormattedMessage id="editor.external.stopped" defaultMessage="{agent} stopped" values={{ agent }} />
              )}
            </TraceDescription>
          </TraceLine>
        </TraceCollapsibleTrigger>
        {open && (
          <IconButton
            label={intl.formatMessage({ id: 'assistant.coding.openConversation', defaultMessage: 'Open conversation' })}
            onClick={open}
          >
            <ArrowUpRight className="size-3.5" />
          </IconButton>
        )}
      </div>
      <TraceCollapsibleContent className="space-y-2">
        {result.result && <MarkdownRenderer content={result.result} className="text-sm text-foreground" />}
        <TraceCollapsible>
          <TraceCollapsibleTrigger className="text-xs">
            <FormattedMessage id="editor.external.originalMessage" defaultMessage="Original message" />
          </TraceCollapsibleTrigger>
          <TraceCollapsibleContent>
            <CodeBlock size="sm">
              <CodeBlockContent wrap className="max-h-64">
                {result.raw}
              </CodeBlockContent>
            </CodeBlock>
          </TraceCollapsibleContent>
        </TraceCollapsible>
      </TraceCollapsibleContent>
    </TraceCollapsible>
  )
}
