// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { IntlProvider } from 'react-intl';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ChatApiProvider } from '@/lib/chat-api-context';
import { useChatRunningStore } from '@/stores/chat-running-store';
import { useChatPendingInputStore } from '@/stores/chat-pending-input-store';
import { ChatWaitingIndicator } from './ChatWaitingIndicator';
import { runningTurnStartedAt } from './turn-duration';

const chat = { chatId: 42 };
const runs = useChatRunningStore.getState();
const pending = useChatPendingInputStore.getState();
let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers();
  host = document.createElement('div');
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  runs.sync('local', []);
  runs.sync('remote', []);
  pending.sync('local', []);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function show({ active = true, nodeId, replyStartedAt }: { active?: boolean; nodeId?: string; replyStartedAt?: number } = {}) {
  act(() => root.render(
    <IntlProvider locale="en">
      <ChatApiProvider nodeId={nodeId}>
        <ChatWaitingIndicator active={active} chatId={chat.chatId} replyStartedAt={replyStartedAt} />
      </ChatApiProvider>
    </IntlProvider>,
  ));
}

it('shows the running turn immediately on entry and again after leaving and reopening the chat', () => {
  runs.sync('local', [{ ...chat, startedAt: Date.now() - 131_000 }]);
  show();
  expect(host.textContent).toContain('2m 11s');
  act(() => { vi.advanceTimersByTime(1000); });
  expect(host.textContent).toContain('2m 12s');
  act(() => root.render(null));
  act(() => { vi.advanceTimersByTime(60_000); });
  show();
  expect(host.textContent).toContain('3m 12s');
});

it('uses the streaming reply until the status snapshot for this machine arrives', () => {
  runs.set(chat, true, { startedAt: Date.now() - 500_000 });
  const reply = { role: 'assistant' as const, id: 'a', parts: [], metadata: { turnStartedAt: Date.now() - 18_000 } };
  show({ nodeId: 'remote', replyStartedAt: runningTurnStartedAt(reply) });
  expect(host.textContent).toContain('18s');
  act(() => runs.sync('remote', [{ ...chat, startedAt: Date.now() - 21_000 }]));
  expect(host.textContent).toContain('21s');
  expect(runningTurnStartedAt({ ...reply, role: 'user' })).toBeUndefined();
  expect(runningTurnStartedAt({ ...reply, metadata: { ...reply.metadata, turnEndedAt: Date.now() } })).toBeUndefined();
});

it('includes an approval wait and resets for the next turn', () => {
  runs.set(chat, true, { startedAt: Date.now() - 50_000 });
  show();
  act(() => pending.set(chat, [{ approvalId: 'a', toolName: 'Write', requestedAt: Date.now(), userFacing: true }]));
  expect(host.textContent).toBe('Waiting for your input');
  act(() => { vi.advanceTimersByTime(20_000); });
  act(() => pending.set(chat, []));
  expect(host.textContent).toContain('1m 10s');
  act(() => runs.set(chat, true, { startedAt: Date.now() - 3000 }));
  expect(host.textContent).toBe('Working3s');
  show({ active: false });
  act(() => runs.set(chat, false));
  show();
  expect(host.textContent).toBe('Working0s');
  act(() => { vi.advanceTimersByTime(2000); });
  expect(host.textContent).toBe('Working2s');
});
