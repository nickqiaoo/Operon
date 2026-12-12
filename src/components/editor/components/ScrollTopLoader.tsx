import { useEffect, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { useConversationScroll } from '@/components/ai-elements/conversation';
import { nativeTopBarTakesSpace } from '@/lib/native';
import { cn } from '@/lib/utils';
import { useChatDisplayStore } from '@/stores/chat-display-store';
import type { HistoryPageResult } from '../hooks/useChatHistory';

/** Wait after a failed page; doubles with each failure in a row, up to the max. */
const RETRY_BASE_MS = 1_000;
const RETRY_MAX_MS = 30_000;

interface ScrollTopLoaderProps {
  hasMore: boolean;
  loadingMore: boolean;
  mobile: boolean;
  messageCount: number;
  oldestId?: string;
  onLoadMore: (limit?: number) => Promise<HistoryPageResult>;
}

export function ScrollTopLoader({ hasMore, loadingMore, mobile, messageCount, oldestId, onLoadMore }: ScrollTopLoaderProps) {
  const { scrollRef } = useConversationScroll();
  const concise = useChatDisplayStore((s) => s.conciseMode);
  const folded = mobile && concise;
  const previous = useRef<{ oldestId: string; count: number; height: number } | null>(null);
  // Kept across the effect's reruns (one per prepend or streamed message), so a
  // rerun cannot skip the wait. The component is keyed by chat, which resets them.
  const failures = useRef(0);
  const retryAt = useRef(0);

  useEffect(() => {
    if (!folded || !hasMore) previous.current = null;
    const el = scrollRef.current;
    if (!el || !hasMore || !oldestId) return;

    // A scroll and a resize can both fire for one prepend. Keep its sample
    // until the next oldest message renders, even if the request finished.
    let requested = false;
    let disposed = false;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;

    // Offline, every scroll event used to send another request straight into
    // the same failure. After one, wait; the timer retries once the wait is over.
    const backingOff = () => {
      const wait = retryAt.current - Date.now();
      if (wait <= 0) return false;
      retryTimer ??= setTimeout(() => {
        retryTimer = undefined;
        check(true);
      }, wait);
      return true;
    };

    const request = (limit?: number) => {
      requested = true;
      void onLoadMore(limit).then((result) => {
        if (disposed) return;
        if (result === 'loaded') {
          failures.current = 0;
          return;
        }
        if (result === 'failed') {
          failures.current += 1;
          retryAt.current = Date.now() + Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** (failures.current - 1));
        }
        requested = false;
        if (result === 'failed') check(true);
      });
    };

    const check = (scrolling: boolean) => {
      const height = el.clientHeight;
      if (!height || requested) return;
      // A page of notices may only change the count on an existing fold.
      // Recheck after each prepend even if neither scroll nor resize fired.
      const buffer = height * (folded ? 3 : 1.5);
      // Fill the buffer even at the live end. A short folded page otherwise
      // hits iOS rubber-banding before the first network response arrives.
      if (el.scrollTop >= buffer) return;
      if (!folded) {
        if ((scrolling || el.scrollHeight <= height) && !backingOff()) request();
        return;
      }
      if (backingOff()) return;

      // Estimate pixels per message from the last prepend, or the current
      // transcript on first scroll. A whole page can add zero visible pixels.
      const last = previous.current;
      const prepended = last && oldestId !== last.oldestId && messageCount > last.count;
      const count = prepended ? messageCount - last.count : messageCount;
      const gain = prepended ? el.scrollHeight - last.height : el.scrollHeight;
      const missing = buffer - Math.max(0, el.scrollTop);
      const estimate = gain > 0 ? Math.ceil(missing * count / gain) : count * 2;
      // Tool output can be megabytes. Grow gradually, then keep paging at the cap.
      const limit = Math.max(10, Math.min(64, count * 2, estimate));
      previous.current = { oldestId, count: messageCount, height: el.scrollHeight };
      request(limit);
    };

    const handleScroll = () => check(true);
    const resize = new ResizeObserver(() => check(false));
    resize.observe(el);
    for (const child of el.children) resize.observe(child);
    el.addEventListener('scroll', handleScroll, { passive: true });
    return () => {
      disposed = true;
      clearTimeout(retryTimer);
      resize.disconnect();
      el.removeEventListener('scroll', handleScroll);
    };
  }, [scrollRef, hasMore, messageCount, oldestId, folded, onLoadMore]);

  // With the top bounce turned off while older pages remain, a reader who
  // outruns the prefetch stops dead at the top. Say that more is on its way.
  const [nearTop, setNearTop] = useState(false);
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !mobile || !hasMore) return;
    const update = () => setNearTop(el.scrollTop < el.clientHeight);
    update();
    el.addEventListener('scroll', update, { passive: true });
    return () => el.removeEventListener('scroll', update);
  }, [scrollRef, mobile, hasMore]);

  if (!(mobile && hasMore && loadingMore && nearTop)) return null;
  return (
    <div
      aria-hidden
      data-testid="history-loading"
      className={cn(
        'pointer-events-none absolute inset-x-0 z-10 flex justify-center',
        // Just under the floating back button (44pt, ~4pt below the safe area);
        // Android's native top bar sits above the web view instead.
        nativeTopBarTakesSpace() ? 'top-3' : 'top-[calc(env(safe-area-inset-top)+3.75rem)]',
      )}
    >
      {/* Delayed, so a page that arrives quickly never flashes the spinner. */}
      <div className="liquid-glass flex size-8 items-center justify-center rounded-full animate-in fade-in fill-mode-both delay-150 duration-200">
        <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
      </div>
    </div>
  );
}
