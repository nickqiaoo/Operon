import { useLayoutEffect, useRef, useState } from 'react';

/** The pills row's `mb-1`. */
const PILLS_GAP = 4;

/** What the transcript and the composer have to know of each other's size. */
export function usePanelLayout(isMobile: boolean) {
  const rootRef = useRef<HTMLDivElement>(null);
  const dockRef = useRef<HTMLDivElement>(null);
  const pillsRef = useRef<HTMLDivElement>(null);

  // Phone: the composer floats over the transcript, so the transcript pads its
  // end by the composer's live height (it grows with the text, a queued steer,
  // an error line) rather than stopping above it.
  // The metrics pills float just above it (outside its box), so they count too:
  // the last message and the scroll-down button both have to clear them.
  // Written straight to a CSS variable on the root, not React state: the composer
  // animates its height, and a re-render of this whole panel per frame left the
  // scroll-down button trailing behind it.
  useLayoutEffect(() => {
    const root = rootRef.current;
    const dock = dockRef.current;
    const pills = pillsRef.current;
    if (!isMobile || !dock || !root) return;
    const measure = () => {
      const pillsHeight = pills && pills.offsetHeight > 0 ? pills.offsetHeight + PILLS_GAP : 0;
      root.style.setProperty('--composer-height', `${dock.offsetHeight + pillsHeight}px`);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(dock);
    if (pills) observer.observe(pills);
    return () => {
      observer.disconnect();
      root.style.removeProperty('--composer-height');
    };
  }, [isMobile]);

  // The transcript reserves a scrollbar gutter on both edges (see `Transcript`),
  // so once the panel is narrower than max-w-4xl its column is one gutter
  // narrower on each side than the composer's. Apply that gutter to the composer
  // so it can shrink by the same amount. Measured rather than hard-coded: it is
  // 11px with classic scrollbars and 0 with overlay ones.
  const [gutter, setGutter] = useState(0);
  useLayoutEffect(() => {
    const scroller = rootRef.current?.querySelector<HTMLElement>('[data-conversation-scroller]');
    if (!scroller) return;
    const update = () => setGutter((scroller.offsetWidth - scroller.clientWidth) / 2);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(scroller);
    return () => observer.disconnect();
  }, []);

  return { rootRef, dockRef, pillsRef, gutter };
}
