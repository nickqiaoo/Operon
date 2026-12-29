import { createContext, useContext } from 'react';
import type { FileUIPart } from 'ai';
import { createStore, useStore, type StoreApi } from 'zustand';
import type { MobileFilePreview } from '@/components/mobile/MobileFilePreviewSheet';
import type { LiveSteerItem } from '../components/steer-message';
import type { SlashCommandItem } from '../hooks/useModelManagement';

/**
 * What one open conversation keeps for itself while it is on screen. Each
 * mounted panel has its own copy (see `ChatSession`), so two chats side by side
 * never share it, and a part of the panel re-renders only when the field it
 * reads changes. The messages are not here: `useChat` owns those.
 */
export interface ChatSessionState {
  /** Follow-ups sent into the running turn that the agent has not read yet. */
  steers: readonly LiveSteerItem[];
  /** Files of the follow-ups sent this session, by message id (their saved rows arrive later). */
  sentSteerFiles: ReadonlyMap<string, readonly FileUIPart[]>;
  /** Answers given to the agent's questions, by question. */
  questionAnswers: Readonly<Record<string, string>>;

  /** Skill chosen in the Session panel, on its way to the composer as a chip. */
  pendingSkill: SlashCommandItem | null;
  /** The composer's agent or environment is being changed: no sending until it settles. */
  changingEnvironment: boolean;

  /** A compaction asked for here (`/compact`), and what it did. */
  compacting: boolean;
  compactResult: { originalMessageCount?: number; newMessageCount?: number } | null;
  /** The compaction notice put away by hand, as the JSON of what it announced. */
  dismissedCompaction: string | null;

  /** A new chat is being saved so that a voice call can start in it. */
  bindingVoice: boolean;
  /** Where the voice orb is drawn: above the end of the transcript. */
  voiceHost: HTMLDivElement | null;
  /** Bumped when a call saved messages, to read them back. */
  voiceRevision: number;

  /** Phone: the file open over the chat, and the turn whose changes are. */
  mobilePreview: MobileFilePreview | null;
  mobileReviewTurn: string | null;
}

export type ChatSessionStore = StoreApi<ChatSessionState>;

export const createChatSessionStore = (): ChatSessionStore =>
  createStore<ChatSessionState>(() => ({
    steers: [],
    sentSteerFiles: new Map(),
    questionAnswers: {},
    pendingSkill: null,
    changingEnvironment: false,
    compacting: false,
    compactResult: null,
    dismissedCompaction: null,
    bindingVoice: false,
    voiceHost: null,
    voiceRevision: 0,
    mobilePreview: null,
    mobileReviewTurn: null,
  }));

export const ChatSessionContext = createContext<ChatSessionStore | null>(null);

/** The store itself, for callbacks that read or write without re-rendering. */
export function useChatSessionStore(): ChatSessionStore {
  const store = useContext(ChatSessionContext);
  if (!store) throw new Error('useChatSessionStore must be used inside a chat panel.');
  return store;
}

/** One field (or something derived from it) of this conversation's state. */
export function useChatSession<T>(selector: (state: ChatSessionState) => T): T {
  return useStore(useChatSessionStore(), selector);
}
