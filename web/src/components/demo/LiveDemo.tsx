import { useEffect, useLayoutEffect, useState, type ReactNode } from 'react'
import {
  CalendarClock,
  CheckCheck,
  ChevronLeft,
  ChevronRight,
  Folder,
  Hash,
  LayoutDashboard,
  ListFilter,
  MessageSquare,
  Package,
  PanelLeft,
  Plus,
  Search,
  Settings,
  Shapes,
  SquarePen,
} from 'lucide-react'
import { cn } from '../../lib/styles'
import { BotAvatar, type BotAvatarId } from './BotAvatar'
import { BoardView, BotDetails, BotView, FocusView } from './OtherViews'
import { AgentMark, ProjectFolder } from './parts'
import { PROJECT_DEMO_LENGTH, ProjectDemo } from './ProjectDemo'
import { useClock, useOnScreen } from './useClock'

/*
 * The hero's product window: the desktop app rebuilt at its real size
 * (1280×800) and scaled to fit, so it reads like a screenshot but runs. The
 * Project view plays a recorded run; the sidebar switches to a Bot, the
 * Board and Focus. Class strings follow the app's own components; when the
 * app's chrome changes, update these to match (compare against a capture from
 * the demo environment side by side).
 */

const WIDTH = 1280
const HEIGHT = 800

type View = 'project' | 'bot' | 'board' | 'focus'

/** Form auto-starts the threads if nobody clicks within this many ms. */
const AUTO_START = 11800

export function LiveDemo({ label }: { label: string }) {
  const { ref, onScreen } = useOnScreen<HTMLDivElement>()
  const [view, setView] = useState<View>('project')
  const { time, seek } = useClock(onScreen)
  const [startedAt, setStartedAt] = useState<number | null>(null)
  const scale = useFitScale(ref)

  // Nobody clicked "Start 2 threads": carry on by itself.
  useEffect(() => {
    if (startedAt === null && time >= AUTO_START) setStartedAt(AUTO_START)
  }, [time, startedAt])

  // Loop quietly after the run has been on screen for a while.
  useEffect(() => {
    if (startedAt !== null && time > startedAt + (PROJECT_DEMO_LENGTH - AUTO_START) + 9000 && view === 'project') {
      seek(0)
      setStartedAt(null)
    }
  }, [time, startedAt, seek, view])

  const running = view === 'project' && startedAt !== null && time - startedAt < 7200

  return (
    <div
      ref={ref}
      role="group"
      aria-label={label}
      className="relative w-full overflow-hidden rounded-xl border border-border/60 bg-sidebar text-left shadow-modal dark:border-border/35"
      style={{ height: HEIGHT * scale }}
    >
      <div
        className="absolute top-0 left-0 flex origin-top-left font-sans antialiased"
        style={{ width: WIDTH, height: HEIGHT, transform: `scale(${scale})` }}
      >
        <Sidebar view={view} onView={setView} projectRunning={running} />
        <div className="relative my-0 flex min-w-0 flex-1 overflow-hidden rounded-l-2xl border-l border-border/50 bg-background dark:border-border/35">
          <div className={cn('flex min-w-0 flex-1', view !== 'project' && 'hidden')}>
            <ProjectDemo
              time={time}
              startedAt={startedAt}
              onStart={() => {
                seek(Math.max(time, 7900))
                setStartedAt(Math.max(time, 7900))
              }}
              onReplay={() => {
                seek(0)
                setStartedAt(null)
              }}
            />
          </div>
          {view === 'bot' && (
            <>
              <BotView />
              <BotDetails />
            </>
          )}
          {view === 'board' && <BoardView />}
          {view === 'focus' && <FocusView />}
        </div>
      </div>
    </div>
  )
}

/** Scale the fixed canvas to the container's width (never above 1). */
function useFitScale(ref: React.RefObject<HTMLDivElement | null>) {
  const [scale, setScale] = useState(0.85)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const update = () => setScale(Math.min(1, el.clientWidth / WIDTH))
    update()
    const observer = new ResizeObserver(update)
    observer.observe(el)
    return () => observer.disconnect()
  }, [ref])
  return scale
}

/* ---------------------------------------------------------------- Sidebar */

