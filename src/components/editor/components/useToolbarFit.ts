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
 * toolbar's width needs (labels, which controls exist): when it or the
 * toolbar's width changes, folding starts over from 0, and the layout effect
 * steps up before the browser paints, so no clipped frame is ever shown.
 */
export function useToolbarFit(ref: RefObject<HTMLElement | null>, content: string): number {
  const [width, setWidth] = useState(0);
  const key = `${width}|${content}`;
  const [fold, setFold] = useState({ key, level: 0 });
  const level = fold.key === key ? fold.level : 0;
  if (fold.key !== key) setFold({ key, level: 0 });

  const lastWidth = useRef(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => {
      const next = Math.round(entry.contentRect.width);
      if (next === lastWidth.current) return;
      lastWidth.current = next;
      setWidth(next);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref]);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || level >= TOOLBAR_FOLD_MAX || !overflows(el)) return;
    setFold({ key, level: level + 1 });
  }, [ref, key, level]);

  return level;
}
