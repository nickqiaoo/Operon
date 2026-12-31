import type { ChatStorageAdapter } from '../../storage/interface.js'

export type ChatHistoryStorage = Pick<
  ChatStorageAdapter,
  'createChat' | 'listReviewChats' | 'getChatMessages' | 'getChatMeta'
>
