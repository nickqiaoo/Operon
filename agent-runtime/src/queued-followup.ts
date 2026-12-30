import { inputText } from './utils/agent-input.js'
import { addUsage } from './utils/add-usage.js'
import { STOPPED_EXECUTION_WAIT_MS, settledWithin } from './utils/settled-within.js'
import {
  RuntimeInjectionUnavailableError,
  type AgentInput,
  type InjectOptions,
  type InputDeliveryReceipt,
  type RuntimeStreamPart,
  type SendOptions,
} from './types.js'

type FinishPart = Extract<RuntimeStreamPart, { type: 'finish' }>
type ErrorPart = Extract<RuntimeStreamPart, { type: 'error' }>

/** Input for another turn on the same stream, and the messages the stream should mark as read there. */
export interface QueuedInput {
  input: AgentInput
  injected: Array<{ id: string; text: string }>
}

type FinishReader = (finish: FinishPart | undefined) => QueuedInput | undefined

interface Run {
  stopped: boolean
  pending: QueuedInput[]
  /** Works out what goes next once the current turn has ended (see `continueWith`). */
  continuation?: FinishReader
  settled: Promise<void>
}

function stop(run: Run): void {
  run.stopped = true
  run.pending = []
  run.continuation = undefined
}

/** Compatibility only for protocols without a native followup API (Codex/ACP).
 * Keeps subsequent prompts on the caller's existing stream. Native queues do not use this.
 */
export class QueuedFollowup {
  private current: Run | undefined

  accept(input: AgentInput, options?: InjectOptions): InputDeliveryReceipt {
    const run = this.current
    if (!run || run.stopped) throw new RuntimeInjectionUnavailableError('No active execution for followup')
    run.pending.push({ input, injected: options?.id ? [{ id: options.id, text: inputText(input) }] : [] })
    return { delivery: 'accepted', mode: 'followup', ...(options?.id ? { id: options.id } : {}) }
  }

  /** Take a queued input back out by its message id; undefined once it has been sent. */
  withdraw(id: string): QueuedInput | undefined {
    const pending = this.current?.pending ?? []
    const index = pending.findIndex(({ injected }) => injected.some((message) => message.id === id))
    return index === -1 ? undefined : pending.splice(index, 1)[0]
  }

  /**
   * Go on with another turn once the current one ends, ahead of anything queued.
   * `take` runs at that point, so it can see how the turn ended. Returns the undo,
   * or undefined when nothing is running.
   */
  continueWith(take: FinishReader): (() => void) | undefined {
    const run = this.current
    if (!run || run.stopped) return undefined
    run.continuation = take
    return () => {
      if (run.continuation === take) run.continuation = undefined
    }
  }

  get continuing(): boolean {
    return !!this.current?.continuation
  }

  cancel(): void {
    if (this.current) stop(this.current)
  }

  async *run(
    input: AgentInput,
    options: SendOptions | undefined,
    send: (
      input: AgentInput,
      options: SendOptions | undefined,
      canContinue: () => boolean,
    ) => AsyncIterable<RuntimeStreamPart>,
  ): AsyncIterable<RuntimeStreamPart> {
    const previous = this.current
    let settle!: () => void
    const run: Run = {
      stopped: false,
      pending: [],
      settled: new Promise<void>((resolve) => {
        settle = resolve
      }),
    }
    this.current = run
    const abort = () => stop(run)
    // A provider's automatic continuation must yield to input the caller queued
    // for this run, or to a new run that has replaced it.
    const canContinue = () => !run.stopped && !run.pending.length && !run.continuation
    options?.signal?.addEventListener('abort', abort, { once: true })
    let started = false
    let finish: FinishPart | undefined
    let totalUsage: FinishPart['totalUsage'] | undefined
    let deferredError: ErrorPart | undefined
    try {
      if (previous) {
        stop(previous)
        await settledWithin(previous.settled, STOPPED_EXECUTION_WAIT_MS)
      }
      let next: AgentInput | undefined = input
      while (next !== undefined && !run.stopped && !options?.signal?.aborted) {
        finish = undefined
        try {
          for await (const part of send(next, options, canContinue)) {
            if (part.type === 'start') {
              if (started) continue
              started = true
            }
            if (part.type === 'finish') {
              totalUsage = totalUsage ? addUsage(totalUsage, part.totalUsage) : part.totalUsage
              finish = { ...part, totalUsage }
              continue
            }
            // An error chunk ends the client's stream, so it waits until the queued input has run.
            if (part.type === 'error') {
              deferredError ??= part
              continue
            }
            if (part.type === 'abort') stop(run)
            yield part
          }
        } catch (error) {
          if (!run.pending.length && !run.continuation) throw error
          deferredError ??= { type: 'error', error }
        }
        const take = run.continuation
        run.continuation = undefined
        const queued: QueuedInput | undefined = run.stopped ? undefined : (take?.(finish) ?? run.pending.shift())
        next = queued?.input
        for (const message of queued?.injected ?? []) yield { type: 'injected-input', ...message }
      }
      stop(run)
      if (deferredError) yield deferredError
      if (finish) yield finish
    } finally {
      if (this.current === run) this.current = undefined
      stop(run)
      settle()
      options?.signal?.removeEventListener('abort', abort)
    }
  }
}
