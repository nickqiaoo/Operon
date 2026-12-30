import { lazy, type ComponentType, type LazyExoticComponent } from 'react'

const loaders: Array<() => Promise<unknown>> = []

/**
 * A page whose code is fetched on first use rather than with the app. Render it inside a
 * `<Suspense>`: `KeepAliveView` has one.
 */
export function lazyPage<P extends object>(
  load: () => Promise<ComponentType<P>>,
): LazyExoticComponent<ComponentType<P>> {
  loaders.push(load)
  return lazy(async () => ({ default: await load() }))
}

/**
 * Fetch every page once the app is up and idle, one after another, so opening one for the
 * first time does not wait. Returns a stop function.
 */
export function preloadPages(): () => void {
  let stopped = false
  const queue = [...loaders]
  const idle =
    typeof requestIdleCallback === 'function'
      ? (run: () => void) => {
          requestIdleCallback(run, { timeout: 5000 })
        }
      : (run: () => void) => {
          setTimeout(run, 500)
        }
  const next = () => {
    const load = queue.shift()
    if (!load || stopped) return
    // A failed fetch is retried when the page is opened, which is also where it is reported.
    void load()
      .catch(() => undefined)
      .then(() => idle(next))
  }
  idle(next)
  return () => {
    stopped = true
  }
}
