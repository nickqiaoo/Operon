import { useLayoutEffect, useRef, useState, type RefObject } from 'react';

/**
 * How far the composer toolbar has folded to fit. Each step gives up a little
 * more until nothing is clipped:
 *
 * 1. Fast and Goal drop their labels.
 * 2. Fast and Goal move into the More menu.
 * 3. Mode shows only its icon.
 * 4. Thinking shows only its icon.
 * 5. The model name goes; its icon stays.
 * 6. Buttons and gaps tighten.
 * 7. The context-window gauge goes: it is a read-out, not a control.
 *
 * The container queries already fold by fixed widths. They can't know how long
 * the model's name is, so a long name in a medium column still clipped the last
 * button mid-word under the toolbar's `overflow-hidden`. This measures instead.
 */
export const TOOLBAR_FOLD_MAX = 7;

/** Whether the toolbar's content is wider than the toolbar. */
export function overflows(el: Pick<HTMLElement, 'scrollWidth' | 'clientWidth'>): boolean {
  return el.scrollWidth > el.clientWidth + 1;
}

/**
 * The fold level for `ref`'s toolbar. `content` names whatever changes the
 * toolbar's width needs (labels, which controls exist): when it changes,
 * folding starts over from 0. The layout effect steps up before the browser
 * paints, so no clipped frame is ever shown.
 *
 * A width change does not start over. Each level that clipped left behind how
 * wide it needs to be (its `scrollWidth` while clipping), so a resize picks
 * the level from those widths and renders only when the level changes. Starting
 * over re-rendered the whole composer up to eight times per width change, and
 * a panel sliding open changes the width on every frame of its animation.
 */
export function useToolbarFit(ref: RefObject<HTMLElement | null>, content: string): number {
  const [fold, setFold] = useState({ content, level: 0 });
  const level = fold.content === content ? fold.level : 0;
  if (fold.content !== content) setFold({ content, level: 0 });

  // The width each level needs, learned when it clipped. Unknown: it never has.
  const needs = useRef<number[]>([]);
  const current = useRef(level);
  useLayoutEffect(() => {
    needs.current = [];
  }, [content]);

  useLayoutEffect(() => {
    current.current = level;
    const el = ref.current;
    if (!el || level >= TOOLBAR_FOLD_MAX || !overflows(el)) return;
    needs.current[level] = el.scrollWidth;
    setFold({ content, level: level + 1 });
  }, [ref, content, level]);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    let lastWidth = Math.round(el.clientWidth);
    const observer = new ResizeObserver(() => {
      const width = Math.round(el.clientWidth);
      if (width === lastWidth) return;
      const grew = width > lastWidth;
      lastWidth = width;
      const at = current.current;
      if (grew) {
        // The lowest level that fits here, or that is worth a try.
        let next = 0;
        while (next < at && (needs.current[next] ?? 0) > width + 1) next++;
        if (next < at) setFold((f) => ({ ...f, level: next }));
      } else if (at < TOOLBAR_FOLD_MAX && overflows(el)) {
        needs.current[at] = el.scrollWidth;
        setFold((f) => ({ ...f, level: at + 1 }));
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref]);

  return level;
}
