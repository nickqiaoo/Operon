import { useState } from 'react'
import { defineMessages, useIntl } from 'react-intl'
import { ChevronDown, Monitor, Server } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import {
  useChangeChatEnvironment,
  useChatEnvironments,
  useSshEnvironmentProfiles,
  useTestSshEnvironment,
  type ChatEnvironment,
} from '@/lib/ssh-environment-queries'
import { COMPOSER_BUTTON } from './composer-button'
import { PLACE_TEXT } from './ComposerPlace'
import { useDraftChatStore } from '@/stores/draft-chat-store'
import { useEditorStore } from '@/stores/editor-store'
import { useNavigationStore } from '@/stores/navigation-store'
import { cn } from '@/lib/utils'
import type { SshEnvironmentRef } from '@shared/ssh-environment'
import { useMutation } from '@tanstack/react-query'

const messages = defineMessages({
  trigger: { id: 'environmentPicker.trigger', defaultMessage: 'Execution environment' },
  local: { id: 'environmentPicker.local', defaultMessage: 'Local' },
  environments: { id: 'environmentPicker.environments', defaultMessage: 'Environments' },
  defaultBadge: { id: 'environmentPicker.defaultBadge', defaultMessage: 'Default' },
  setDefault: { id: 'environmentPicker.setDefault', defaultMessage: 'Set default' },
  defaultLockedDraft: {
    id: 'environmentPicker.defaultLockedDraft',
    defaultMessage: 'Set another environment as default to remove this one.',
  },
  defaultLocked: {
    id: 'environmentPicker.defaultLocked',
    defaultMessage: 'Start a new chat to change the default environment.',
  },
  connecting: { id: 'environmentPicker.connecting', defaultMessage: 'Connecting…' },
  removing: { id: 'environmentPicker.removing', defaultMessage: 'Removing…' },
  disconnected: { id: 'environmentPicker.disconnected', defaultMessage: 'Disconnected. Select to reconnect.' },
  chooseDirectory: { id: 'environmentPicker.chooseDirectory', defaultMessage: 'Choose a directory on this computer' },
  afterResponse: {
    id: 'environmentPicker.afterResponse',
    defaultMessage: 'You can change environments after this response.',
  },
  loading: { id: 'environmentPicker.loading', defaultMessage: 'Loading SSH environments…' },
  loadFailed: { id: 'environmentPicker.loadFailed', defaultMessage: 'Could not load environments. Retry' },
  manage: { id: 'environmentPicker.manage', defaultMessage: 'Manage SSH environments' },
  manageOnPhone: { id: 'environmentPicker.manageOnPhone', defaultMessage: 'Manage environments in Settings → Operon' },
  failed: { id: 'environmentPicker.failed', defaultMessage: 'Connection failed.' },
  directoryTitle: { id: 'environmentPicker.directoryTitle', defaultMessage: 'Local directory' },
  directoryDescription: {
    id: 'environmentPicker.directoryDescription',
    defaultMessage:
      'An absolute path on the computer running Operon. The agent can work there alongside the default environment.',
  },
  directoryPlaceholder: { id: 'environmentPicker.directoryPlaceholder', defaultMessage: '/Users/me/project' },
  attach: { id: 'environmentPicker.attach', defaultMessage: 'Attach' },
  cancel: { id: 'common.cancel', defaultMessage: 'Cancel' },
})

const triggerClassName =
  'flex h-7 min-w-0 items-center gap-1.5 rounded-lg px-2 text-xs font-medium text-muted-foreground transition-colors outline-none hover:bg-accent-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 data-[state=open]:bg-accent-active data-[state=open]:text-foreground'

type Failure = { id: string; message: string; add: boolean }

/**
 * Where an Operon chat's tools run, as one checklist. One checked row is the default — the
 * session's root environment, where calls without a `target` run: it can be moved before the
 * first message and is fixed after (the framework never swaps a session's root). The other
 * checked rows are additional environments, attached or detached between turns. Before the
 * first message the selection lives on the draft tab; after it, on the chat's session.
 */
