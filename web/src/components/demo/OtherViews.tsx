import { useState } from 'react'
import {
  Bot,
  CalendarClock,
  ChevronDown,
  ChevronRight,
  Circle,
  CircleAlert,
  CircleCheck,
  CircleDot,
  CircleHelp,
  FolderClosed,
  History,
  LayoutGrid,
  List,
  NotebookText,
  Pencil,
  Pin,
  ShieldAlert,
  SignalHigh,
  SignalLow,
  SignalMedium,
  Plus,
  Sparkles,
  Terminal,
  TriangleAlert,
  UserRound,
} from 'lucide-react'
import { cn } from '../../lib/styles'
import { BotAvatar, type BotAvatarId } from './BotAvatar'
import { AgentMark, Code, Composer, TraceLine, UserBubble } from './parts'

/*
 * The other destinations a visitor can click in the demo's sidebar. They are
 * still lifes of the real pages (Bot chat, Board, Focus) with one live
 * control each, not scripted runs.
 */

function TitleBar({ children }: { children: React.ReactNode }) {
  return <div className="flex h-10 shrink-0 items-center gap-1.5 px-4 text-[13px]">{children}</div>
}

/* ---------------------------------------------------------------- Bot */

export function BotView() {
  return (
    <div className="flex min-w-0 flex-1 flex-col bg-background">
      <TitleBar>
        <span className="text-muted-foreground">Bots</span>
        <ChevronRight className="size-3.5 text-muted-foreground/60" />
        <span className="font-medium text-foreground">Atlas</span>
      </TitleBar>
      <div className="min-h-0 flex-1 overflow-hidden">
        <div className="mx-auto flex max-w-[45rem] flex-col gap-3 px-4 pt-2">
          <div className="flex flex-col items-center pb-2">
            <BotAvatar avatar="headphones" className="size-12" />
            <span className="mt-1 text-[13px] font-semibold text-foreground">Atlas</span>
          </div>
          <div className="demo-in ml-auto max-w-[90%] rounded-xl bg-secondary px-3 py-2 text-[14.4px] leading-relaxed text-foreground">
            Every weekday at 9:00, check the Invoice PDFs branches (thread-*) in acme-web and api-server and give me a
            three-line summary of what is ready for review. Set that up, then do the first check now.
          </div>
          <div
            className="demo-in max-w-[90%] rounded-xl bg-secondary px-3.5 py-2.5 text-[14.4px] leading-relaxed text-foreground"
            style={{ animationDelay: '0.3s' }}
          >
            <p>Set up for weekdays at 9:00 AM local time.</p>
            <p className="mt-2">
              api-server: the invoice PDF endpoint is implemented and the worktree is clean; ready for review.
              <br />
              acme-web: the branch adds <Code>pdfUrl</Code>; its report says 4 tests passed; ready for review.
              <br />
              No pull requests or CI to check yet: neither repo has a Git remote.
            </p>
          </div>
        </div>
      </div>
      <Composer placeholder="Message Atlas…" value="" minimal />
    </div>
  )
}

