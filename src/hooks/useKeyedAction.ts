import { useMutation } from '@tanstack/react-query'

/**
 * For a page with several action buttons (one per row, say) that share one spinner and one error line.
 * `run(key, action)` starts an action; `busy` is the key of the one running, or null, and `error` is
 * what the last one failed with. `onDone` is skipped if the page was closed in the meantime.
 */
export function useKeyedAction() {
  const { mutate, isPending, variables, error, reset } = useMutation({
    mutationFn: ({ action }: { key: string; action: () => Promise<unknown> }) => action(),
  })
  return {
    busy: isPending && variables ? variables.key : null,
    error,
    run: (key: string, action: () => Promise<unknown>, onDone?: () => void) =>
      mutate({ key, action }, { onSuccess: onDone }),
    reset,
  }
}