function Sidebar({
  view,
  onView,
  projectRunning,
}: {
  view: View
  onView: (view: View) => void
  projectRunning: boolean
}) {
  const bots: { name: string; avatar: BotAvatarId }[] = [
    { name: 'Atlas', avatar: 'headphones' },
    { name: 'Codex', avatar: 'sprout' },
    { name: 'Claude Code', avatar: 'fox' },
  ]
  const recent = [
    'Check the currency rates endpoint',
    'Show amounts in the customer’s currency',
    'Test the payment webhook handler',
    'Let’s add percentage discount codes',
  ]

  return (
    <div className="flex h-full w-[240px] shrink-0 flex-col bg-sidebar text-[14px]">
      <div className="flex h-10 shrink-0 items-center gap-2 pl-4">
        <span className="size-3 rounded-full bg-[#ff5f57]" />
        <span className="size-3 rounded-full bg-[#febc2e]" />
        <span className="size-3 rounded-full bg-[#28c840]" />
        <span className="flex-1" />
        <PanelLeft className="size-4 text-muted-foreground" />
        <ChevronLeft className="ml-3 size-4 text-muted-foreground/70" />
        <ChevronRight className="mr-3 ml-1 size-4 text-muted-foreground/40" />
      </div>
      <div className="flex h-10 shrink-0 items-center gap-3 pr-3 pl-4">
        <span className="min-w-0 flex-1 truncate text-[17px] font-semibold tracking-tight text-foreground">Operon</span>
        <button
          type="button"
          title="Focus"
          onClick={() => onView('focus')}
          className={cn(
            'flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent-hover hover:text-foreground',
            view === 'focus' && 'bg-row-selected text-foreground',
          )}
        >
          <ListFilter className="size-4" />
        </button>
        <span className="flex size-6 items-center justify-center text-muted-foreground">
          <Search className="size-4" />
        </span>
      </div>

      <nav className="space-y-px px-2 pt-1 pb-1">
        <Row icon={<SquarePen />}>New chat</Row>
        <Row icon={<LayoutDashboard />} active={view === 'board'} onClick={() => onView('board')}>
          Board
        </Row>
        <Row icon={<CalendarClock />}>Schedule</Row>
        {view !== 'focus' && (
          <>
            <Row icon={<Package />}>Plugins</Row>
            <Row icon={<Shapes />}>Apps</Row>
          </>
        )}
      </nav>
      {view === 'focus' ? (
        <FocusList onOpenProject={() => onView('project')} onOpenBot={() => onView('bot')} />
      ) : (
        <div className="min-h-0 flex-1 overflow-hidden">
          <Group label="Projects">
            <Row
              icon={<ProjectFolder />}
              active={view === 'project'}
              onClick={() => onView('project')}
              trailing={projectRunning ? <span className="size-1.5 rounded-full bg-status-info" /> : undefined}
            >
              Invoice PDFs
            </Row>
          </Group>
          <Group label="Bots">
            {bots.map((bot) => (
              <Row
                key={bot.name}
                icon={<BotAvatar avatar={bot.avatar} className="size-5" />}
                active={bot.name === 'Atlas' && view === 'bot'}
                onClick={bot.name === 'Atlas' ? () => onView('bot') : undefined}
              >
                {bot.name}
              </Row>
            ))}
          </Group>
          <Group label="Channels">
            <Row icon={<Hash />} quiet>
              general
            </Row>
            <Row icon={<Hash />} quiet>
              invoice-pdfs
            </Row>
          </Group>
          {/* The app's draggable split: what you open daily above, code below. */}
          <div className="mx-2 mt-2 h-px bg-gradient-to-r from-transparent via-foreground/10 to-transparent" />
          <Group label="Repositories">
            <Row icon={<Folder />} quiet>
              api-server
            </Row>
            <Row icon={<Folder />} quiet>
              acme-web
            </Row>
          </Group>
          <Group label="Recent" add={false}>
            {recent.map((title) => (
              <Row key={title} icon={<MessageSquare />} quiet>
                {title}
              </Row>
            ))}
          </Group>
        </div>
      )}
      <div className="flex h-12 shrink-0 items-center gap-1 border-t border-border/40 px-2">
        <Row icon={<Settings />}>Settings</Row>
        <UsageRing agent="claude" fiveHour={82} week={64} />
        <UsageRing agent="codex" fiveHour={45} week={71} />
      </div>
    </div>
  )
}

/**
 * What is left of an agent's quota: the short top arc is the 5-hour window,
 * the long bottom one the week. Same geometry as the app's own ring.
 */
