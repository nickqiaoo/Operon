import { MessagingIcon } from '@/components/icons/MessagingIcon'
import { useChatApi } from '@/lib/chat-api-context'
import { useState } from 'react'
import { AlertCircle, CheckCircle2, ExternalLink, Eye, EyeOff, Loader2, XIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { openExternalUrl } from '@/lib/open-external'
import type { Agent } from '@/types/channel'
import { FormattedMessage, useIntl } from 'react-intl'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { FIELD_LABEL } from '@/components/ui/form-styles'
import { useMutation } from '@tanstack/react-query'
import { useResettableState } from '@/hooks/useResettableState'

type Step = 'token' | 'configure' | 'done'

interface ValidatedBot {
  id: number
  username: string | null
  firstName: string
  canReadAllGroupMessages?: boolean
}

export function TelegramQuickSetupDialog({
  open,
  onClose,
  onCreated,
  agent,
}: {
  open: boolean
  onClose: () => void
  onCreated: () => void
  agent: Agent
}) {
  const api = useChatApi()
  const intl = useIntl()
  const [step, setStep, resetStep] = useResettableState<Step>('token')

  const [token, setToken, resetToken] = useResettableState('')
  const [showToken, setShowToken, resetShowToken] = useResettableState(false)
  const [validated, setValidated, resetValidated] = useResettableState<ValidatedBot | null>(null)

  const [displayName, setDisplayName, resetDisplayName] = useResettableState('')
  const [description, setDescription, resetDescription] = useResettableState('')

  const [createdInfo, setCreatedInfo, resetCreatedInfo] = useResettableState<{
    providerId: number
    username: string | null
    canReadAllGroupMessages: boolean
  } | null>(null)
  const [applyWarning, setApplyWarning, resetApplyWarning] = useResettableState<string | null>(null)

  const [error, setError, resetError] = useResettableState<string | null>(null)

  // Opening it starts over.
  const [wasOpen, setWasOpen] = useState(open)
  if (wasOpen !== open) {
    setWasOpen(open)
    if (open) {
      resetStep('token')
      resetToken('')
      resetShowToken(false)
      resetValidated(null)
      resetDisplayName('')
      resetDescription('')
      resetCreatedInfo(null)
      resetApplyWarning(null)
      resetError(null)
    }
  }

  const validation = useMutation({
    mutationFn: async (candidate: string) => {
      const res = await api.imTelegramQuickSetupValidate({ token: candidate })
      if ('error' in res) throw new Error(res.error)
      return res.bot
    },
    onMutate: () => setError(null),
    onSuccess: (bot) => {
      setValidated(bot)
      setDisplayName(bot.firstName)
      setStep('configure')
    },
    onError: (err) => setError(err.message),
  })
  function handleValidate() {
    const t = token.trim()
    if (t) validation.mutate(t)
    else
      setError(
        intl.formatMessage({ id: 'settings.telegram.error.tokenRequired', defaultMessage: 'Paste a bot token first' }),
      )
  }

  const creation = useMutation({
    mutationFn: async (name: string) => {
      const res = await api.imTelegramQuickSetupCreate({
        token: token.trim(),
        displayName: name,
        description: description.trim() || undefined,
        agentId: agent.id,
      })
      if ('error' in res) throw new Error(res.error)
      return res
    },
    onMutate: () => setError(null),
    onSuccess: (res) => {
      setCreatedInfo({
        providerId: res.provider.id,
        username: res.bot.username,
        canReadAllGroupMessages: res.bot.canReadAllGroupMessages === true,
      })
      setApplyWarning(res.applyWarning)
      setStep('done')
      onCreated()
    },
    onError: (err) => setError(err.message),
  })
  function handleCreate() {
    const name = displayName.trim()
    if (name) creation.mutate(name)
    else
      setError(
        intl.formatMessage({ id: 'settings.telegram.error.nameRequired', defaultMessage: 'Display name is required' }),
      )
  }
  const busy = validation.isPending || creation.isPending

  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        if (!v) onClose()
      }}
    >
      <DialogContent
        aria-describedby={undefined}
        className="max-h-[85vh] max-w-lg overflow-hidden flex flex-col"
        showCloseButton={false}
      >
        <DialogHeader className="px-1 pt-1 pb-3 flex flex-row items-center justify-between shrink-0">
          <div>
            <DialogTitle className="flex items-center gap-2">
              <MessagingIcon source="telegram" className="size-5" />
              <FormattedMessage id="settings.telegram.title" defaultMessage="Telegram quick setup" />
              <span className="max-w-36 truncate text-xs font-normal text-muted-foreground" title={agent.name}>
                · {agent.name}
              </span>
            </DialogTitle>
            <p className="text-xs text-muted-foreground mt-1">
              <FormattedMessage
                id="settings.telegram.subtitle"
                defaultMessage="Create a bot in BotFather, paste the token — we configure the rest."
              />
            </p>
          </div>
          <Button
            variant="ghost"
            size="icon"
            className="h-7 w-7 rounded-md text-muted-foreground hover:text-foreground"
            onClick={onClose}
          >
            <XIcon className="h-4 w-4" />
          </Button>
        </DialogHeader>

        <Stepper step={step} />

        <div className="min-h-0 overflow-y-auto -mx-6 px-6 code-scrollbar mt-3">
          {step === 'token' && (
            <TokenStep
              token={token}
              onTokenChange={setToken}
              showToken={showToken}
              onToggleShow={() => setShowToken((v) => !v)}
            />
          )}
          {step === 'configure' && validated && (
            <ConfigureStep
              bot={validated}
              displayName={displayName}
              onDisplayNameChange={setDisplayName}
              description={description}
              onDescriptionChange={setDescription}
            />
          )}
          {step === 'done' && createdInfo && (
            <DoneStep info={createdInfo} displayName={displayName} warning={applyWarning} />
          )}
        </div>

        {error && (
          <div className="mx-1 mt-3 flex items-center gap-2 rounded-lg bg-destructive/10 px-3 py-2 text-xs text-destructive">
            <AlertCircle className="h-3.5 w-3.5 shrink-0" />
            {error}
          </div>
        )}

        <DialogFooter>
          {step === 'token' && (
            <>
              <Button size="sm" variant="ghost" onClick={onClose} className="h-8">
                <FormattedMessage id="settings.telegram.cancel" defaultMessage="Cancel" />
              </Button>
              <Button size="sm" variant="secondary" onClick={handleValidate} disabled={busy} className="h-8 gap-1.5">
                {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                <FormattedMessage id="settings.telegram.validate" defaultMessage="Validate token" />
              </Button>
            </>
          )}
          {step === 'configure' && (
            <>
              <Button size="sm" variant="ghost" onClick={() => setStep('token')} className="h-8">
                <FormattedMessage id="settings.telegram.back" defaultMessage="Back" />
              </Button>
              <Button size="sm" variant="secondary" onClick={handleCreate} disabled={busy} className="h-8 gap-1.5">
                {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                <FormattedMessage id="settings.telegram.createProvider" defaultMessage="Create provider" />
              </Button>
            </>
          )}
          {step === 'done' && (
            <Button size="sm" variant="secondary" onClick={onClose} className="h-8 gap-1.5">
              <FormattedMessage id="settings.telegram.done" defaultMessage="Done" />
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function Stepper({ step }: { step: Step }) {
  const intl = useIntl()
  const steps: Array<{ key: Step; label: string }> = [
    {
      key: 'token',
      label: intl.formatMessage({ id: 'settings.telegram.stepper.token', defaultMessage: 'Paste token' }),
    },
    {
      key: 'configure',
      label: intl.formatMessage({ id: 'settings.telegram.stepper.configure', defaultMessage: 'Configure' }),
    },
    { key: 'done', label: intl.formatMessage({ id: 'settings.telegram.stepper.done', defaultMessage: 'Done' }) },
  ]
  const activeIdx = steps.findIndex((s) => s.key === step)
  return (
    <div className="flex items-center gap-2 px-1">
      {steps.map((s, i) => {
        const reached = i <= activeIdx
        return (
          <div key={s.key} className="flex items-center gap-2 flex-1">
            <div
              className={
                'flex items-center justify-center h-5 w-5 rounded-full text-[10px] font-semibold transition-colors ' +
                (reached ? 'bg-tint/20 text-tint' : 'bg-muted/30 text-muted-foreground')
              }
            >
              {i + 1}
            </div>
            <span
              className={
                'text-[11px] uppercase tracking-wider truncate ' +
                (reached ? 'text-foreground/80' : 'text-muted-foreground')
              }
            >
              {s.label}
            </span>
            {i < steps.length - 1 && (
              <div className={'flex-1 h-px ' + (i < activeIdx ? 'bg-tint/30' : 'bg-border/40')} />
            )}
          </div>
        )
      })}
    </div>
  )
}

function TokenStep({
  token,
  onTokenChange,
  showToken,
  onToggleShow,
}: {
  token: string
  onTokenChange: (v: string) => void
  showToken: boolean
  onToggleShow: () => void
}) {
  const intl = useIntl()
  return (
    <div className="space-y-4 pb-2">
      <div className="rounded-xl border border-border/40 bg-muted/10 p-4 space-y-3">
        <p className="text-xs text-muted-foreground leading-relaxed">
          <FormattedMessage
            id="settings.telegram.token.desc"
            defaultMessage="In BotFather, run {cmd}, give it a name and a username, then copy the token back here."
            values={{ cmd: <code className="px-1 py-0.5 rounded bg-muted/40 font-mono text-[11px]">/newbot</code> }}
          />
        </p>
        <Button
          variant="secondary"
          size="sm"
          className="h-8 gap-1.5"
          onClick={() => openExternalUrl('https://t.me/BotFather')}
        >
          <MessagingIcon source="telegram" />
          <FormattedMessage id="settings.telegram.token.openBotFather" defaultMessage="Open BotFather" />
          <ExternalLink className="h-3 w-3 opacity-60" />
        </Button>
      </div>

      <Field
        label={intl.formatMessage({ id: 'settings.telegram.token.label', defaultMessage: 'Bot token' })}
        hint={intl.formatMessage({
          id: 'settings.telegram.token.hint',
          defaultMessage: 'Format: 1234567890:ABCdefGHIjklMNOpqrSTUvwxYZ',
        })}
      >
        <div className="relative">
          <Input
            className="pr-10 font-mono"
            type={showToken ? 'text' : 'password'}
            value={token}
            onChange={(e) => onTokenChange(e.target.value)}
            placeholder="1234567890:ABC..."
            spellCheck={false}
            autoComplete="off"
          />
          <button
            type="button"
            onClick={onToggleShow}
            className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
          >
            {showToken ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
          </button>
        </div>
      </Field>
    </div>
  )
}

function ConfigureStep({
  bot,
  displayName,
  onDisplayNameChange,
  description,
  onDescriptionChange,
}: {
  bot: ValidatedBot
  displayName: string
  onDisplayNameChange: (v: string) => void
  description: string
  onDescriptionChange: (v: string) => void
}) {
  const intl = useIntl()
  return (
    <div className="space-y-4 pb-2">
      <div className="rounded-xl border border-border/40 bg-muted/10 p-4">
        <div className="flex items-center gap-2 text-xs">
          <CheckCircle2 className="h-3.5 w-3.5 text-status-ok" />
          <span className="text-muted-foreground">
            <FormattedMessage id="settings.telegram.configure.verified" defaultMessage="Token verified." />
          </span>
          {bot.username && <span className="font-mono text-foreground">@{bot.username}</span>}
        </div>
      </div>

      <Field
        label={intl.formatMessage({ id: 'settings.telegram.configure.displayName', defaultMessage: 'Display name' })}
        hint={intl.formatMessage({
          id: 'settings.telegram.configure.displayNameHint',
          defaultMessage: "Shown in IM and prompts. Pre-filled from the bot's BotFather name — change if you want.",
        })}
      >
        <Input value={displayName} onChange={(e) => onDisplayNameChange(e.target.value)} placeholder="Code Writer" />
      </Field>

      <Field
        label={intl.formatMessage({
          id: 'settings.telegram.configure.description',
          defaultMessage: 'Description (optional)',
        })}
        hint={intl.formatMessage({
          id: 'settings.telegram.configure.descriptionHint',
          defaultMessage: "Shown on the bot's Telegram profile.",
        })}
      >
        <Textarea
          value={description}
          onChange={(e) => onDescriptionChange(e.target.value)}
          placeholder="Your AI coding agent in Telegram."
        />
      </Field>
    </div>
  )
}

function DoneStep({
  info,
  displayName,
  warning,
}: {
  info: { providerId: number; username: string | null; canReadAllGroupMessages: boolean }
  displayName: string
  warning: string | null
}) {
  return (
    <div className="space-y-3 text-sm">
      <p>
        <FormattedMessage
          id="settings.telegram.readyForPairing"
          defaultMessage="{name} is ready for pairing. Close this dialog and get a pairing code."
          values={{ name: displayName }}
        />
      </p>
      {info.username && (
        <Button variant="outline" onClick={() => openExternalUrl('https://t.me/' + info.username)}>
          <FormattedMessage
            id="settings.telegram.messageBot"
            defaultMessage="Message @{username}"
            values={{ username: info.username }}
          />
        </Button>
      )}
      {warning && <p className="text-xs text-status-warn">{warning}</p>}
    </div>
  )
}

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1.5">
      <label className={FIELD_LABEL}>{label}</label>
      {children}
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  )
}
