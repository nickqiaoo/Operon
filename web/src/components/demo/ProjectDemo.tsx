import { useState } from 'react'
import {
  ArrowLeft,
  ArrowUpRight,
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  CircleCheck,
  FileDiff,
  FilePen,
  FileText,
  GitPullRequest,
  LayoutList,
  ListTree,
  Loader2,
  Maximize2,
  PanelBottom,
  PanelRight,
  Plus,
  RotateCcw,
  Shield,
  SquareTerminal,
  Users,
  X,
} from 'lucide-react'
import { cn } from '../../lib/styles'
import { span } from './useClock'
import { AgentMark, Code, Composer, ProjectFolder, StatusPill, Streamed, TraceLine, UserBubble } from './parts'
import { DIFF, DIFF_FILE, PROMPT, THREADS, type Thread } from './script'

/*
 * The Project page, replayed: a request in the main conversation becomes two
 * threads on their own branches and each reports back. A thread opens as its
 * own conversation in the side panel, as in the app; "View diff" opens the
 * change. Timing is a single clock (see useClock); the dispatch form
 * waits for a click, and carries on by itself if nobody clicks.
 */

const T = {
  typeFrom: 700,
  typeTo: 3600,
  send: 3900,
  introFrom: 4500,
  introTo: 6200,
  toolsDone: 7600,
  form: 7900,
  autoStart: 11800,
}

/** Offsets after the threads start. */
const AFTER = {
  working: 400,
  stepA: 2200,
  stepB: 3400,
  doneA: 5600,
  doneB: 7200,
  summaryFrom: 7900,
  summaryTo: 10400,
  end: 11400,
}

export const PROJECT_DEMO_LENGTH = T.autoStart + AFTER.end

