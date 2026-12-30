import { useEffect, useRef, useState, type RefObject } from 'react'
import type { UiProgram } from '@shared/ui-program'
import { validateUi, type UiElement } from './catalog'
import { readUiFrame, type UiInput, type UiRequest, type UiResponse, type UiState } from './frame'
import UiWorker from './runtime.worker?worker'

// Virtualization and streaming Markdown can unmount a block. Remember only
// bounded scalar inputs, keyed by the server's unique block id, for this tab.
const inputs = new Map<string, UiState>()

function hasControl(element: UiElement): boolean {
  return (
    element.type === 'slider' ||
    element.type === 'checkbox' ||
    (element.type === 'button' && element.children.length > 0) ||
    element.children.some(hasControl)
  )
}

type View = { id: string; elements: UiElement[]; dispatch: (event: UiInput) => void }

function start(id: string, show: (view?: View) => void) {
  const worker = new UiWorker()
  let revision = 0
  let stopped = false
  let ready = false
  let active = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let next: UiProgram | undefined
  const events: UiInput[] = []

  function stop() {
    stopped = true
    clearTimeout(timer)
    worker.terminate()
  }
  function fail() {
    stop()
    show()
  }
  // One outstanding operation. Dragging a slider and streaming a long reply
  // cannot build a backlog of obsolete values or source revisions.
  function send(request: UiRequest) {
    timer = setTimeout(fail, ready ? 750 : 5_000)
    worker.postMessage(request)
  }
  function flush() {
    if (stopped || timer) return
    const input = events.shift()
    if (input) send({ revision, input })
    else if (next) {
      revision = next.revision
      send({ revision, program: next.program, state: ready ? undefined : inputs.get(id) })
      next = undefined
    }
  }
  function dispatch(input: UiInput) {
    if (stopped || events.length >= 32) return
    if (typeof input.value === 'number' && events.at(-1)?.key === input.key) events.pop()
    events.push(input)
    flush()
  }
  worker.onerror = worker.onmessageerror = fail
  worker.onmessage = ({ data }: MessageEvent<UiResponse>) => {
    if (stopped || data.revision !== revision) return
    clearTimeout(timer)
    timer = undefined
    ready = true
    try {
      const { nodes, state } = readUiFrame(data.frame)
      const { elements, diagnostics } = validateUi(nodes)
      if (!diagnostics.length && elements.length && (active || elements.some(hasControl))) {
        active = true
        inputs.delete(id)
        inputs.set(id, state)
        if (inputs.size > 64) inputs.delete(inputs.keys().next().value!)
        show({ id, elements, dispatch })
      } else show()
      flush()
    } catch {
      fail()
    }
  }
  return {
    stop,
    update(program: UiProgram) {
      if (program.revision <= (next?.revision ?? revision)) return
      next = program
      flush()
    },
  }
}

export function useUiProgram(root: RefObject<HTMLElement | null>, program?: UiProgram) {
  const id = program?.id
  const [visible, setVisible] = useState(typeof IntersectionObserver === 'undefined')
  const [view, setView] = useState<View>()
  const session = useRef<ReturnType<typeof start>>(undefined)

  useEffect(() => {
    if (!id || !root.current || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting), { rootMargin: '240px' })
    observer.observe(root.current)
    return () => observer.disconnect()
  }, [id, root])

  useEffect(() => {
    if (!id || !visible || typeof Worker === 'undefined') return
    try {
      session.current = start(id, setView)
    } catch {
      return
    }
    return () => {
      session.current?.stop()
      session.current = undefined
      setView(undefined)
    }
  }, [id, visible])

  useEffect(() => {
    if (program) session.current?.update(program)
  }, [program, visible])

  return visible && view?.id === id ? view : undefined
}
