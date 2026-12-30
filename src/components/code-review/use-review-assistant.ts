import { useIntl } from 'react-intl'
import { toast } from 'sonner'
import type { ReviewChat } from '@shared/code-review'
import { chatTabId } from '@/lib/chat-ref'
import { useOpenReviewChat, useReviewChats } from '@/lib/code-review-queries'
import { lastChatProvider } from '@/lib/new-chat'
import { useProviders } from '@/lib/provider-queries'
import { useCodeReviewStore } from '@/stores/code-review-store'
import { useAppComposer } from '@/stores/mcp-app-context'

/** Puts a message into the conversation; the panel sends it once it is ready to. */
export const say = (chatId: number, text: string) =>
  useAppComposer.setState((s) => ({ messages: { ...s.messages, [chatTabId({ chatId })]: { text, send: true } } }))

/** The pull request's conversation with an agent, made when it is first needed. */
export function useReviewAssistant(url: string, title: string) {
  const intl = useIntl()
  const chats = useReviewChats()
  const providers = useProviders()
  const { mutateAsync, isPending } = useOpenReviewChat()
  const chat = chats.data?.find((c) => c.url === url)
  const available = providers.data?.filter((p) => p.available) ?? []

  /** With no `providerId`, the agent last used. `fresh` puts the conversation there is away. */
  const start = async (options?: { providerId?: string; fresh?: boolean }): Promise<ReviewChat | undefined> => {
    if (chat && !options?.fresh) return chat
    const last = lastChatProvider()
    const fallback = available.find((p) => p.id === last)?.id ?? available[0]?.id
    const providerId = options?.providerId ?? chat?.providerId ?? fallback
    if (!providerId) return undefined
    return mutateAsync({ url, title, providerId, ...(chat && { replace: chat.chatId }) }).catch((error: Error) => {
      toast.error(
        error.message ||
          intl.formatMessage({
            id: 'codeReview.assistant.failed',
            defaultMessage: 'Could not start the conversation',
          }),
      )
      return undefined
    })
  }
  return {
    chat,
    available,
    start,
    ready: chats.isSuccess && providers.isSuccess,
    failed: chats.isError || providers.isError,
    retry: () => Promise.all([chats.refetch(), providers.refetch()]),
    starting: isPending,
    ask: async (text: string) => {
      const { assistant, setAssistant } = useCodeReviewStore.getState()
      if (assistant === 'closed') setAssistant('floating')
      const target = await start()
      if (target) say(target.chatId, text)
    },
  }
}

export type ReviewAssistantModel = ReturnType<typeof useReviewAssistant>
