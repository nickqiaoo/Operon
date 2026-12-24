import { useEffect, useState } from 'react';
import { ProviderIcon } from '@/components/icons/ProviderLabel';
import { usageLevel } from '@/components/editor/components/rate-limit-tone';
import { cn } from '@/lib/utils';
import { BOTTOM_ARC, percentLeft, TOP_ARC } from './usage-rings';
import type { UsageGroup } from './useAccountUsage';

/**
 * One ring, cut in two like a dual-SIM status bar: the short top arc is the
 * 5-hour window, the long bottom arc the week. Each arc fills with what is
 * *left*, so a whole ring is a fresh budget. A provider with one budget only
 * (Grok) gets the whole circle for it instead (`FULL_RING`).
 *
 * Angles are degrees clockwise from 12 o'clock. The gaps are wide enough to
 * survive the round caps (each cap eats ~3.9° at this radius).
 */
const SIZE = 28;
const R = 12.75;
// Thin on purpose: a heavy stroke's round caps eat the gaps and the spent
// stretch, and the ring stops reading as a gauge.
const STROKE = 1.75;

const point = (deg: number) => {
  const rad = (deg * Math.PI) / 180;
  return `${(SIZE / 2 + R * Math.sin(rad)).toFixed(3)} ${(SIZE / 2 - R * Math.cos(rad)).toFixed(3)}`;
};

/**
 * Both arcs are drawn starting from their left-hand end, so the filled part
 * (what is left) grows out of the left and the spent part opens up on the
 * right. The top arc therefore runs clockwise (left → right over the top) and
 * the bottom one counter-clockwise (left → right under the bottom).
 */
const arcPath = ({ from, to }: { from: number; to: number }, clockwise: boolean) => {
  const [start, end] = clockwise ? [from, to] : [to, from];
  return `M ${point(start)} A ${R} ${R} 0 ${to - from > 180 ? 1 : 0} ${clockwise ? 1 : 0} ${point(end)}`;
};

/**
 * A single budget fills counter-clockwise from 12 o'clock so the spent
 * stretch opens on the right, just like the split arcs.
 */
const FULL_RING = `M ${point(0)} A ${R} ${R} 0 1 0 ${point(180)} A ${R} ${R} 0 1 0 ${point(360)}`;

/**
 * Quiet while there is headroom, then the accent ramp — same thresholds as
 * the composer badges. Neutral rather than green at rest: the rings are
 * ambient chrome and should not be the loudest thing in the rail on a normal day.
 */
const arcTone = (used: number, active: boolean): string => {
  switch (usageLevel(used)) {
    case 'critical':
      return 'text-accent-red';
    case 'warn':
      return 'text-accent-warm';
    default:
      // The arc under the pointer comes up to full foreground.
      return active ? 'text-foreground' : 'text-foreground/80';
  }
};

export type ArcState = 'rest' | 'active' | 'dimmed';

/**
 * The arc under the pointer grows outward a little, about the ring's centre
 * (so it lifts off the circle instead of drifting), while the other one stays
 * put and steps back — the reading points at one arc, not at the whole icon.
 */
const ARC_ACTIVE_SCALE = 1.12;

function Arc({ d, used, drawn, state }: { d: string; used: number | undefined; drawn: boolean; state: ArcState }) {
  // Rounded like the tooltip: a budget that reads "0% left" draws no fill, rather
  // than a round-capped sliver that shows up as a stray dot.
  const remaining = used === undefined ? 0 : percentLeft(used);
  return (
    <g
      className={cn(
        'transition-[opacity,transform] duration-150 ease-out motion-reduce:transition-none',
        state === 'dimmed' && 'opacity-45',
      )}
      style={{
        transformBox: 'view-box',
        transformOrigin: 'center',
        transform: state === 'active' ? `scale(${ARC_ACTIVE_SCALE})` : undefined,
      }}
    >
      {/* The spent stretch has to show as a paler arc, not as nothing: at this
          size a bare stretch reads as one more structural gap, and a 15%
          bite on the top arc vanishes into it. */}
      <path d={d} fill="none" strokeWidth={STROKE} strokeLinecap="round" className="stroke-foreground/15" />
      {used !== undefined && remaining > 0 && (
        <path
          d={d}
          pathLength={100}
          fill="none"
          stroke="currentColor"
          strokeWidth={STROKE}
          strokeLinecap="round"
          // Drawn in from empty on mount, then eased to each new reading. The gap
          // is longer than the path, so the next dash can never start at its end.
          strokeDasharray={`${drawn ? remaining : 0} 200`}
          className={cn(
            'motion-safe:transition-[stroke-dasharray,color] motion-safe:duration-700 motion-safe:ease-out',
            arcTone(used, state === 'active'),
          )}
        />
      )}
    </g>
  );
}

/**
 * The gauge itself, without any interaction: the desktop rail puts a hover
 * reading and a popover on it, the phone prints the number beside it.
 */
export function UsageRing({ groups, shortState = 'rest', longState = 'rest' }: {
  /** The provider's accounts. The first one drives the ring, more add a count. */
  groups: UsageGroup[];
  shortState?: ArcState;
  longState?: ArcState;
}) {
  const usage = groups[0];
  const split = usage.shortPercent !== undefined && usage.longPercent !== undefined;
  const [drawn, setDrawn] = useState(false);

  // One frame at 0 first, so the transition has somewhere to start from.
  useEffect(() => {
    const frame = requestAnimationFrame(() => setDrawn(true));
    return () => cancelAnimationFrame(frame);
  }, []);

  return (
    <span className="relative flex size-7 shrink-0 items-center justify-center">
      <svg viewBox={`0 0 ${SIZE} ${SIZE}`} className="absolute inset-0 size-full overflow-visible" aria-hidden>
        {split ? (
          <>
            <Arc d={arcPath(TOP_ARC, true)} used={usage.shortPercent} drawn={drawn} state={shortState} />
            <Arc d={arcPath(BOTTOM_ARC, false)} used={usage.longPercent} drawn={drawn} state={longState} />
          </>
        ) : (
          <Arc
            d={FULL_RING}
            used={usage.shortPercent ?? usage.longPercent}
            drawn={drawn}
            state={usage.shortPercent !== undefined ? shortState : longState}
          />
        )}
      </svg>
      <span className="opacity-70">
        <ProviderIcon id={usage.providerId} size={11} />
      </span>
      {groups.length > 1 && (
        <span className="absolute -right-1.5 -top-1 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-floating px-0.5 text-[10px] font-medium tabular-nums text-muted-foreground shadow-sm">
          {groups.length}
        </span>
      )}
    </span>
  );
}
