import { useState } from 'react'
import {
  CalendarClock,
  Check,
  ChevronRight,
  CircleDot,
  CircleHelp,
  FolderClosed,
  History,
  Loader2,
  NotebookText,
  Pencil,
  Pin,
  ShieldAlert,
  Plus,
  Sparkles,
  Terminal,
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
    { label: 'Projects', value: 'Invoice PDFs' },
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
          <p className="text-[13px] font-semibold text-foreground">Connections</p>
          <div className="mt-2 flex items-center gap-2 text-[12.5px]">
            <span className="size-1.5 rounded-full bg-accent-green" />
            <span className="text-foreground">Slack</span>
            <span className="text-muted-foreground">· private chat</span>
          </div>
        </div>
        <div className="mt-3 divide-y divide-border/40 border-t border-border/40">
          {rows.map(row => (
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
          ].map(item => (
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
  repo: string
  agent?: BotAvatarId
  tag?: string
}

const COLUMNS: { name: string; icon: React.ReactNode; cards: Card[] }[] = [
  {
    name: 'Todo',
    icon: <CircleDot className="size-3.5 text-muted-foreground" />,
    cards: [
      {
        id: 'api-server #2',
        title: 'Rotate API keys without downtime',
        repo: 'api-server',
      },
      {
        id: 'acme-web #9',
        title: 'Partial payments for invoices',
        repo: 'acme-web',
        tag: 'Designing',
      },
    ],
  },
  {
    name: 'In Progress',
    icon: <Loader2 className="size-3.5 text-status-warn" />,
    cards: [
      {
        id: 'acme-web #6',
        title: 'Void an invoice from the API',
        repo: 'acme-web',
        agent: 'sprout',
      },
      {
        id: 'acme-web #4',
        title: 'CSV export for the monthly revenue report',
        repo: 'acme-web',
        agent: 'antenna',
      },
      {
        id: 'api-server #1',
        title: 'Rate-limit requests per API key',
        repo: 'api-server',
        agent: 'sprout',
      },
    ],
  },
  {
    name: 'In Review',
    icon: <CircleDot className="size-3.5 text-[#8b5cf6]" />,
    cards: [
      {
        id: 'acme-web #5',
        title: 'Show amounts in the customer’s currency',
        repo: 'acme-web',
        agent: 'sprout',
      },
      {
        id: 'acme-web #2',
        title: 'Share one total helper across invoices and refunds',
        repo: 'acme-web',
        agent: 'fox',
      },
      {
        id: 'acme-web #3',
        title: 'Test the payment webhook handler',
        repo: 'acme-web',
        agent: 'sprout',
      },
    ],
  },
  {
    name: 'Done',
    icon: <Check className="size-3.5 text-status-ok" />,
    cards: [
      {
        id: 'api-server #3',
        title: 'Document the /v1/invoices endpoint',
        repo: 'api-server',
        agent: 'antenna',
      },
      {
        id: 'acme-web #7',
        title: 'Move invoices from memory to SQLite',
        repo: 'acme-web',
        agent: 'fox',
      },
    ],
  },
]

export function BoardView() {
  const [picked, setPicked] = useState<string | null>(null)
  return (
    <div className="flex min-w-0 flex-1 flex-col bg-background">
      <TitleBar>
        <span className="font-medium text-foreground">Board</span>
        <span className="flex-1" />
        <span className="inline-flex h-7 items-center gap-1.5 rounded-lg bg-secondary px-2.5 text-[13px] font-medium text-foreground">
          <Plus className="size-3.5" /> New task
        </span>
      </TitleBar>
      <div className="grid min-h-0 flex-1 grid-cols-4 gap-3 px-4 pt-1 pb-4">
        {COLUMNS.map(column => (
          <div
            key={column.name}
            className="flex min-h-0 flex-col rounded-xl border border-border/50 bg-muted/20 p-2 dark:border-border/35"
          >
            <div className="flex items-center gap-1.5 px-1.5 pt-0.5 pb-2 text-[13px] font-medium text-foreground">
              {column.icon}
              {column.name}
              <span className="font-normal text-muted-foreground">{column.cards.length}</span>
            </div>
            <div className="space-y-2">
              {column.cards.map(card => (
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
                  <span className="flex items-center gap-1.5 text-[11.5px] text-muted-foreground">
                    {card.id}
                    <span className="flex-1" />
                    {card.agent && <BotAvatar avatar={card.agent} className="size-4" />}
                  </span>
                  <span className="mt-1 block text-[13px] leading-snug text-foreground">{card.title}</span>
                  {card.tag && (
                    <span className="mt-2 inline-flex h-5 items-center rounded-md bg-status-info/10 px-1.5 text-[11px] font-medium text-status-info">
                      {card.tag}
                    </span>
                  )}
                </button>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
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