export function BotDetails() {
  const rows: { label: string; value: string }[] = [
    { label: 'Channels', value: 'No channels joined' },
    { label: 'Assigned work', value: 'No assignments' },
  ]
  return (
    <div className="flex w-[300px] shrink-0 flex-col border-l border-border/50 bg-background dark:border-border/35">
      <div className="flex h-10 shrink-0 items-center gap-1 px-2 text-muted-foreground">
        <span className="inline-flex h-7 items-center gap-1.5 rounded-lg bg-row-selected px-2 text-[13px] font-medium text-foreground">
          <UserRound className="size-3.5" /> Details
        </span>
        <span className="flex size-7 items-center justify-center">
          <History className="size-3.5" />
        </span>
        <span className="flex size-7 items-center justify-center">
          <CalendarClock className="size-3.5" />
        </span>
        <span className="flex size-7 items-center justify-center">
          <FolderClosed className="size-3.5" />
        </span>
        <span className="flex size-7 items-center justify-center">
          <Plus className="size-3.5" />
        </span>
      </div>
      <div className="px-4 pt-3">
        <div className="flex items-center gap-3">
          <BotAvatar avatar="headphones" className="size-9" />
          <div className="min-w-0 flex-1">
            <p className="text-[15px] font-semibold text-foreground">Atlas</p>
            <p className="text-[12.5px] text-muted-foreground">Codex · GPT-6-Luna</p>
          </div>
          <Pin className="size-3.5 text-muted-foreground" />
          <Pencil className="ml-2 size-3.5 text-muted-foreground" />
        </div>
        <p className="mt-3 text-[12.5px] leading-relaxed text-muted-foreground">
          You are my personal engineering assistant across acme-web and api-server. Keep an eye on open work and only
          interrupt me for things that need a decision.
        </p>
        <div className="mt-4 border-t border-border/40 pt-3">
          <p className="text-[13px] font-semibold text-foreground">Working directory</p>
          <p className="mt-1 truncate font-mono text-[11.5px] text-muted-foreground">~/.operon/bots/1/workspace</p>
        </div>
        <div className="mt-3 border-t border-border/40 pt-3">
          <p className="text-[13px] font-semibold text-foreground">Connections</p>
          <div className="mt-2 flex items-center gap-2 text-[12.5px]">
            <span className="size-1.5 rounded-full bg-accent-green" />
            <span className="text-foreground">Slack</span>
            <span className="text-muted-foreground">· private chat</span>
          </div>
        </div>
        <div className="mt-3 divide-y divide-border/40 border-t border-border/40">
          {rows.map((row) => (
            <div key={row.label} className="flex items-center py-3 text-[13px]">
              <span className="font-semibold text-foreground">{row.label}</span>
              <span className="flex-1" />
              <span className="truncate text-muted-foreground">{row.value}</span>
            </div>
          ))}
        </div>
        <div className="mt-1 border-t border-border/40 pt-2">
          {[
            {
              icon: <Sparkles className="size-3.5" />,
              label: 'Soul',
              file: 'soul.md',
            },
            {
              icon: <NotebookText className="size-3.5" />,
              label: 'Memory',
              file: 'memory.md',
            },
          ].map((item) => (
            <div key={item.label} className="flex items-center gap-2 py-2 text-[13px]">
              <span className="text-muted-foreground">{item.icon}</span>
              <span className="text-foreground">{item.label}</span>
              <span className="flex-1" />
              <span className="text-[12px] text-muted-foreground">{item.file}</span>
              <ChevronRight className="size-3.5 text-muted-foreground" />
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}

/* ---------------------------------------------------------------- Board */

type Card = {
  id: string
  title: string
  priority: 'low' | 'medium' | 'high' | 'urgent'
  agent?: BotAvatarId
  running?: boolean
}

const PRIORITY: Record<Card['priority'], React.ReactNode> = {
  low: <SignalLow className="size-3.5 text-muted-foreground/70" />,
  medium: <SignalMedium className="size-3.5 text-status-info" />,
  high: <SignalHigh className="size-3.5 text-status-warn" />,
  urgent: <TriangleAlert className="size-3.5 text-status-error" />,
}

const COLUMNS: { name: string; icon: React.ReactNode; cards: Card[] }[] = [
  {
    name: 'Todo',
    icon: <Circle className="size-3.5 text-muted-foreground/60" />,
    cards: [
      { id: 'api-server #2', title: 'Rotate API keys without downtime', priority: 'medium' },
      { id: 'acme-web #9', title: 'Partial payments for invoices', priority: 'high' },
    ],
  },
  {
    name: 'In Progress',
    icon: <CircleDot className="size-3.5 text-status-info" />,
    cards: [
      { id: 'acme-web #6', title: 'Void an invoice from the API', priority: 'high', agent: 'sprout', running: true },
      {
        id: 'acme-web #4',
        title: 'CSV export for the monthly revenue report',
        priority: 'medium',
        agent: 'headphones',
        running: true,
      },
      {
        id: 'api-server #1',
        title: 'Rate-limit requests per API key',
        priority: 'urgent',
        agent: 'fox',
        running: true,
      },
    ],
  },
  {
    name: 'Needs Input',
    icon: <CircleAlert className="size-3.5 text-status-warn" />,
    cards: [{ id: 'acme-web #10', title: 'Add pdfkit as a dependency', priority: 'medium', agent: 'sprout' }],
  },
  {
    name: 'Needs Review',
    icon: <CircleDot className="size-3.5 text-violet-500" />,
    cards: [
      { id: 'acme-web #5', title: 'Show amounts in the customer’s currency', priority: 'high', agent: 'sprout' },
      {
        id: 'acme-web #2',
        title: 'Share one total helper across invoices and refunds',
        priority: 'low',
        agent: 'fox',
      },
      { id: 'acme-web #3', title: 'Test the payment webhook handler', priority: 'medium', agent: 'sprout' },
    ],
  },
  {
    name: 'Done',
    icon: <CircleCheck className="size-3.5 text-status-ok" />,
    cards: [
      { id: 'api-server #3', title: 'Document the /v1/invoices endpoint', priority: 'low', agent: 'headphones' },
      { id: 'acme-web #7', title: 'Move invoices from memory to SQLite', priority: 'high', agent: 'fox' },
    ],
  },
]

export function BoardView() {
  const [picked, setPicked] = useState<string | null>(null)
  return (
    <div className="flex min-w-0 flex-1 flex-col bg-background">
      <TitleBar>
        <span className="text-[12px] text-muted-foreground">Board</span>
        <span className="flex-1" />
        <Filter icon={<FolderClosed className="size-3.5" />}>All repositories</Filter>
        <span className="ml-2 inline-flex items-center gap-1.5 text-[12px] text-muted-foreground">
          <Bot className="size-3.5" /> Bots 3
        </span>
      </TitleBar>
      <div className="flex h-12 shrink-0 items-center gap-3 px-4">
        <span className="flex items-center rounded-lg bg-muted/25 p-0.5 text-[12px] font-medium">
          <span className="inline-flex h-6 items-center gap-1.5 px-2 text-muted-foreground">
            <List className="size-3.5" /> List
          </span>
          <span className="inline-flex h-6 items-center gap-1.5 rounded-md bg-background px-2 text-foreground shadow-card">
            <LayoutGrid className="size-3.5" /> Board
          </span>
        </span>
        <Filter>
          <span className="text-muted-foreground/60">Group:</span> Status
        </Filter>
        <span className="flex-1" />
        <Filter>All status</Filter>
        <Filter>All priority</Filter>
        <Filter>All assignees</Filter>
        <span className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-secondary px-2.5 text-[13px] font-medium text-foreground">
          <Plus className="size-3.5" /> New Task
        </span>
      </div>
      {/* As in the app: fixed-width columns, and the row scrolls to Done. */}
      <div className="no-scrollbar flex min-h-0 flex-1 gap-3 overflow-x-auto px-4 pt-1 pb-4">
        {COLUMNS.map((column) => (
          <div
            key={column.name}
            className="flex min-h-0 w-[259px] shrink-0 flex-col rounded-xl border border-border/50 bg-muted/20 p-2 dark:border-border/35 dark:bg-muted/15"
          >
            <div className="flex items-center gap-2 px-1.5 pb-2 text-[12px]">
              {column.icon}
              <span className="font-semibold text-foreground/80">{column.name}</span>
              <span className="text-muted-foreground/50">{column.cards.length}</span>
            </div>
            <div className="space-y-2">
              {column.cards.map((card) => (
                <button
                  key={card.id}
                  type="button"
                  onClick={() => setPicked(card.id === picked ? null : card.id)}
                  className={cn(
                    'block w-full rounded-lg border bg-popover/95 p-2.5 text-left shadow-card transition-colors',
                    card.id === picked
                      ? 'border-brand/50'
                      : 'border-border/60 hover:border-border dark:border-border/35',
                  )}
                >
                  <span className="flex h-6 items-center gap-2 text-[11px] text-muted-foreground/70">
                    {PRIORITY[card.priority]}
                    {card.id}
                    <span className="flex-1" />
                    {card.running && <span className="text-status-info">Running</span>}
                    {card.agent ? (
                      <BotAvatar avatar={card.agent} className="size-5" />
                    ) : (
                      <span className="size-5 rounded-full border border-dashed border-muted-foreground/40" />
                    )}
                  </span>
                  <span className="mt-1.5 block text-[14px] leading-snug text-foreground/90">{card.title}</span>
                </button>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}

/** A toolbar dropdown, drawn closed. */
function Filter({ icon, children }: { icon?: React.ReactNode; children: React.ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1 text-[12px] text-muted-foreground">
      {icon}
      {children}
      <ChevronDown className="size-3 text-muted-foreground/70" />
    </span>
  )
}

/* ---------------------------------------------------------------- Focus */

export function FocusView() {
  const [answered, setAnswered] = useState<'once' | 'always' | 'reject' | null>(null)
  return (
    <div className="flex min-w-0 flex-1 flex-col bg-background">
      <TitleBar>
        <span className="text-muted-foreground">acme-web</span>
        <ChevronRight className="size-3 text-muted-foreground/60" />
        <span className="rounded-md bg-secondary px-1.5 py-0.5 text-[12px] text-muted-foreground">main</span>
      </TitleBar>
      <div className="flex h-10 shrink-0 items-end gap-1 border-b border-border/40 px-2 text-[14px]">
        <span className="flex h-9 items-center gap-1.5 px-2 text-muted-foreground">
          <AgentMark agent="codex" size={14} /> Chat
        </span>
        <span className="flex h-9 items-center gap-1.5 border-b-2 border-foreground px-3 font-medium text-foreground">
          <AgentMark agent="codex" size={14} /> Add pdfkit…
          {!answered && <span className="ml-0.5 size-1.5 rounded-full bg-status-warn" />}
        </span>
      </div>
      <div className="mx-auto flex w-full max-w-[46rem] min-h-0 flex-1 flex-col gap-3 overflow-hidden px-6 pt-5">
        <UserBubble>
          Add pdfkit as a dependency so we can render invoice PDFs on the server. Run npm install pdfkit and tell me
          which version was installed.
        </UserBubble>
        <p className="mt-2 text-[14.4px] leading-relaxed text-foreground">
          I’ll check the repository state, then run the requested install and report the resolved version.
        </p>
        <TraceLine
          icon={<Terminal className="size-4" />}
          title="Ran 1 command"
          description={<span className="font-mono text-[12.5px]">git status --short &amp;&amp; cat package.json</span>}
        />
        {answered === null ? (
          <div className="demo-in rounded-xl border border-status-warn/40 bg-background p-3.5">
            <div className="flex items-center gap-2 text-[14px] font-medium text-foreground">
              <ShieldAlert className="size-4 text-status-warn" />
              Allow exec?
            </div>
            <pre className="mt-2.5 rounded-lg border border-border/50 px-3 py-2 font-mono text-[12.5px] text-foreground">
              /bin/zsh -lc &apos;npm install pdfkit&apos;
            </pre>
            <div className="mt-3 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setAnswered('reject')}
                className="inline-flex h-8 items-center rounded-lg px-3 text-[13px] font-medium text-status-error transition-colors hover:bg-accent-hover"
              >
                Reject
              </button>
              <button
                type="button"
                onClick={() => setAnswered('always')}
                className="inline-flex h-8 items-center rounded-lg bg-secondary px-3 text-[13px] font-medium text-foreground transition-colors hover:bg-secondary-hover"
              >
                Always allow
              </button>
              <button
                type="button"
                onClick={() => setAnswered('once')}
                className="inline-flex h-8 items-center rounded-lg bg-brand-fill px-3 text-[13px] font-medium text-white transition-opacity hover:opacity-90"
              >
                Allow once
              </button>
            </div>
            <p className="mt-2 text-right text-[12px] text-muted-foreground">
              Always allow: <span className="font-mono">npm install *</span> · Saved to{' '}
              <span className="font-mono">~/.codex/rules/default.rules</span>
            </p>
          </div>
        ) : answered === 'reject' ? (
          <p className="demo-in text-[14.4px] leading-relaxed text-foreground">
            Understood, I didn’t install anything. Tell me if you’d rather vendor a PDF library or render on the client.
          </p>
        ) : (
          <>
            <TraceLine
              icon={<Terminal className="size-4" />}
              title={answered === 'always' ? 'Allowed npm install * for this repo' : 'Allowed once'}
              description={<span className="font-mono text-[12.5px]">npm install pdfkit</span>}
            />
            <p className="demo-in text-[14.4px] leading-relaxed text-foreground">
              Installed <span className="font-mono text-[0.9em]">pdfkit@0.17.2</span> and added it to{' '}
              <span className="font-mono text-[0.9em]">dependencies</span> in package.json.
            </p>
          </>
        )}
        {answered === null && (
          <div className="flex items-center gap-2 text-[13px] text-muted-foreground">
            <CircleHelp className="size-4" /> Waiting for your input
          </div>
        )}
      </div>
      <div className="mx-auto w-full max-w-[46rem] px-6 pb-4">
        <Composer
          placeholder="Ask anything, @ to mention files, / to use commands…"
          value=""
          busy={answered === null}
        />
      </div>
    </div>
  )
}