export function ProjectDemo({
  time,
  startedAt,
  onStart,
  onReplay,
}: {
  time: number
  /** Demo time at which the threads were started, or null while the form waits. */
  startedAt: number | null
  onStart: () => void
  onReplay: () => void
}) {
  const [panel, setPanel] = useState<Panel>('overview')
  const start = startedAt ?? Infinity
  const after = time - start

  const typed = span(time, T.typeFrom, T.typeTo)
  const sent = time >= T.send
  const composerText = sent ? '' : PROMPT.slice(0, Math.round(PROMPT.length * typed))
  const toolsRunning = time >= T.introTo - 400 && time < T.toolsDone
  const showForm = time >= T.form && after < 0
  const started = after >= 0
  const busy = sent && !(after >= AFTER.summaryTo)
  const ended = after >= AFTER.end

  const threadStatus = (thread: Thread): 'working' | 'done' =>
    after >= (thread.id === 'api' ? AFTER.doneA : AFTER.doneB) ? 'done' : 'working'
  const threadStep = (thread: Thread) => {
    if (threadStatus(thread) === 'done') return thread.result
    return after >= (thread.id === 'api' ? AFTER.stepA : AFTER.stepB) ? thread.step : thread.firstStep
  }

  const working = started ? THREADS.filter((t) => threadStatus(t) === 'working') : []
  const completed = started ? THREADS.filter((t) => threadStatus(t) === 'done') : []

  return (
    <div className="flex h-full min-w-0 flex-1">
      {/* Main conversation */}
      <div className="flex min-w-0 flex-1 flex-col bg-background">
        <div className="flex h-10 shrink-0 items-center gap-1.5 px-4 text-[13px]">
          <span className="text-muted-foreground">Projects</span>
          <ChevronRight className="size-3.5 text-muted-foreground/60" />
          <ProjectFolder className="size-4" />
          <span className="font-medium text-foreground">Invoice PDFs</span>
          <span className="flex-1" />
          {started && working.length > 0 && (
            <span className="demo-in inline-flex h-6 items-center gap-1.5 rounded-full bg-secondary px-2.5 text-[12px] font-medium text-foreground">
              <Loader2 className="size-3.5 animate-spin text-status-info" />
              {working.length} running
            </span>
          )}
        </div>

        <div className="relative min-h-0 flex-1 overflow-hidden">
          {!sent ? (
            <div className="flex h-full flex-col items-center justify-center pb-16 text-center">
              <ProjectFolder className="size-14" />
              <h3 className="mt-4 text-[24px] font-semibold tracking-tight text-foreground">Invoice PDFs</h3>
              <p className="mt-2 max-w-md text-[14px] leading-relaxed text-muted-foreground">
                Describe your goal here. Start a separate thread for work you want to follow independently.
              </p>
              <div className="mt-5 flex gap-2">
                <span className="inline-flex h-8 items-center gap-1.5 rounded-full border border-border/60 px-3 text-[13px] font-medium text-foreground">
                  <Plus className="size-3.5" /> New thread
                </span>
                <span className="inline-flex h-8 items-center gap-1.5 rounded-full border border-border/60 px-3 text-[13px] font-medium text-foreground">
                  <LayoutList className="size-3.5" /> Manage context
                </span>
              </div>
            </div>
          ) : (
            <Transcript>
              <UserBubble>{PROMPT}</UserBubble>

              {time >= T.introFrom && (
                <div className="space-y-2 text-[14.5px] leading-[1.65] text-foreground">
                  <p>
                    <Streamed
                      text="I'll split this into two threads, one per repository, each on its own branch with Codex on GPT-6-Luna."
                      progress={span(time, T.introFrom, T.introTo)}
                    />
                  </p>
                  {time >= T.introTo - 400 && (
                    <TraceLine
                      icon={<ListTree />}
                      title={toolsRunning ? 'Reading project context' : '3 Tool calls'}
                      running={toolsRunning}
                    />
                  )}
                  {time >= T.toolsDone && <TraceLine icon={<Users />} title="Start threads" />}
                </div>
              )}

              {showForm && <DispatchForm onStart={onStart} pulse={time > T.form + 1800} />}

              {started && (
                <div className="space-y-2">
                  {THREADS.map((thread) => (
                    <ThreadReceipt
                      key={thread.id}
                      thread={thread}
                      status={threadStatus(thread)}
                      step={threadStep(thread)}
                      onOpen={() => setPanel(thread.id)}
                      onDiff={() => setPanel('diff')}
                    />
                  ))}
                </div>
              )}

              {after >= AFTER.summaryFrom && (
                <div className="demo-in space-y-2 text-[14.5px] leading-[1.65] text-foreground">
                  <p>
                    <Streamed text={SUMMARY_LEAD} progress={span(after, AFTER.summaryFrom, AFTER.summaryFrom + 1200)} />
                  </p>
                  {after >= AFTER.summaryFrom + 1200 && (
                    <ul className="demo-in list-disc space-y-1 pl-5">
                      <li>
                        <Code>api-server</Code>: <Code>GET /v1/invoices/:id/pdf</Code> renders the line items and the
                        total. <Code>npm test</Code> passed (3 tests).
                      </li>
                      <li>
                        <Code>acme-web</Code>: <Code>GET /invoices/:id</Code> now returns <Code>pdfUrl</Code>.{' '}
                        <Code>npm test</Code> passed (4 tests).
                      </li>
                    </ul>
                  )}
                </div>
              )}

              {ended && (
                <button
                  type="button"
                  onClick={() => {
                    setPanel('overview')
                    onReplay()
                  }}
                  className="demo-in inline-flex h-7 w-fit items-center gap-1.5 rounded-lg px-2 text-[13px] font-medium text-muted-foreground transition-colors hover:bg-accent-hover hover:text-foreground"
                >
                  <RotateCcw className="size-3.5" /> Replay
                </button>
              )}
            </Transcript>
          )}
        </div>

        <Composer
          placeholder="Message the project…"
          value={composerText}
          reserve={sent ? undefined : PROMPT}
          typing={time >= T.typeFrom && !sent}
          busy={busy}
        />
      </div>

      {/* Side panel */}
      <div className="flex w-[330px] shrink-0 flex-col border-l border-border/50 bg-background dark:border-border/35">
        <div className="flex h-10 shrink-0 items-center gap-1 px-2">
          <PanelTab active={panel !== 'diff'} onClick={() => setPanel('overview')}>
            <LayoutList className="size-3.5" /> Overview
          </PanelTab>
          <span className="flex size-7 items-center justify-center text-muted-foreground">
            <GitPullRequest className="size-3.5" />
          </span>
          <span className="flex size-7 items-center justify-center text-muted-foreground">
            <BookOpen className="size-3.5" />
          </span>
          {panel === 'diff' && (
            <PanelTab active onClick={() => setPanel('diff')}>
              <FileDiff className="size-3.5" /> server.ts
              <X
                className="ml-0.5 size-3 text-muted-foreground hover:text-foreground"
                onClick={(event) => {
                  event.stopPropagation()
                  setPanel('overview')
                }}
              />
            </PanelTab>
          )}
          <span className="flex size-7 items-center justify-center text-muted-foreground">
            <Plus className="size-3.5" />
          </span>
          <span className="flex-1" />
          <Maximize2 className="size-3.5 text-muted-foreground" />
          <PanelBottom className="ml-2 size-3.5 text-muted-foreground" />
          <PanelRight className="mr-1 ml-2 size-3.5 text-foreground" />
        </div>

        {panel === 'diff' ? (
          <DiffView />
        ) : panel !== 'overview' ? (
          <ThreadView
            thread={THREADS.find((t) => t.id === panel) ?? THREADS[0]}
            status={threadStatus(THREADS.find((t) => t.id === panel) ?? THREADS[0])}
            step={threadStep(THREADS.find((t) => t.id === panel) ?? THREADS[0])}
            onBack={() => setPanel('overview')}
            onDiff={() => setPanel('diff')}
          />
        ) : (
          <div className="min-h-0 flex-1 overflow-hidden px-4 pt-3">
            {!started ? (
              <div className="flex flex-col items-center pt-10 text-center">
                <span className="flex size-10 items-center justify-center rounded-xl bg-secondary text-muted-foreground">
                  <LayoutList className="size-4" />
                </span>
                <p className="mt-3 text-[14px] font-semibold text-foreground">No threads yet</p>
                <p className="mt-1 max-w-[220px] text-[12.5px] leading-relaxed text-muted-foreground">
                  Start a thread here or ask in the project chat. You can follow its progress here.
                </p>
              </div>
            ) : (
              <>
                <p className="text-[14px] font-semibold text-foreground">
                  Threads <span className="ml-1 font-normal text-muted-foreground">2</span>
                </p>
                {working.length > 0 && (
                  <OverviewGroup label="Working" count={working.length} tone="info">
                    {working.map((t) => (
                      <OverviewRow key={t.id} thread={t} done={false} onClick={() => setPanel(t.id)} />
                    ))}
                  </OverviewGroup>
                )}
                {completed.length > 0 && (
                  <OverviewGroup label="Completed" count={completed.length} tone="muted">
                    {completed.map((t) => (
                      <OverviewRow key={t.id} thread={t} done onClick={() => setPanel(t.id)} />
                    ))}
                  </OverviewGroup>
                )}
              </>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

type Panel = 'overview' | 'diff' | Thread['id']

const SUMMARY_LEAD = 'Both threads are done and their branches are ready for review.'

function Transcript({ children }: { children: React.ReactNode }) {
  // Newest content stays in view: the column is anchored to the bottom.
  return (
    <div className="absolute inset-0 flex flex-col justify-end overflow-hidden">
      <div className="mx-auto flex w-full max-w-[52rem] flex-col gap-4 px-8 pt-4 pb-3">{children}</div>
    </div>
  )
}

function PanelTab({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'inline-flex h-7 items-center gap-1.5 rounded-lg px-2 text-[13px] font-medium transition-colors',
        active ? 'bg-row-selected text-foreground' : 'text-muted-foreground hover:bg-row-hover hover:text-foreground',
      )}
    >
      {children}
    </button>
  )
}

function DispatchForm({ onStart, pulse }: { onStart: () => void; pulse: boolean }) {
  return (
    <div className="demo-in rounded-xl border border-border/60 bg-background p-4 shadow-card dark:border-border/35">
      <div className="flex items-center justify-between">
        <p className="text-[14px] font-semibold text-foreground">Choose who runs these threads</p>
        <span className="text-[12px] text-muted-foreground">Clear all</span>
      </div>
      {THREADS.map((thread, index) => (
        <div key={thread.id} className={cn('flex gap-2.5 pt-3', index > 0 && 'mt-3 border-t border-border/40')}>
          <span className="mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full bg-brand-fill text-white">
            <Check className="size-2.5" strokeWidth={3} />
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-[14px] leading-snug font-semibold text-foreground">{thread.title}</p>
            <p className="mt-1 text-[12px] text-muted-foreground">In a new worktree · {thread.repo}</p>
            <p className="mt-1 line-clamp-2 text-[12px] leading-snug text-muted-foreground">{thread.brief}</p>
            <div className="mt-2 grid grid-cols-3 gap-2">
              {['Codex', 'GPT-6-Luna', "Model's default effort", 'Approve for Me'].map((label, i) => (
                <span
                  key={label}
                  className="inline-flex h-8 min-w-0 items-center gap-2 rounded-lg bg-field px-2.5 text-[13px] text-foreground"
                >
                  {i === 0 && <AgentMark agent="codex" size={14} />}
                  {i === 3 && <Shield className="size-3.5 text-muted-foreground" />}
                  <span className={cn('min-w-0 flex-1 truncate', i === 2 && 'text-muted-foreground')}>{label}</span>
                  <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
                </span>
              ))}
            </div>
          </div>
        </div>
      ))}
      <div className="mt-4 flex items-center justify-between">
        <span className="px-3 text-[14px] font-medium text-foreground">Cancel</span>
        <div className="flex items-center gap-3">
          <span className="text-[12px] text-muted-foreground">2 of 2 selected</span>
          <button
            type="button"
            onClick={onStart}
            className={cn(
              'relative inline-flex h-8 items-center rounded-lg bg-secondary px-3 text-[14px] font-medium text-foreground transition-colors hover:bg-secondary-hover',
              pulse && 'ring-2 ring-brand/40 ring-offset-2 ring-offset-background',
            )}
          >
            Start 2 threads
          </button>
        </div>
      </div>
    </div>
  )
}

function ThreadReceipt({
  thread,
  status,
  step,
  onOpen,
  onDiff,
}: {
  thread: Thread
  status: 'working' | 'done'
  step: string
  onOpen: () => void
  onDiff: () => void
}) {
  return (
    <div className="demo-in w-full max-w-[36rem] rounded-xl border border-border/60 bg-background px-3 py-2.5 shadow-card transition-colors hover:bg-row-hover dark:border-border/35">
      <button type="button" onClick={onOpen} className="group/thread block w-full text-left">
        <div className="flex items-center gap-2">
          <AgentMark agent="codex" size={16} className="text-foreground" />
          <span className="text-[14px] font-semibold text-foreground">Codex</span>
          <span className="flex-1" />
          <StatusPill status={status} />
          <ChevronRight className="size-4 text-muted-foreground transition-transform group-hover/thread:translate-x-0.5" />
        </div>
        <p className="mt-1.5 text-[14px] leading-snug font-semibold text-foreground">{thread.title}</p>
        <p
          className={cn(
            'mt-1 line-clamp-2 text-[12.5px] leading-relaxed text-muted-foreground',
            status === 'working' && 'shimmer',
          )}
        >
          {step}
        </p>
      </button>
      {status === 'done' && (
        <button
          type="button"
          onClick={onDiff}
          className="demo-in mt-2 inline-flex h-7 items-center gap-1.5 rounded-lg bg-secondary px-2 text-[12.5px] text-foreground transition-colors hover:bg-secondary-hover"
        >
          <FileDiff className="size-3.5" />
          View diff · {thread.files} files
          <span className="text-diff-add">+{thread.added}</span>
          <span className="text-diff-remove">−{thread.removed}</span>
        </button>
      )}
    </div>
  )
}

/**
 * A thread opened from its receipt or the overview: its own conversation in the
 * side panel, like ProjectThread in the app (back, title, state, expand).
 */
function ThreadView({
  thread,
  status,
  step,
  onBack,
  onDiff,
}: {
  thread: Thread
  status: 'working' | 'done'
  step: string
  onBack: () => void
  onDiff: () => void
}) {
  const done = status === 'done'
  return (
    <div className="demo-in flex min-h-0 flex-1 flex-col">
      <div className="mx-2 flex shrink-0 items-center gap-2 border-b border-border/40 py-2">
        <button
          type="button"
          onClick={onBack}
          aria-label="Back to overview"
          className="flex size-7 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-accent-hover hover:text-foreground"
        >
          <ArrowLeft className="size-4" />
        </button>
        <div className="min-w-0 flex-1">
          <p className="truncate text-[13px] font-medium text-foreground">{thread.title}</p>
          <p className="truncate text-[12px] text-muted-foreground">
            {done ? 'Done' : 'Working'} · {thread.repoName}
          </p>
        </div>
        <span className="flex size-7 shrink-0 items-center justify-center text-muted-foreground">
          <ArrowUpRight className="size-4" />
        </span>
      </div>
      <div className="relative min-h-0 flex-1">
        <div className="absolute inset-0 flex flex-col justify-end overflow-hidden">
          <div className="flex flex-col gap-3 px-4 pt-4 pb-3 text-[13.5px] leading-relaxed">
            <UserBubble>{thread.brief.replace(/`/g, '')}</UserBubble>
            <div className="flex flex-col gap-1.5">
              <TraceLine
                icon={<FileText />}
                title={
                  done || step !== thread.firstStep ? thread.firstStep.replace('Reading', 'Read') : thread.firstStep
                }
                running={!done && step === thread.firstStep}
              />
              {(done || step !== thread.firstStep) && (
                <TraceLine
                  icon={<FilePen />}
                  title={`Edited ${thread.files} files`}
                  description={
                    <>
                      <span className="text-diff-add">+{thread.added}</span>{' '}
                      <span className="text-diff-remove">−{thread.removed}</span>
                    </>
                  }
                  onClick={onDiff}
                />
              )}
              {!done && step !== thread.firstStep && <TraceLine icon={<SquareTerminal />} title={step} running />}
              {done && <TraceLine icon={<SquareTerminal />} title="Ran npm test" />}
            </div>
            {done && <p className="demo-in text-foreground">{thread.result}</p>}
          </div>
        </div>
      </div>
      <Composer placeholder="Message this thread…" value="" busy={!done} minimal />
    </div>
  )
}

function OverviewGroup({
  label,
  count,
  tone,
  children,
}: {
  label: string
  count: number
  tone: 'info' | 'muted'
  children: React.ReactNode
}) {
  return (
    <div className="mt-4">
      <div className="flex items-center gap-2">
        <span className={cn('text-[13px] font-medium', tone === 'info' ? 'text-status-info' : 'text-muted-foreground')}>
          {label}
        </span>
        <span className="text-[12px] text-muted-foreground">{count}</span>
        <span className="h-px flex-1 bg-border/50" />
      </div>
      <div className="mt-2 space-y-1">{children}</div>
    </div>
  )
}

function OverviewRow({ thread, done, onClick }: { thread: Thread; done: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="demo-in flex w-full gap-2.5 rounded-lg px-1.5 py-1.5 text-left transition-colors hover:bg-row-hover"
    >
      {done ? (
        <CircleCheck className="mt-0.5 size-4 shrink-0 text-status-ok" />
      ) : (
        <Loader2 className="mt-0.5 size-4 shrink-0 animate-spin text-status-info" />
      )}
      <span className="min-w-0 flex-1">
        <span className="line-clamp-2 text-[13px] leading-snug text-foreground">{thread.title}</span>
        <span className="mt-1 flex items-center gap-1.5 text-[12px] text-muted-foreground">
          <AgentMark agent="codex" size={12} />
          GPT-6-Luna · {thread.repoName}
          <span className="flex-1" />
          now
        </span>
      </span>
    </button>
  )
}

function DiffView() {
  return (
    <div className="demo-in min-h-0 flex-1 overflow-hidden">
      <div className="flex items-center gap-2 border-b border-border/40 px-4 py-2 text-[12.5px]">
        <span className="truncate font-mono text-foreground">{DIFF_FILE}</span>
        <span className="flex-1" />
        <span className="font-mono">
          <span className="text-diff-add">+{DIFF.filter((l) => l.kind === 'add').length}</span>{' '}
          <span className="text-diff-remove">−{DIFF.filter((l) => l.kind === 'del').length}</span>
        </span>
      </div>
      <pre className="overflow-hidden py-1 font-mono text-[11.5px] leading-[1.65]">
        {DIFF.map((line, i) => (
          <div
            key={i}
            className={cn(
              'flex px-3 whitespace-pre',
              line.kind === 'add' && 'bg-diff-add-bg',
              line.kind === 'del' && 'bg-diff-remove-bg',
            )}
          >
            <span
              className={cn(
                'w-4 shrink-0 select-none',
                line.kind === 'add'
                  ? 'text-diff-add'
                  : line.kind === 'del'
                    ? 'text-diff-remove'
                    : 'text-muted-foreground/50',
              )}
            >
              {line.kind === 'add' ? '+' : line.kind === 'del' ? '−' : ' '}
            </span>
            <span className={line.kind === 'ctx' ? 'text-muted-foreground' : 'text-foreground'}>{line.text}</span>
          </div>
        ))}
      </pre>
    </div>
  )
}
