import { useAppShellStore } from '@/stores/app-shell-store'
import { useReviewTurnStore } from '@/stores/review-turn-store'
import { useTabsStore } from '@/stores/tabs-store'
import type { SnapshotSource } from '@/components/app-shell/tabs/types'

export function openTurnReview(
  rootPath: string,
  chatId: number,
  messageUid: string,
  title: string,
  followLatest = false,
  linkId?: string,
) {
  useReviewTurnStore.getState().setTurnChat(rootPath, chatId, messageUid, followLatest, linkId)
  useTabsStore.getState().openTab('right', {
    tabId: `review:${rootPath}`,
    title,
    isClosable: true,
    payload: { type: 'review', rootPath },
  })
  useAppShellStore.getState().setRightPanelOpen(true)
}

// A PR or remote thread has no local Git checkout to operate on. Reuse a
// single Review tab for these snapshots without replacing a live Git review.
export function openSnapshotReview(source: SnapshotSource, title: string) {
  const tabId = 'review:delivery'
  useTabsStore.getState().replaceTab('right', tabId, {
    tabId,
    title,
    isClosable: true,
    payload: { type: 'review', source },
  })
  useAppShellStore.getState().setRightPanelOpen(true)
}
