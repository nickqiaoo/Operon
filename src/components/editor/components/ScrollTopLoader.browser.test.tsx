import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, test, vi } from 'vitest';
import { useChatDisplayStore } from '@/stores/chat-display-store';
import type { HistoryPageResult } from '../hooks/useChatHistory';
import { ScrollTopLoader } from './ScrollTopLoader';

const viewport = document.createElement('div');
const content = document.createElement('div');
const scrollRef = { current: viewport };
vi.mock('@/components/ai-elements/conversation', () => ({
  useConversationScroll: () => ({ scrollRef }),
}));

const load = vi.fn(async (_limit?: number): Promise<HistoryPageResult> => 'loaded');
let root: ReturnType<typeof createRoot>;
let host: HTMLDivElement;

function mount(top: number, height = 2400) {
  useChatDisplayStore.setState({ conciseMode: true });
  viewport.style.cssText = 'height: 400px; overflow: auto';
  content.style.height = height + 'px';
  viewport.replaceChildren(content);
  document.body.append(viewport);
  viewport.scrollTop = top;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
}

async function page(count: number, hasMore = true, loadingMore = false) {
  await act(async () => root.render(
    <ScrollTopLoader mobile hasMore={hasMore} loadingMore={loadingMore} messageCount={count} oldestId={String(count)} onLoadMore={load} />
  ));
  await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
}

afterEach(async () => {
  await act(async () => root.unmount());
  viewport.remove();
  host.remove();
  vi.useRealTimers();
  load.mockReset();
  load.mockImplementation(async () => 'loaded');
  useChatDisplayStore.setState({ conciseMode: false });
});

test('grows batches through a long fold, then stops once three screens are available', async () => {
  mount(2000);
  await page(10);
  expect(load).not.toHaveBeenCalled();
  viewport.scrollTop = 1000;
  await page(10);
  expect(load).toHaveBeenLastCalledWith(10);
  load.mockClear();
  // Each page only changes the count in the same summary.
  await page(20);
  await page(40);
  await page(80);
  await page(144);
  expect(load.mock.calls).toEqual([[20], [40], [64], [64]]);
  content.style.height = '3000px';
  viewport.scrollTop = 1600;
  await page(208);
  expect(load).toHaveBeenCalledTimes(4);
});

test('uses the latest visible height gain to reduce the next batch', async () => {
  mount(0, 600);
  await page(10);
  expect(load).toHaveBeenLastCalledWith(20);
  // 20 more messages add 800px, leaving 500px of the 1200px buffer to fill.
  content.style.height = '1400px';
  viewport.scrollTop = 700;
  await page(30);
  expect(load).toHaveBeenLastCalledWith(13);
  load.mockClear();
  await page(43, false);
  expect(load).not.toHaveBeenCalled();
});

test('keeps filling a short transcript until there is no older page', async () => {
  mount(0, 180);
  await page(10);
  expect(load).toHaveBeenLastCalledWith(20);
  load.mockClear();
  await page(30, false);
  expect(load).not.toHaveBeenCalled();
});

test('prefetches before the first gesture when folds leave less than three screens above the live end', async () => {
  mount(200, 600);
  await page(10);
  expect(load.mock.calls).toEqual([[17]]);
  content.style.height = '1700px';
  viewport.scrollTop = 1300;
  await page(27);
  expect(load).toHaveBeenCalledTimes(1);
});

test('waits longer after each failed page instead of retrying on every scroll', async () => {
  load.mockImplementation(async () => 'failed');
  mount(0, 600);
  await page(10);
  expect(load).toHaveBeenCalledTimes(1);
  // Scrolling inside the wait sends nothing more.
  viewport.scrollTop = 10;
  viewport.dispatchEvent(new Event('scroll'));
  viewport.scrollTop = 0;
  viewport.dispatchEvent(new Event('scroll'));
  await page(10);
  expect(load).toHaveBeenCalledTimes(1);
  // The first wait is a second; then it retries by itself, and waits two.
  await act(() => new Promise((resolve) => setTimeout(resolve, 1_100)));
  expect(load).toHaveBeenCalledTimes(2);
  await act(() => new Promise((resolve) => setTimeout(resolve, 1_100)));
  expect(load).toHaveBeenCalledTimes(2);
  // Once a page comes in, the next one is asked for straight away.
  load.mockImplementation(async () => 'loaded');
  await act(() => new Promise((resolve) => setTimeout(resolve, 1_000)));
  expect(load).toHaveBeenCalledTimes(3);
});

test('asks again at once when the request was skipped rather than failed', async () => {
  load.mockImplementationOnce(async () => 'skipped');
  mount(0, 600);
  await page(10);
  viewport.dispatchEvent(new Event('scroll'));
  await page(10);
  expect(load).toHaveBeenCalledTimes(2);
});

test('shows a spinner at the top only while a page is loading near it', async () => {
  mount(0, 2400);
  await page(10, true, true);
  expect(host.querySelector('[data-testid="history-loading"]')).not.toBeNull();
  viewport.scrollTop = 1500;
  await act(async () => viewport.dispatchEvent(new Event('scroll')));
  expect(host.querySelector('[data-testid="history-loading"]')).toBeNull();
  viewport.scrollTop = 0;
  await act(async () => viewport.dispatchEvent(new Event('scroll')));
  await page(10, true, false);
  expect(host.querySelector('[data-testid="history-loading"]')).toBeNull();
});