function UsageRing({ agent, fiveHour, week }: { agent: 'claude' | 'codex'; fiveHour: number; week: number }) {
  const point = (deg: number) => {
    const rad = (deg * Math.PI) / 180
    return `${(14 + 12.75 * Math.sin(rad)).toFixed(2)} ${(14 - 12.75 * Math.cos(rad)).toFixed(2)}`
  }
  const arcs = [
    { d: `M ${point(-52)} A 12.75 12.75 0 0 1 ${point(52)}`, left: fiveHour },
    { d: `M ${point(280)} A 12.75 12.75 0 1 0 ${point(80)}`, left: week },
  ]
  return (
    <span className="relative flex size-7 shrink-0 items-center justify-center">
      <svg
        viewBox="0 0 28 28"
        className="absolute inset-0 size-7"
        fill="none"
        strokeWidth={1.75}
        strokeLinecap="round"
        aria-hidden
      >
        {arcs.map((arc) => (
          <g key={arc.d}>
            <path d={arc.d} className="stroke-foreground/15" />
            <path d={arc.d} pathLength={100} strokeDasharray={`${arc.left} 200`} className="stroke-foreground/80" />
          </g>
        ))}
      </svg>
      <AgentMark agent={agent} size={12} />
    </span>
  )
}

/** The sidebar in Focus mode: what needs you first, then what's new. */
function FocusList({ onOpenProject, onOpenBot }: { onOpenProject: () => void; onOpenBot: () => void }) {
  return (
    <div className="min-h-0 flex-1 overflow-hidden border-t border-border/40">
      <div className="flex h-8 items-center pt-2 pr-3 pl-4">
        <span className="heading-section flex-1">Priority</span>
        <CheckCheck className="size-4 text-muted-foreground/70" />
      </div>
      <FocusHeading>Needs you</FocusHeading>
      <div className="space-y-px px-2">
        <Row icon={<AgentMark agent="codex" size={16} />} active trailing={<RowMeta>acme-web</RowMeta>}>
          Add pdfkit as a dependency
        </Row>
      </div>
      <FocusHeading>Working</FocusHeading>
      <div className="space-y-px px-2">
        <Row
          icon={<ProjectFolder />}
          trailing={<span className="size-1.5 rounded-full bg-status-info" />}
          onClick={onOpenProject}
        >
          Invoice PDFs
        </Row>
        <Row icon={<AgentMark agent="claude" size={16} />} quiet trailing={<RowMeta>api-server</RowMeta>}>
          Rate-limit requests per key
        </Row>
      </div>
      <FocusHeading>Unread</FocusHeading>
      <div className="space-y-px px-2">
        <Row
          icon={<BotAvatar avatar="headphones" className="size-5" />}
          trailing={<RowMeta>9:00</RowMeta>}
          onClick={onOpenBot}
        >
          Atlas: PDF branches ready
        </Row>
        <Row icon={<MessageSquare />} quiet trailing={<RowMeta>acme-web</RowMeta>}>
          Show amounts in the customer’s currency
        </Row>
        <Row icon={<MessageSquare />} quiet trailing={<RowMeta>acme-web</RowMeta>}>
          Test the payment webhook handler
        </Row>
      </div>
      <div className="flex h-8 items-center pt-3 pr-3 pl-4">
        <span className="heading-section flex-1">Earlier</span>
      </div>
      <div className="space-y-px px-2">
        <Row icon={<MessageSquare />} quiet trailing={<RowMeta>acme-web</RowMeta>}>
          Let’s add percentage discount codes
        </Row>
      </div>
    </div>
  )
}

function FocusHeading({ children }: { children: ReactNode }) {
  return <div className="px-4 pt-2 pb-1 text-[13px] text-muted-foreground">{children}</div>
}

function RowMeta({ children }: { children: ReactNode }) {
  return <span className="shrink-0 text-[12px] text-muted-foreground/80">{children}</span>
}

function Group({ label, children, add = true }: { label: string; children: ReactNode; add?: boolean }) {
  return (
    <section className="pt-2">
      <div className="flex h-8 items-center pr-3 pl-4">
        <span className="heading-section flex-1">{label}</span>
        {add && <Plus className="size-3.5 text-muted-foreground/70" />}
      </div>
      <div className="space-y-px px-2">{children}</div>
    </section>
  )
}

function Row({
  icon,
  children,
  active = false,
  quiet = false,
  trailing,
  onClick,
}: {
  icon: ReactNode
  children: ReactNode
  active?: boolean
  quiet?: boolean
  trailing?: ReactNode
  onClick?: () => void
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'flex h-8 w-full min-w-0 items-center gap-2.5 rounded-lg px-2 text-left text-sm transition-colors [&_svg.lucide]:size-4 [&_svg]:shrink-0',
        active
          ? 'bg-row-selected text-foreground'
          : quiet
            ? 'text-muted-foreground hover:bg-row-hover'
            : 'text-foreground/85 hover:bg-row-hover hover:text-foreground',
        onClick ? 'cursor-pointer' : 'cursor-default',
      )}
    >
      <span className={cn('flex shrink-0 items-center', !active && !quiet && 'text-foreground/70')}>{icon}</span>
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {trailing}
    </button>
  )
}
