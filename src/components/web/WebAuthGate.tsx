import { useEffect, useEffectEvent, useState } from 'react'
import { useQuery, useQueryClient, useMutation } from '@tanstack/react-query'
import { useIntl, FormattedMessage } from 'react-intl'
import { toast, Toaster } from 'sonner'
import { KeyRound, Loader2, Monitor, LogOut, RefreshCw, Github } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { OperonMark } from './OperonMark'
import { ConnectionStrip, DETAILED_GUIDE_URL } from './LandingIntro'
import { hasNativeTabBar, isNativeApp, NativeShell } from '@/lib/native'
import { MobileStartup } from '@/components/mobile/MobileStartup'
import { useIsMobile } from '@/hooks/useIsMobile'
import { useBackHandler } from '@/hooks/useAndroidBackButton'
import { useNativeShellOverlay } from '@/hooks/useNativeShellOverlay'
import { useThemeStore, applyTheme } from '@/stores/theme-store'
import {
  handleCallback,
  ensureAccessToken,
  isCallbackRoute,
  installNativeAuthListener,
  login,
  reviewerLogin,
  logout,
  setSelectedNode,
  setDocumentNode,
  getSelectedNodeId,
  getSelectedNodeLabel,
  clearSelectedNode,
  deleteAccount,
  getAuthProvider,
  getUserId,
  NODE_OFFLINE_EVENT,
  type CallbackResult,
  type WebNode,
} from '@/lib/web-auth'
import { bootstrapTransport, preferredLanMachine, webMachines } from '@/lib/web-machines'
import { resetNodeScopedCaches } from '@/lib/node-cache-reset'
import { syncAnalyticsIdentity } from '@/lib/analytics'
import { MachineActionsContext, type PairMachineRequest } from './MachineSwitcher'
import { hasRemotePairing } from '@/lib/e2ee/device-store'
import { syncDevicePairings } from '@/lib/e2ee/introductions'
import { delegationKeys, delegationMachinesQuery } from '@/lib/delegation-queries'
import { nodeRequiresPairing } from '@/lib/e2ee/node-mode'
import { PairMachineCard } from './PairMachineCard'
import { SecurePairingCard } from './SecurePairingCard'
import { E2EE_PAIRING_REQUIRED_EVENT } from '@/lib/e2ee/secure-fetch'
import { useDirectInfoSync } from '@/lib/remote-route-queries'
import { useReadEachRender } from '@/hooks/useReadEachRender'
import { isAccountless, listLocalMachines, setAccountless } from '@/lib/remote-route'

type Phase = 'loading' | 'login' | 'picker' | 'pairing' | 'ready'

/**
 * Whether this device has to pair before it can use `nodeId`.
 *
 * A stored key answers it locally and for free. Without one the question
 * belongs to the machine, not to us — see `nodeRequiresPairing`, which exists
 * so a headless node running with E2EE off (the App Store review machine, which
 * has no screen to show a pairing QR on) is reachable at all.
 */
async function pairingRequired(nodeId: string): Promise<boolean> {
  if (await hasRemotePairing(nodeId)) return false
  return nodeRequiresPairing(nodeId)
}

/** The one machine a device new to the account can only mean; null when there is a choice, or one it paired with before. */
async function onlyMachineToPair(nodes: WebNode[]): Promise<WebNode | null> {
  if (isAccountless()) return null
  const usable = nodes.filter((node) => !node.revoked)
  const online = usable.filter((node) => node.online)
  if (online.length !== 1) return null
  const paired = await Promise.all(usable.map((node) => hasRemotePairing(node.nodeId)))
  return paired.includes(true) ? null : online[0]
}

/**
 * Opens the account directly on every screen size: the app picks a machine to
 * talk to (the last one when it is still there) and shows the others beside
 * it, so there is no machine to switch. The picker is only for a first
 * pairing, or when no paired machine is online.
 * Establish routing before mounting the app so no request uses a stale node.
 */