export function EnvironmentPicker({
  tabId,
  selected,
  isMobile,
  chatId,
  busy = false,
  localDir,
  onChanging,
  inToolbar = false,
}: {
  tabId: string
  selected?: SshEnvironmentRef
  isMobile: boolean
  chatId?: number
  busy?: boolean
  /** The chat's workspace on this machine, when it has one: what "Local" attaches. */
  localDir?: string | null
  onChanging?: (changing: boolean) => void
  /** In the composer's toolbar: one of its pills, which keeps only the icon when room runs out. */
  inToolbar?: boolean
}) {
  const intl = useIntl()
  const t = intl.formatMessage
  const [open, setOpen] = useState(false)
  const [failure, setFailure] = useState<Failure>()
  const [directoryOpen, setDirectoryOpen] = useState(false)
  /** Shown under the default row after a click on it: why it cannot be unchecked. */
  const [lockedNotice, setLockedNotice] = useState(false)
  const draft = useEditorStore((s) => s.tabs.find((tab) => tab.id === tabId)?.additionalSshEnvironments)
  const creating = useDraftChatStore((s) => s.byTab[tabId]?.creating ?? false)
  const profilesQuery = useSshEnvironmentProfiles(open)
  const live = useChatEnvironments(chatId)
  const change = useChangeChatEnvironment(chatId)
  const testProfile = useTestSshEnvironment()
  const profiles = profilesQuery.data ?? []
  const additional: Array<SshEnvironmentRef & Partial<Pick<ChatEnvironment, 'connected'>>> =
    (chatId ? live.data : draft) ?? []
  const toggling = useMutation({
    mutationFn: async ({ ref, add }: { ref: SshEnvironmentRef; add: boolean }) => {
      if (chatId) {
        await change.mutateAsync({ id: ref.id, add, localDir: ref.cwd })
        return
      }
      const profile = profiles.find((item) => item.id === ref.id)
      if (add && profile) await testProfile.mutateAsync(profile)
      const entry = { id: ref.id, name: ref.name, ...(ref.id === 'local' && ref.cwd ? { cwd: ref.cwd } : {}) }
      useEditorStore
        .getState()
        .setDraftAdditionalEnvironments(
          tabId,
          add ? [...additional, entry] : additional.filter((item) => item.id !== ref.id),
        )
    },
    onError: (error, { ref, add }) => setFailure({ id: ref.id, add, message: error.message || t(messages.failed) }),
    onSettled: () => onChanging?.(false),
  })
  const pending = toggling.isPending ? toggling.variables.ref.id : undefined
  const disabled = busy || creating || !!pending || (!!chatId && !live.data)
  const rootLabel = selected?.name ?? t(messages.local)
  const rootDir = selected ? (selected.cwd ?? profiles.find((profile) => profile.id === selected.id)?.cwd) : localDir
  const local = additional.find((ref) => ref.id === 'local')
  const localPath = local?.cwd || localDir || undefined
  const rootId = selected?.id ?? 'local'
  const Icon = selected ? Server : Monitor

  /**
   * Move the default to `ref` (draft only). The old default stays checked, as an additional
   * environment — unless it is Local with no directory on this computer to attach.
   */
  function makeDefault(ref: SshEnvironmentRef) {
    if (chatId || disabled || ref.id === rootId) return
    const previous: SshEnvironmentRef | undefined = selected
      ? { id: selected.id, name: selected.name }
      : localDir
        ? { id: 'local', name: t(messages.local), cwd: localDir }
        : undefined
    const rest = additional.filter((item) => item.id !== ref.id)
    const store = useEditorStore.getState()
    store.setDraftAdditionalEnvironments(tabId, previous ? [...rest, previous] : rest)
    useDraftChatStore.getState().clear(tabId)
    store.setDraftSshEnvironment(
      tabId,
      ref.id === 'local' ? undefined : { id: ref.id, name: ref.name, ...(ref.cwd ? { cwd: ref.cwd } : {}) },
    )
    setFailure(undefined)
    setLockedNotice(false)
  }

  function toggle(ref: SshEnvironmentRef, add: boolean) {
    if (disabled) return
    onChanging?.(true)
    setFailure(undefined)
    toggling.mutate({ ref, add })
  }

  // A stable order — Local, then saved machines — so rows do not jump when the default moves.
  const rows: SshEnvironmentRef[] = [
    { id: 'local', name: t(messages.local), cwd: selected ? localPath : (localDir ?? undefined) },
    ...(selected && !profiles.some((profile) => profile.id === selected.id) ? [selected] : []),
    ...profiles,
    ...additional.filter(
      (ref) => ref.id !== 'local' && ref.id !== rootId && !profiles.some((profile) => profile.id === ref.id),
    ),
  ]

  return (
    <>
      <DropdownMenu
        open={open}
        onOpenChange={(next) => {
          setOpen(next)
          if (!next) setLockedNotice(false)
          if (next && chatId) void live.refetch()
        }}
      >
        <DropdownMenuTrigger
          aria-label={t(messages.trigger)}
          title={inToolbar ? rootLabel : undefined}
          className={cn(triggerClassName, inToolbar && [COMPOSER_BUTTON, 'data-[state=open]:bg-muted'])}
          disabled={creating}
        >
          <Icon className="size-3.5 shrink-0" />
          <span className={inToolbar ? PLACE_TEXT : 'max-w-36 truncate'}>
            {rootLabel}
            {additional.length > 0 && ' +' + additional.length}
          </span>
          <ChevronDown className="size-3 shrink-0 opacity-60" />
        </DropdownMenuTrigger>
        <DropdownMenuContent
          side="top"
          align="start"
          className="max-h-[min(60vh,28rem)] w-72 overflow-y-auto"
          onCloseAutoFocus={(event) => event.preventDefault()}
        >
          <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">
            {t(messages.environments)}
          </DropdownMenuLabel>
          {rows.map((ref) => {
            const isDefault = ref.id === rootId
            const included = isDefault ? undefined : additional.find((item) => item.id === ref.id)
            const error = failure?.id === ref.id ? failure : undefined
            const offline = included?.connected === false
            const needsDirectory = !isDefault && ref.id === 'local' && !ref.cwd
            const cwd = isDefault
              ? (rootDir ?? undefined)
              : ref.id === 'local'
                ? ref.cwd
                : profiles.find((item) => item.id === ref.id)?.cwd
            const detail = isDefault
              ? lockedNotice
                ? t(chatId ? messages.defaultLocked : messages.defaultLockedDraft)
                : cwd
              : pending === ref.id
                ? t(included && !offline ? messages.removing : messages.connecting)
                : offline
                  ? t(messages.disconnected)
                  : needsDirectory
                    ? t(messages.chooseDirectory)
                    : cwd
            const canMakeDefault = !isDefault && !chatId && !disabled
            return (
              <DropdownMenuCheckboxItem
                key={ref.id}
                checked={isDefault || !!included}
                disabled={disabled}
                indicatorPosition="right"
                className="group"
                onSelect={(event) => {
                  event.preventDefault()
                  // The default is the session's root: it is moved, never unchecked.
                  if (isDefault) {
                    setLockedNotice(true)
                    return
                  }
                  if (needsDirectory) {
                    setOpen(false)
                    setDirectoryOpen(true)
                    return
                  }
                  // A failed change is tried again; a dropped connection is reconnected.
                  toggle(ref, error ? error.add : offline || !included)
                }}
              >
                {ref.id === 'local' ? <Monitor className="size-4 shrink-0" /> : <Server className="size-4 shrink-0" />}
                <EnvironmentText name={ref.name} detail={detail} error={error?.message} />
                {isDefault && (
                  <span className="shrink-0 rounded border border-border/50 px-1 text-[10px] leading-4 text-muted-foreground dark:border-border/35">
                    {t(messages.defaultBadge)}
                  </span>
                )}
                {canMakeDefault && (
                  <button
                    type="button"
                    tabIndex={-1}
                    className={cn(
                      'h-5 shrink-0 rounded-md px-1.5 text-xs text-muted-foreground transition-opacity hover:bg-accent-hover hover:text-foreground',
                      !isMobile && 'opacity-0 group-hover:opacity-100 group-data-[highlighted]:opacity-100',
                    )}
                    // Only the click is stopped: Radix selects an item on its own click, and
                    // stopping pointerdown too would make it synthesize one on pointerup.
                    onClick={(event) => {
                      event.preventDefault()
                      event.stopPropagation()
                      makeDefault(ref)
                    }}
                  >
                    {t(messages.setDefault)}
                  </button>
                )}
              </DropdownMenuCheckboxItem>
            )
          })}
          {busy && (
            <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">
              {t(messages.afterResponse)}
            </DropdownMenuLabel>
          )}
          {profilesQuery.isLoading && (
            <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">
              {t(messages.loading)}
            </DropdownMenuLabel>
          )}
          {(profilesQuery.isError || live.isError) && (
            <DropdownMenuItem
              onSelect={(event) => {
                event.preventDefault()
                void profilesQuery.refetch()
                if (chatId) void live.refetch()
              }}
            >
              {t(messages.loadFailed)}
            </DropdownMenuItem>
          )}
          <DropdownMenuSeparator />
          {isMobile ? (
            <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">
              {t(messages.manageOnPhone)}
            </DropdownMenuLabel>
          ) : (
            <DropdownMenuItem
              onSelect={() => useNavigationStore.getState().openPage({ kind: 'settings', tab: 'custom' })}
            >
              {t(messages.manage)}
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      <LocalDirectoryDialog
        open={directoryOpen}
        onClose={() => setDirectoryOpen(false)}
        onAttach={(cwd) => {
          setDirectoryOpen(false)
          toggle({ id: 'local', name: t(messages.local), cwd }, true)
        }}
      />
    </>
  )
}

function EnvironmentText({ name, detail, error }: { name: string; detail?: string; error?: string }) {
  return (
    <span className="min-w-0 flex-1">
      <span className="block truncate">{name}</span>
      {error ? (
        <span role="alert" className="block text-xs text-destructive">
          {error}
        </span>
      ) : (
        detail && <span className="block truncate text-xs text-muted-foreground">{detail}</span>
      )}
    </span>
  )
}

/** Asked for once, when the default environment is remote and the chat has no workspace here. */
function LocalDirectoryDialog({
  open,
  onClose,
  onAttach,
}: {
  open: boolean
  onClose: () => void
  onAttach: (cwd: string) => void
}) {
  const { formatMessage: t } = useIntl()
  const [value, setValue] = useState('')
  const cwd = value.trim()
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose()
      }}
    >
      <DialogContent className="sm:max-w-md" showCloseButton={false}>
        <form
          className="contents"
          onSubmit={(event) => {
            event.preventDefault()
            if (cwd) onAttach(cwd)
          }}
        >
          <DialogHeader>
            <DialogTitle>{t(messages.directoryTitle)}</DialogTitle>
            <DialogDescription>{t(messages.directoryDescription)}</DialogDescription>
          </DialogHeader>
          <Input
            autoFocus
            value={value}
            onChange={(event) => setValue(event.target.value)}
            placeholder={t(messages.directoryPlaceholder)}
            spellCheck={false}
            autoCapitalize="none"
            aria-label={t(messages.directoryTitle)}
            className="h-8 font-mono"
          />
          <DialogFooter>
            <Button type="button" size="sm" variant="ghost" className="h-8" onClick={onClose}>
              {t(messages.cancel)}
            </Button>
            <Button type="submit" size="sm" variant="secondary" className="h-8" disabled={!cwd}>
              {t(messages.attach)}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
