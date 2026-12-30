import { useEffect, type RefObject } from 'react'
import { forgetReadingPosition, type ConversationScrollHandle } from '@/components/ai-elements/conversation'
import { useNavigationStore } from '@/stores/navigation-store'
import type { ChatIdentity } from './useChatIdentity'

/** Scrolls to where another page asked to be taken: an approval to answer, or the latest message. */
export function useRequestedPosition({
  chat,
  rootRef,
  scrollRef,
  positionKey,
  visible,
  historyLoaded,
}: {
  chat: ChatIdentity
  rootRef: RefObject<HTMLElement | null>
  scrollRef: RefObject<ConversationScrollHandle | null>
  positionKey: string | undefined
  visible: boolean
  historyLoaded: boolean
}) {
  const { dbChatId, nodeId, coordinatorTitle } = chat

  const review = useNavigationStore((s) =>
    s.botReview?.chatId === dbChatId && s.botReview?.nodeId === nodeId ? s.botReview : undefined,
  )
  useEffect(() => {
    const root = rootRef.current
    if (!review || !visible || !historyLoaded || !root) return
    // The live approval can arrive after history when attaching to a running worker.
    const reveal = () => {
      const card = Array.from(root.querySelectorAll<HTMLElement>('[data-approval-id]')).find(
        (node) => node.dataset.approvalId === review.approvalId,
      )
      if (!card) return false
      card.scrollIntoView({ block: 'center', behavior: 'instant' })
      useNavigationStore.setState({ botReview: undefined })
      return true
    }
    if (reveal()) return
    scrollRef.current?.scrollToEnd({ behavior: 'instant' })
    const observer = new MutationObserver(() => {
      if (reveal()) observer.disconnect()
    })
    observer.observe(root, { childList: true, subtree: true })
    const timeout = setTimeout(() => useNavigationStore.setState({ botReview: undefined }), 5000)
    return () => {
      observer.disconnect()
      clearTimeout(timeout)
    }
  }, [review, visible, historyLoaded, rootRef, scrollRef])

  // A Bot's or Project's main chat. A review's assistant is titled too, but its
  // page is neither, so it never matches a request for one.
  const isHomeChat = coordinatorTitle != null
  const latestRequested = useNavigationStore(
    ({ latestChatRequest, main }) =>
      latestChatRequest != null && (latestChatRequest === dbChatId || (isHomeChat && latestChatRequest === main)),
  )
  useEffect(() => {
    if (!latestRequested || !visible) return
    // Before the history is in: its messages can render after `historyLoaded`,
    // and would restore the old position over the scroll below.
    forgetReadingPosition(positionKey)
    if (!historyLoaded) return
    scrollRef.current?.scrollToEnd({ behavior: 'instant' })
    useNavigationStore.getState().clearChatLatestRequest()
  }, [latestRequested, visible, historyLoaded, positionKey, scrollRef])
}