export function WebAuthGate({ children }: { children: React.ReactNode }) {
  const intl = useIntl()
  const mobile = useIsMobile()
  const [phase, setPhase] = useState<Phase>('loading')
  const [nodes, setNodes] = useState<WebNode[]>([])
  const [loadingNodes, setLoadingNodes] = useState(false)
  const [nodesError, setNodesError] = useState<string | null>(null)
  // `ask`: whether to put the question on that machine's screen without another click.
  const [pairingNode, setPairingNode] = useState<{ nodeId: string; label: string; ask: boolean } | null>(null)
  // Another machine being paired from its group in the sidebar, over the app.
  const [pairingOther, setPairingOther] = useState<PairMachineRequest | null>(null)
  // The pairing card covers the app, native bars included.
  useNativeShellOverlay(pairingOther != null, { fullscreen: true })
  useBackHandler(mobile && pairingOther != null, () => setPairingOther(null))
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [deletingAccount, setDeletingAccount] = useState(false)
  const theme = useThemeStore((s) => s.theme)
  // Not held in state: each changes only together with `phase`.
  const signedInWith = useReadEachRender(getAuthProvider)
  const accountless = useReadEachRender(isAccountless)
  const machineLabel = useReadEachRender(getSelectedNodeLabel)

  // Reloading to switch machines replaces the web document, but the native
  // bars survive it. Leave them in place across the phone startup handoff.
  const phoneShell = mobile && (phase === 'loading' || phase === 'ready')
  useEffect(() => {
    if (phoneShell || !hasNativeTabBar()) return
    void NativeShell.setTabBarVisible({ visible: false }).catch(() => {})
    void NativeShell.setTopBar({ mode: 'hidden', title: '', unread: false, interactive: false }).catch(() => {})
  }, [phoneShell])

  // The login/picker phases render WITHOUT mounting <App/>, so App's own theme
  // effect never runs there. Apply the theme here so every gate phase honors the
  // user's choice and auto-adapts to the OS in "system" mode.
  useEffect(() => {
    applyTheme(theme)
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    const onChange = () => {
      if (theme === 'system') applyTheme('system')
    }
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [theme])

  // The machine the app talks to stopped answering. It is fixed for the life of
  // the document, so moving to another online machine means starting over.
  useEffect(() => {
    const onNodeOffline = () => {
      toast.error(intl.formatMessage({ id: 'web.auth.nodeOffline.title', defaultMessage: 'Machine offline' }), {
        id: 'operon-node-offline',
        description: intl.formatMessage(
          {
            id: 'web.auth.nodeOffline.reconnect',
            defaultMessage: 'Open operon on {name}, or reconnect to continue on another machine.',
          },
          {
            name:
              getSelectedNodeLabel() ??
              intl.formatMessage({ id: 'web.auth.machineFallback', defaultMessage: 'machine' }),
          },
        ),
        action: {
          label: intl.formatMessage({ id: 'web.auth.nodeOffline.reconnectAction', defaultMessage: 'Reconnect' }),
          onClick: () => window.location.reload(),
        },
      })
    }
    window.addEventListener(NODE_OFFLINE_EVENT, onNodeOffline)
    return () => window.removeEventListener(NODE_OFFLINE_EVENT, onNodeOffline)
  }, [intl])

  useEffect(() => {
    const onPairingRequired = (event: Event) => {
      const selected = getSelectedNodeId()
      const nodeId = (event as CustomEvent<{ nodeId?: string }>).detail?.nodeId ?? selected
      // Another machine's tree in the sidebar asks for pairing itself; only the
      // selected machine is the whole app.
      if (!nodeId || nodeId !== selected) return
      setPairingNode({ nodeId, label: getSelectedNodeLabel() ?? nodeId.slice(0, 8), ask: false })
      setPhase('pairing')
    }
    window.addEventListener(E2EE_PAIRING_REQUIRED_EVENT, onPairingRequired)
    return () => window.removeEventListener(E2EE_PAIRING_REQUIRED_EVENT, onPairingRequired)
  }, [])

  // Bind analytics to the signed-in account whenever the gate settles on an
  // authenticated phase. Keyed on `phase` rather than done inside `boot()`
  // because sign-in arrives through several paths (boot, the OAuth callback,
  // the native listener, the node picker) that all converge here.
  useEffect(() => {
    if (phase === 'loading') return
    syncAnalyticsIdentity(phase === 'login' ? null : getUserId())
  }, [phase])

  const attachTransport = (machine: Pick<WebNode, 'nodeId' | 'label'>) => {
    const previous = getSelectedNodeId()
    setDocumentNode(machine)
    // Remembered for the next launch, which starts from it when it is online.
    setSelectedNode(machine.nodeId, machine.label || machine.nodeId.slice(0, 8))
    if (previous !== machine.nodeId) resetNodeScopedCaches()
  }

  const startPairing = (machine: Pick<WebNode, 'nodeId' | 'label'>, ask: boolean) => {
    attachTransport(machine)
    setPairingNode({ nodeId: machine.nodeId, label: machine.label || machine.nodeId.slice(0, 8), ask })
    setPhase('pairing')
  }

  /** `signedIn`: the person signed in just now, rather than coming back to the app. */
  const enterApp = async (signedIn = false) => {
    const entry = await webMachines()
      .then(async (available) => {
        setNodes(available)
        const transport = await bootstrapTransport(available, getSelectedNodeId())
        if (transport) attachTransport(transport)
        return { connected: !!transport, first: transport ? null : await onlyMachineToPair(available) }
      })
      .catch((error: unknown) => {
        setNodesError(String(error))
        return { connected: false, first: null }
      })
    if (entry.connected) return setPhase('ready')
    // A new device and one machine: nothing to pick.
    if (entry.first) return startPairing(entry.first, signedIn)
    // First pairing or recovery when no authorized machine is reachable.
    setPhase('picker')
  }

  // Shared by every sign-in that completes without a page navigation: the
  // native deep link below, and the review password form. `boot()` handles the
  // browser's own `/auth/callback` arrival instead, because that one does
  // navigate.
  const advanceAfterSignIn = async (result: CallbackResult) => {
    if (!result.ok) {
      toast.error(intl.formatMessage({ id: 'web.auth.signInFailed', defaultMessage: "Couldn't complete sign-in" }), {
        id: 'operon-signin-failed',
        description: result.reason,
      })
      return setPhase('login')
    }
    await enterApp(true)
  }

  /** `signIn`: how the sign-in this page load came back from went, if it did. */
  const boot = useEffectEvent(async (signIn: CallbackResult | null) => {
    if (signIn && !signIn.ok) {
      // Previously this bounced to the login page with no explanation, which
      // read as "GitHub login just doesn't work" — most often it's a PKCE
      // verifier lost when an installed PWA handed the sign-in to Safari.
      toast.error(intl.formatMessage({ id: 'web.auth.signInFailed', defaultMessage: "Couldn't complete sign-in" }), {
        id: 'operon-signin-failed',
        description:
          signIn.reason ??
          intl.formatMessage({
            id: 'web.auth.signInFailed.desc',
            defaultMessage: 'Try signing in again.',
          }),
      })
      return setPhase('login')
    }
    // Do not hold the last paired desktop behind a token refresh or a cloud directory lookup.
    if (!isAccountless()) {
      const local = await preferredLanMachine()
      if (local) {
        attachTransport(local)
        return setPhase('ready')
      }
      if (!(await ensureAccessToken())) {
        const offline = await preferredLanMachine(true)
        if (!offline) return setPhase('login')
        attachTransport(offline)
        return setPhase('ready')
      }
    }
    await enterApp(signIn?.ok === true)
  })
  // Exactly once: a re-run would replay an already-consumed OAuth code.
  useEffect(() => {
    const signIn = isCallbackRoute() ? handleCallback() : Promise.resolve(null)
    void signIn.then((result) => boot(result))
  }, [])

  // Native sign-in doesn't come back as a navigation — iOS hands the app a
  // `operon://auth/callback` URL while this component stays mounted, so the
  // gate has to advance from an event instead of from `boot()`. No-op on web.
  // The code exchange and the machine list can each take a network round trip
  // after the sheet closes; show the loading card for that instead of leaving
  // the login page sitting there as if nothing happened.
  const onNativeSignIn = useEffectEvent((result: CallbackResult) => {
    void advanceAfterSignIn(result)
  })
  useEffect(() => {
    return installNativeAuthListener(
      (result) => onNativeSignIn(result),
      () => setPhase('loading'),
    )
  }, [])

  const loadNodes = () => {
    setLoadingNodes(true)
    setNodesError(null)
    if (isAccountless()) {
      // Reachable or not is the machine's to say once picked; list them all.
      setNodes(listLocalMachines().map((machine) => ({ ...machine, online: true, revoked: false })))
      setLoadingNodes(false)
      return
    }
    // Revoked nodes are dropped rather than listed as unpickable: signing a
    // machine out is meant to remove it, and a row that can only be looked at
    // reads as an error. They stay in the broker's response for
    // MobileMoreScreen, which has to tell a user their *selected* machine was
    // revoked.
    webMachines()
      .then(setNodes)
      .catch((error: unknown) => setNodesError(error instanceof Error ? error.message : String(error)))
      .finally(() => setLoadingNodes(false))
  }

  const pick = async (n: WebNode) => {
    attachTransport(n)
    // Deciding what comes next can take a tunnel round trip now, and a picker
    // that keeps rendering after the tap reads as one that didn't register it.
    setPhase('loading')
    if (!(await pairingRequired(n.nodeId))) return setPhase('ready')
    startPairing(n, true)
  }

  /** Use this device without an account over a direct connection. */
  const startAccountless = () => {
    setAccountless(true)
    clearSelectedNode()
    void enterApp()
  }

  /** A new machine, met by pairing with it (no account): no picker entry to start from. */
  const pairNewMachine = () => {
    setPairingNode(null)
    setPhase('pairing')
  }

  const runDeleteAccount = async () => {
    setDeletingAccount(true)
    // A success navigates away, so only the failure needs anything rendered.
    if (await deleteAccount()) return
    setDeletingAccount(false)
    setConfirmDelete(false)
    toast.error(
      intl.formatMessage({
        id: 'web.auth.deleteAccount.failed',
        defaultMessage: "Couldn't delete your account. Try again.",
      }),
    )
  }

  const backToPicker = () => {
    clearSelectedNode()
    // This path swaps the node without reloading, so nothing else drops the
    // caches keyed on the old node's ids.
    resetNodeScopedCaches()
    setNodes([])
    setPhase('picker')
    loadNodes()
  }

  if (phase === 'ready') {
    return (
      <MachineActionsContext.Provider
        value={{
          label: machineLabel ?? intl.formatMessage({ id: 'web.auth.machineFallback', defaultMessage: 'machine' }),
          onSignOut: logout,
          onPairMachine: setPairingOther,
        }}
      >
        <MachineSync />
        {children}
        {pairingOther && (
          <div className="fixed inset-0 z-50 overflow-auto bg-background">
            <PairMachineCard
              key={pairingOther.nodeId}
              nodeId={pairingOther.nodeId}
              nodeLabel={pairingOther.label}
              ask
              backLabel={intl.formatMessage({ id: 'web.auth.pairOther.cancel', defaultMessage: 'Cancel' })}
              onPaired={() => {
                const done = pairingOther.onPaired
                setPairingOther(null)
                done()
              }}
              onBack={() => setPairingOther(null)}
            />
          </div>
        )}
      </MachineActionsContext.Provider>
    )
  }

  // The app's own <Toaster/> only mounts once the gate is ready, so every phase
  // before that needs one of its own — without it a failed sign-in's toast is
  // never shown and the login page just sits there.
  const gateToaster = (
    <Toaster
      position="top-center"
      theme={theme}
      mobileOffset={{ top: 'calc(env(safe-area-inset-top) + 0.75rem)', right: '1rem', left: '1rem' }}
    />
  )

  if (phase === 'login') {
    return (
      <>
        {gateToaster}
        <LoginLanding onSignedIn={advanceAfterSignIn} onAccountless={startAccountless} />
      </>
    )
  }

  if (phase === 'pairing' && pairingNode) {
    return (
      <>
        {gateToaster}
        <PairMachineCard
          key={pairingNode.nodeId}
          nodeId={pairingNode.nodeId}
          nodeLabel={pairingNode.label}
          ask={pairingNode.ask}
          onPaired={() => setPhase('ready')}
          onBack={backToPicker}
        />
      </>
    )
  }

  if (phase === 'pairing') {
    return (
      <>
        {gateToaster}
        <SecurePairingCard
          nodeLabel={intl.formatMessage({ id: 'web.auth.accountless.yourMachine', defaultMessage: 'your machine' })}
          onPaired={(machine) => {
            attachTransport(machine)
            setPhase('ready')
          }}
          onBack={backToPicker}
          backLabel={intl.formatMessage({ id: 'common.cancel', defaultMessage: 'Cancel' })}
        />
      </>
    )
  }

  // Let the phone navigate while we establish routing. Keep machine-scoped
  // stores, streams and conversation data unmounted until the transport is ready.
  if (mobile && phase === 'loading') {
    return (
      <>
        {gateToaster}
        <MobileStartup />
      </>
    )
  }

  return (
    <>
      {gateToaster}
      <div className="flex min-h-screen items-center justify-center bg-background p-6">
        <div className="w-full max-w-sm space-y-5 rounded-xl border border-border/50 bg-muted/10 p-6">
          <div className="flex items-center gap-2.5">
            <OperonMark className="h-7 w-7" />
            <div className="space-y-0.5">
              <div className="logo text-sm uppercase text-foreground">operon</div>
              <p className="text-xs text-muted-foreground">
                {phase === 'picker'
                  ? intl.formatMessage({
                      id: 'web.auth.chooseMachine',
                      defaultMessage: 'Choose a machine to control',
                    })
                  : intl.formatMessage({ id: 'web.auth.loading', defaultMessage: 'Loading…' })}
              </p>
            </div>
          </div>

          {phase === 'loading' && (
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" />
              {intl.formatMessage({ id: 'web.auth.loading', defaultMessage: 'Loading…' })}
            </div>
          )}

          {phase === 'picker' && (
            <div className="space-y-3">
              {loadingNodes ? (
                <div className="flex items-center gap-2 text-sm text-muted-foreground">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  {intl.formatMessage({ id: 'web.auth.loadingMachines', defaultMessage: 'Loading machines…' })}
                </div>
              ) : nodesError ? (
                <div
                  role="alert"
                  className="space-y-2 rounded-lg border border-border/50 p-4 text-xs text-muted-foreground"
                >
                  <p className="font-medium text-foreground">
                    <FormattedMessage id="web.machines.loadFailed" defaultMessage="Couldn't load machines" />
                  </p>
                  <p>{nodesError}</p>
                </div>
              ) : nodes.length === 0 && accountless ? (
                <div className="space-y-2 rounded-lg border border-dashed border-border/50 p-4 text-xs text-muted-foreground">
                  <p>
                    {isNativeApp()
                      ? intl.formatMessage({
                          id: 'web.auth.accountless.localSetup',
                          defaultMessage:
                            'On your computer, open Settings → Remote. Turn on Local Network or Tailscale, then select Pair device. Scan the code here.',
                        })
                      : intl.formatMessage({
                          id: 'web.auth.accountless.empty',
                          defaultMessage:
                            'No machines yet. Turn on Tailscale on this device and on your computer. On the computer, open Settings → Remote, enable Direct connections (Tailscale), then show a pairing code and scan it here.',
                        })}
                  </p>
                </div>
              ) : nodes.length === 0 ? (
                <div className="space-y-2 rounded-lg border border-dashed border-border/50 p-4 text-xs text-muted-foreground">
                  <p>
                    {intl.formatMessage({
                      id: 'web.auth.noMachines',
                      defaultMessage:
                        'No machines yet. Open the operon app on your computer and connect it to the SaaS, then refresh.',
                    })}
                  </p>
                  {/* GitHub and Apple are deliberately separate accounts, so an
                      empty list is just as likely to mean "signed in the other
                      way" as "never paired a machine". Saying so here is the
                      whole mitigation — there is no automatic linking to fall
                      back on. Omitted when we don't know which button was used
                      (a session predating that being recorded), since naming the
                      wrong one sends the user in a circle. */}
                  {signedInWith && (
                    <p className="border-t border-border/40 pt-2">
                      {intl.formatMessage(
                        {
                          id: 'web.auth.noMachines.otherProvider',
                          defaultMessage:
                            'You are signed in with {current}. Signing in with {other} creates a separate account — if you paired your machine that way, sign out and use {other} instead.',
                        },
                        {
                          current: signedInWith === 'apple' ? 'Apple' : 'GitHub',
                          other: signedInWith === 'apple' ? 'GitHub' : 'Apple',
                        },
                      )}
                    </p>
                  )}
                </div>
              ) : (
                <div className="space-y-1.5">
                  {nodes.map((n) => (
                    <button
                      key={n.nodeId}
                      disabled={!n.online}
                      onClick={() => void pick(n)}
                      className="flex w-full items-center gap-2.5 rounded-lg border border-border/50 bg-background/40 p-3 text-left transition-colors hover:bg-row-hover disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <Monitor className="h-4 w-4 shrink-0 text-muted-foreground" />
                      <span className="flex-1 truncate text-sm">{n.label || n.nodeId.slice(0, 8)}</span>
                      <span className={`text-xs ${n.online ? 'text-status-ok' : 'text-muted-foreground'}`}>
                        {accountless
                          ? intl.formatMessage({ id: 'web.auth.accountless.direct', defaultMessage: 'Direct' })
                          : n.online
                            ? intl.formatMessage({ id: 'web.auth.status.online', defaultMessage: 'online' })
                            : intl.formatMessage({ id: 'web.auth.status.offline', defaultMessage: 'offline' })}
                      </span>
                    </button>
                  ))}
                </div>
              )}
              {accountless && (
                <Button size="sm" variant="secondary" className="h-8 w-full gap-1.5" onClick={pairNewMachine}>
                  <KeyRound className="h-3.5 w-3.5" />
                  {intl.formatMessage({ id: 'web.auth.accountless.pair', defaultMessage: 'Pair a machine' })}
                </Button>
              )}
              <div className="flex items-center justify-between pt-1">
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-7 gap-1.5 text-xs"
                  disabled={loadingNodes}
                  onClick={() => loadNodes()}
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  {nodesError
                    ? intl.formatMessage({ id: 'common.retry', defaultMessage: 'Retry' })
                    : intl.formatMessage({ id: 'web.auth.refresh', defaultMessage: 'Refresh' })}
                </Button>
                <Button size="sm" variant="ghost" className="h-7 gap-1.5 text-xs" onClick={() => logout()}>
                  <LogOut className="h-3.5 w-3.5" />
                  {accountless
                    ? intl.formatMessage({ id: 'web.auth.accountless.leave', defaultMessage: 'Use an account instead' })
                    : intl.formatMessage({ id: 'web.auth.signOut', defaultMessage: 'Sign out' })}
                </Button>
              </div>

              {/*
                Deleting the account has to be reachable from inside the app
                (Guideline 5.1.1(v)), and the copy in MobileMoreScreen is not:
                that screen lives behind a selected machine, so an account with no
                machines — a brand-new one, or one whose machines were revoked —
                stops here with sign-out as its only exit. Same flow, same
                wording, one confirmation step, kept visually quiet so it doesn't
                compete with picking a machine.
              */}
              {accountless ? null : confirmDelete ? (
                <div className="space-y-2 rounded-lg border border-border/40 bg-muted/10 p-3">
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    {intl.formatMessage({
                      id: 'web.auth.deleteAccount.confirm',
                      defaultMessage:
                        'This permanently removes your account, unpairs every machine, and cannot be undone. Files and projects on your machines are not touched.',
                    })}
                  </p>
                  <div className="flex items-center gap-2">
                    <Button
                      size="sm"
                      variant="destructive"
                      className="h-8 gap-1.5"
                      disabled={deletingAccount}
                      onClick={() => void runDeleteAccount()}
                    >
                      {deletingAccount && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                      {intl.formatMessage({ id: 'web.auth.deleteAccount', defaultMessage: 'Delete account' })}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-7 gap-1.5 text-xs"
                      disabled={deletingAccount}
                      onClick={() => setConfirmDelete(false)}
                    >
                      {intl.formatMessage({ id: 'common.cancel', defaultMessage: 'Cancel' })}
                    </Button>
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmDelete(true)}
                  className="w-full text-center text-xs text-muted-foreground underline-offset-4 hover:text-destructive hover:underline"
                >
                  {intl.formatMessage({ id: 'web.auth.deleteAccount', defaultMessage: 'Delete account' })}
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </>
  )
}

/**
 * Desktop / tablet sign-in: one centered column on a quiet canvas — brand,
 * the auth card, a compact "how it connects" strip, then footer links.
 *
 * It used to be a two-column page (a long product intro on the left, the
 * buttons alone in a right rail); the rail read as empty and the intro as an
 * article nobody came here to read. The pitch lives on the marketing site.
 * The outer container owns its own scroll because the global `body` is
 * `overflow:hidden` (for the app shell).
 */
interface LoginProps {
  onSignedIn: (result: CallbackResult) => void | Promise<void>
  /** Pair and connect directly without an account. */
  onAccountless: () => void
}

function LoginLanding({ onSignedIn, onAccountless }: LoginProps) {
  const intl = useIntl()
  const isMobile = useIsMobile()

  if (isMobile) return <MobileLogin onSignedIn={onSignedIn} onAccountless={onAccountless} />

  return (
    <div className="relative h-[100dvh] overflow-y-auto bg-background">
      {/* Backdrop: a faint grid fading out from the top, under one soft pool of
          brand color — gives the page a center without competing with the card. */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0"
        style={{
          backgroundImage:
            'linear-gradient(to right, color-mix(in srgb, var(--color-foreground) 4%, transparent) 1px, transparent 1px), linear-gradient(to bottom, color-mix(in srgb, var(--color-foreground) 4%, transparent) 1px, transparent 1px)',
          backgroundSize: '48px 48px',
          maskImage: 'radial-gradient(ellipse 70% 55% at 50% 0%, #000 30%, transparent 100%)',
          WebkitMaskImage: 'radial-gradient(ellipse 70% 55% at 50% 0%, #000 30%, transparent 100%)',
        }}
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 h-[480px]"
        style={{
          background:
            'radial-gradient(40% 60% at 50% 0%, color-mix(in srgb, var(--color-brand) 14%, transparent) 0%, transparent 100%)',
        }}
      />

      <div className="relative flex min-h-full flex-col items-center px-6 pt-[calc(env(safe-area-inset-top)+4rem)] pb-8">
        <div className="flex w-full max-w-[380px] flex-1 flex-col justify-center gap-8 py-8">
          <header className="flex flex-col items-center gap-4 text-center">
            <OperonMark className="h-12 w-12 drop-shadow-[0_6px_20px_rgba(99,88,220,0.3)]" />
            <div className="space-y-1.5">
              <h1 className="text-xl font-semibold tracking-tight text-foreground">
                {intl.formatMessage({ id: 'web.auth.login.heading', defaultMessage: 'Sign in to operon' })}
              </h1>
              <p className="text-sm text-muted-foreground">
                {intl.formatMessage({ id: 'web.auth.login.tagline', defaultMessage: 'One Interface. Every Agent.' })}
              </p>
            </div>
          </header>

          <LoginCard onSignedIn={onSignedIn} onAccountless={onAccountless} />

          <ConnectionStrip />
        </div>

        <footer className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
          <a
            className="transition-colors hover:text-foreground"
            href={DETAILED_GUIDE_URL}
            target="_blank"
            rel="noopener noreferrer"
          >
            {intl.formatMessage({ id: 'web.auth.footer.guide', defaultMessage: 'Setup guide' })}
          </a>
          <span aria-hidden="true">·</span>
          <a
            className="transition-colors hover:text-foreground"
            href="https://operon.chatcode.top/support"
            target="_blank"
            rel="noopener noreferrer"
          >
            {intl.formatMessage({ id: 'web.auth.footer.support', defaultMessage: 'Support' })}
          </a>
          <span aria-hidden="true">·</span>
          <a
            className="transition-colors hover:text-foreground"
            href="https://operon.chatcode.top/privacy"
            target="_blank"
            rel="noopener noreferrer"
          >
            {intl.formatMessage({ id: 'web.auth.footer.privacy', defaultMessage: 'Privacy' })}
          </a>
        </footer>
      </div>
    </div>
  )
}

/**
 * Phone sign-in: one screen, no scrolling, nothing to read.
 *
 * The desktop landing is a two-column page (brand + product intro on the
 * left, sign-in on the right); stacked into a phone column it turned into an
 * article with the buttons buried mid-scroll. Here the brand sits centered in
 * the upper half over a soft glow and the actions are anchored to the bottom,
 * where a thumb expects them. The product intro and the connection diagram
 * belong to the marketing site and are dropped on phones entirely.
 */
function MobileLogin({ onSignedIn, onAccountless }: LoginProps) {
  const intl = useIntl()

  return (
    <div
      className="relative flex h-[100dvh] flex-col overflow-y-auto bg-background"
      style={{
        paddingTop: 'env(safe-area-inset-top)',
        paddingBottom: 'calc(env(safe-area-inset-bottom) + 1.25rem)',
      }}
    >
      {/* Brand glow: one soft pool of the brand color behind the mark, so the
          page has a center of gravity without any decoration to look at. */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 h-[60%]"
        style={{
          background:
            'radial-gradient(60% 45% at 50% 42%, color-mix(in srgb, var(--color-brand) 16%, transparent) 0%, transparent 100%)',
        }}
      />

      <div className="relative flex flex-1 flex-col items-center justify-center gap-5 px-8 text-center">
        <OperonMark className="h-[4.5rem] w-[4.5rem] drop-shadow-[0_8px_24px_rgba(99,88,220,0.28)]" />
        <div className="space-y-1.5">
          <h1 className="logo text-[1.75rem] leading-none uppercase text-foreground">operon</h1>
          <p className="text-sm text-muted-foreground">
            {intl.formatMessage({ id: 'web.auth.login.tagline', defaultMessage: 'One Interface. Every Agent.' })}
          </p>
        </div>
      </div>

      <div className="relative mx-auto w-full max-w-sm space-y-5 px-6">
        <p className="px-2 text-center text-xs leading-relaxed text-muted-foreground">
          {intl.formatMessage({
            id: 'web.auth.login.desc',
            defaultMessage: 'Connect your account to reach and control the machines running operon.',
          })}
        </p>

        <div className="space-y-2.5">
          <button
            type="button"
            onClick={() => void login('github')}
            className="flex h-12 w-full items-center justify-center gap-2.5 rounded-xl bg-brand text-[15px] font-medium text-brand-fg transition-opacity active:opacity-85"
          >
            <Github className="h-[18px] w-[18px]" />
            {intl.formatMessage({ id: 'web.auth.login.github', defaultMessage: 'Continue with GitHub' })}
          </button>
          {/* Sign in with Apple keeps Apple's fixed treatment (see LoginCard). */}
          <button
            type="button"
            onClick={() => void login('apple')}
            className="flex h-12 w-full items-center justify-center gap-2.5 rounded-xl bg-black text-[15px] font-medium text-white transition-opacity active:opacity-85 dark:bg-white dark:text-black"
          >
            <AppleMark className="h-[18px] w-[18px]" />
            {intl.formatMessage({ id: 'web.auth.login.apple', defaultMessage: 'Sign in with Apple' })}
          </button>
        </div>

        <AccountlessLink onClick={onAccountless} />

        {isNativeApp() && <ReviewerSignIn onSignedIn={onSignedIn} compact />}

        <div className="flex items-center justify-center gap-4 text-[11px] text-muted-foreground">
          <a href="https://operon.chatcode.top/support" target="_blank" rel="noopener noreferrer">
            {intl.formatMessage({ id: 'web.auth.footer.support', defaultMessage: 'Support' })}
          </a>
          <span aria-hidden="true">·</span>
          <a href="https://operon.chatcode.top/privacy" target="_blank" rel="noopener noreferrer">
            {intl.formatMessage({ id: 'web.auth.footer.privacy', defaultMessage: 'Privacy' })}
          </a>
        </div>
      </div>
    </div>
  )
}

function LoginCard({ onSignedIn, onAccountless }: LoginProps) {
  const intl = useIntl()

  return (
    <div className="space-y-4 rounded-xl border border-border/60 bg-popover p-6 shadow-card dark:border-border/35">
      <div className="space-y-2">
        <button
          type="button"
          onClick={() => void login('github')}
          className="flex h-10 w-full items-center justify-center gap-2 rounded-lg bg-brand-fill text-sm font-medium text-white transition-opacity hover:opacity-90"
        >
          <Github className="h-4 w-4" />
          {intl.formatMessage({ id: 'web.auth.login.github', defaultMessage: 'Continue with GitHub' })}
        </button>

        {/*
          Guideline 4.8: an app that offers third-party sign-in must also offer
          Sign in with Apple. Apple's HIG fixes the wording, the glyph and the
          solid black/white treatment, so this button deliberately does NOT use
          the app's own Button variants.
        */}
        <button
          type="button"
          onClick={() => void login('apple')}
          className="flex h-10 w-full items-center justify-center gap-2 rounded-lg bg-black text-sm font-medium text-white transition-opacity hover:opacity-90 dark:bg-white dark:text-black"
        >
          <AppleMark className="h-4 w-4" />
          {intl.formatMessage({ id: 'web.auth.login.apple', defaultMessage: 'Sign in with Apple' })}
        </button>
      </div>

      <p className="text-center text-xs leading-relaxed text-muted-foreground">
        {intl.formatMessage({
          id: 'web.auth.login.desc',
          defaultMessage: 'Connect your account to reach and control the machines running operon.',
        })}
      </p>

      <AccountlessLink onClick={onAccountless} />

      {isNativeApp() && <ReviewerSignIn onSignedIn={onSignedIn} />}
    </div>
  )
}

/** Native phones can also pair over the local network. */
function AccountlessLink({ onClick }: { onClick: () => void }) {
  const intl = useIntl()
  return (
    <div className="space-y-1 text-center">
      <button
        type="button"
        onClick={onClick}
        className="text-xs font-medium text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
      >
        {isNativeApp()
          ? intl.formatMessage({ id: 'web.auth.accountless.startLocal', defaultMessage: 'Use without an account' })
          : intl.formatMessage({
              id: 'web.auth.accountless.start',
              defaultMessage: 'Use without an account (Tailscale)',
            })}
      </button>
      <p className="text-[11px] leading-relaxed text-muted-foreground">
        {isNativeApp()
          ? intl.formatMessage({
              id: 'web.auth.accountless.localHint',
              defaultMessage: 'Connect directly over Wi-Fi or Tailscale. No push notifications.',
            })
          : intl.formatMessage({
              id: 'web.auth.accountless.hint',
              defaultMessage: 'Connect to your machines over your own Tailscale network. No notifications.',
            })}
      </p>
    </div>
  )
}

/**
 * Password sign-in for an App Store reviewer, collapsed behind a link.
 * Rendered only inside the native app shell (`isNativeApp()`): App Review
 * happens there, and on the public web page it is just noise.
 *
 * Visible rather than hidden on purpose: a reviewer has to be able to find it
 * from the review notes, and a genuinely concealed path would itself be a
 * problem under Guideline 2.3.1. It is also harmless in the open — the broker
 * 404s the endpoint unless review credentials are configured, and there is
 * nothing to guess at beyond a password.
 *
 * See `broker/reviewer.go` for why neither OAuth button works for a reviewer.
 */
function ReviewerSignIn({
  onSignedIn,
  compact = false,
}: {
  onSignedIn: (result: CallbackResult) => void | Promise<void>
  /** Phone login: the link is a quiet footnote, not a third call to action. */
  compact?: boolean
}) {
  const intl = useIntl()
  const [open, setOpen] = useState(false)
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')

  const { mutate: signIn, isPending: busy } = useMutation({
    mutationFn: async () => onSignedIn(await reviewerLogin(username, password)),
  })
  const submit = (e: React.FormEvent) => {
    e.preventDefault()
    if (!busy && username && password) signIn()
  }

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className={
          compact
            ? 'w-full text-center text-[11px] text-muted-foreground underline-offset-4 hover:text-foreground hover:underline'
            : 'w-full text-center text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline'
        }
      >
        {intl.formatMessage({ id: 'web.auth.login.reviewer', defaultMessage: 'App Review sign-in' })}
      </button>
    )
  }

  return (
    <form onSubmit={submit} className="space-y-2 rounded-lg border border-border/40 bg-muted/10 p-3">
      <p className="text-xs text-muted-foreground">
        {intl.formatMessage({
          id: 'web.auth.login.reviewerHint',
          defaultMessage: 'For App Store review. Use the credentials from the review notes.',
        })}
      </p>
      <Input
        value={username}
        onChange={(e) => setUsername(e.target.value)}
        placeholder={intl.formatMessage({ id: 'web.auth.login.username', defaultMessage: 'Username' })}
        autoCapitalize="none"
        autoCorrect="off"
        autoComplete="username"
      />
      <Input
        type="password"
        value={password}
        onChange={(e) => setPassword(e.target.value)}
        placeholder={intl.formatMessage({ id: 'web.auth.login.password', defaultMessage: 'Password' })}
        autoComplete="current-password"
      />
      <div className="flex items-center gap-2">
        <Button
          type="submit"
          size="sm"
          variant="secondary"
          className="h-8 gap-1.5"
          disabled={busy || !username || !password}
        >
          {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
          {intl.formatMessage({ id: 'web.auth.login.signIn', defaultMessage: 'Sign in' })}
        </Button>
        <Button type="button" size="sm" variant="ghost" className="h-7 text-xs" onClick={() => setOpen(false)}>
          {intl.formatMessage({ id: 'web.auth.login.cancel', defaultMessage: 'Cancel' })}
        </Button>
      </div>
    </form>
  )
}

function AppleMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" className={className}>
      <path d="M17.05 12.54c-.02-2.2 1.8-3.26 1.88-3.31-1.02-1.5-2.62-1.7-3.19-1.73-1.36-.14-2.65.8-3.34.8-.69 0-1.75-.78-2.87-.76-1.48.02-2.84.86-3.6 2.18-1.53 2.66-.39 6.6 1.1 8.76.73 1.06 1.6 2.25 2.75 2.2 1.1-.04 1.52-.71 2.85-.71 1.33 0 1.71.71 2.87.69 1.19-.02 1.94-1.08 2.66-2.14.84-1.23 1.19-2.42 1.21-2.48-.03-.01-2.32-.89-2.34-3.5M14.88 5.7c.6-.74 1.01-1.76.9-2.78-.87.04-1.93.58-2.56 1.31-.56.65-1.05 1.69-.92 2.69.97.07 1.96-.49 2.58-1.22" />
    </svg>
  )
}

/** Pair the other available machines after entry. A slow peer never holds up the first screen. */
function MachineSync() {
  useDirectInfoSync(getSelectedNodeId())
  const client = useQueryClient()
  const { data } = useQuery({ ...delegationMachinesQuery(), refetchInterval: 30_000 })
  const machines = data?.machines ?? []
  const online = machines.filter((machine) => machine.online)
  useQuery({
    queryKey: ['device-introductions', getSelectedNodeId(), online.map((m) => [m.nodeId, m.paired])],
    enabled: online.length > 0 && (isAccountless() || online.some((m) => m.paired === false)),
    queryFn: async ({ signal }) => {
      const changed = await syncDevicePairings(online, signal)
      if (changed) void client.invalidateQueries({ queryKey: delegationKeys.machines() })
      return changed
    },
    retry: false,
    staleTime: 30_000,
    refetchInterval: 60_000,
  })
  return null
}
