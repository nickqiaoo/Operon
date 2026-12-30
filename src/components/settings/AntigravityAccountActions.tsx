import { useChatApi } from '@/lib/chat-api-context'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Loader2 } from 'lucide-react'
import { FormattedMessage } from 'react-intl'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { aiUsageKeys } from '@/lib/chat-queries'
import { providerKeys, useAntigravityAuthStatus } from '@/lib/provider-queries'

type AccountAction = 'login' | 'logout' | 'switch'

export function AntigravityAccountActions() {
  const api = useChatApi()
  const queryClient = useQueryClient()
  const status = useAntigravityAuthStatus()

  const { mutate: changeAccount, isPending: pending } = useMutation({
    mutationFn: (action: AccountAction) => api.antigravityAuthAction(action),
    onSuccess: (_result, action) => {
      toast.success(action === 'logout' ? 'Signed out of Antigravity.' : 'Google sign-in completed.')
    },
    onError: (error) => {
      toast.error(error instanceof Error ? error.message : String(error))
    },
    // Runs on failure too: switching may sign out before the new sign-in fails.
    onSettled: async (_result, error, action) => {
      const signedIn = !error && action !== 'logout'
      // Drops the old account's reading and loads the new one.
      void queryClient.resetQueries({ queryKey: aiUsageKeys.antigravity(), exact: true })
      const models = { queryKey: providerKeys.models('antigravity'), exact: true }
      await queryClient.cancelQueries(models)
      await Promise.all([
        queryClient.invalidateQueries({ ...models, refetchType: signedIn ? 'active' : 'none' }),
        queryClient.invalidateQueries({ queryKey: providerKeys.antigravityAuth() }),
      ])
    },
  })

  return (
    <section className="space-y-2 border-t border-border/40 pt-5">
      <h2 className="text-sm font-semibold">
        <FormattedMessage id="settings.antigravity.account" defaultMessage="Google account" />
      </h2>
      <p className="text-xs text-muted-foreground">
        <FormattedMessage
          id="settings.antigravity.sharedSignIn"
          defaultMessage="Shared with the agy CLI: signing in or out here also applies in your terminal."
        />
      </p>
      {status.data ? (
        <div className="flex flex-wrap gap-2" aria-busy={pending}>
          {status.data.signedIn ? (
            <Button
              size="sm"
              variant="secondary"
              className="h-8"
              disabled={pending}
              onClick={() => changeAccount('switch')}
            >
              <FormattedMessage id="settings.antigravity.switch" defaultMessage="Switch account" />
            </Button>
          ) : (
            <Button
              size="sm"
              variant="secondary"
              className="h-8"
              disabled={pending}
              onClick={() => changeAccount('login')}
            >
              <FormattedMessage id="settings.antigravity.signIn" defaultMessage="Sign in with Google" />
            </Button>
          )}
          {status.data.signedIn && (
            <Button
              size="sm"
              variant="ghost"
              className="h-8"
              disabled={pending}
              onClick={() => changeAccount('logout')}
            >
              <FormattedMessage id="web.auth.signOut" defaultMessage="Sign out" />
            </Button>
          )}
        </div>
      ) : status.isError ? (
        <div className="flex items-center gap-2 text-xs text-destructive">
          {status.error.message}
          <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => void status.refetch()}>
            <FormattedMessage id="common.retry" defaultMessage="Retry" />
          </Button>
        </div>
      ) : (
        <div className="flex items-center gap-2 text-muted-foreground text-sm">
          <Loader2 className="h-4 w-4 animate-spin" />
          <FormattedMessage id="common.loading" defaultMessage="Loading…" />
        </div>
      )}
    </section>
  )
}
