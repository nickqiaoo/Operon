import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { AudioLines, Mic, MicOff, Volume2, VolumeX, X } from 'lucide-react'
import { useQueryClient } from '@tanstack/react-query'
import { defineMessages, FormattedMessage, useIntl } from 'react-intl'
import { toast } from 'sonner'
import { voiceProviders, type VoiceProvider, type VoiceTranscriptEvent } from '@shared/voice'
import { usePromptInputController } from '@/components/ai-elements/prompt-input-context'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { VoiceOrb } from './VoiceOrb'
import { VoiceCall, type VoiceDraftTarget } from '@/lib/voice'
import { openSettingsTab } from '@/lib/open-settings'
import { voiceSettingsQuery } from '@/lib/voice-queries'
import { useLatest } from '@/hooks/useLatest'

const deliveryLabels = defineMessages({
  started: { id: 'voice.started', defaultMessage: 'Task started' },
  injected: { id: 'voice.injected', defaultMessage: 'Instruction added' },
  followup: { id: 'voice.followup', defaultMessage: 'Queued after this step' },
  cancelled: { id: 'voice.cancelled', defaultMessage: 'Not sent. The task stopped.' },
  unknown: { id: 'voice.unknown', defaultMessage: 'Delivery uncertain. Check Chat before retrying.' },
  accepted: { id: 'voice.accepted', defaultMessage: 'Received. Check Chat for details.' },
  failed: { id: 'voice.failed', defaultMessage: 'Not sent. Review your draft.' },
})

interface VoiceOptions {
  host: HTMLDivElement | null
  chatId: number | VoiceDraftTarget
  refresh: () => void
}

export interface VoiceControls extends VoiceOptions {
  toolbar?: HTMLDivElement
  thinking: boolean
  showTrigger: boolean
}

export interface VoiceBinding extends VoiceOptions {
  setSlot: (props: VoiceControls | null) => void
}

// Changing the draft agent remounts the editor. Only its portal destination
// changes, so the tab keeps the microphone, audio transport and current call.
export function VoiceSlot({ setSlot, host, chatId, refresh, thinking, showTrigger }: VoiceBinding & VoiceControls) {
  const toolbar = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    setSlot({ toolbar: toolbar.current!, host, chatId, refresh, thinking, showTrigger })
    return () => setSlot(null)
  }, [setSlot, host, chatId, refresh, thinking, showTrigger])
  return <div ref={toolbar} className="peer contents" />
}

export function VoiceChat(
  props: VoiceControls & {
    voiceRef?: RefObject<VoiceCall | null>
    onTranscript?: (event: VoiceTranscriptEvent) => void
  },
) {
  const { host, toolbar, thinking, showTrigger, voiceRef } = props
  const latest = useRef(props)
  useLayoutEffect(() => {
    latest.current = props
  })
  const controls = (node: ReactNode) => (toolbar ? createPortal(node, toolbar) : node)
  const client = useQueryClient()
  const [provider, setProvider] = useState<VoiceProvider>()
  const [state, setState] = useState<'idle' | 'connecting' | 'active'>('idle')
  const [muted, setMuted] = useState(false)
  const [speakerMuted, setSpeakerMuted] = useState(false)
  const [caption, setCaption] = useState('')
  const [speaker, setSpeaker] = useState<'user' | 'assistant'>()
  const call = useRef<VoiceCall | null>(null)
  const { textInput } = usePromptInputController()
  const inputRef = useLatest(textInput)
  const intl = useIntl()
  const title = intl.formatMessage({ id: 'voice.start', defaultMessage: 'Start voice chat' })

  function release(session: VoiceCall, reason: 'switched-chat' | 'error' | 'user') {
    call.current = null
    void Promise.resolve(session.stop(reason)).finally(() => {
      if (voiceRef?.current === session) voiceRef.current = null
    })
  }

  const hangUp = useEffectEvent(() => {
    if (call.current) release(call.current, 'switched-chat')
  })
  useEffect(() => () => hangUp(), [])

  async function start() {
    if (call.current || voiceRef?.current) return
    setProvider(undefined)
    setMuted(false)
    setSpeakerMuted(false)
    setState('connecting')
    setCaption('')
    setSpeaker(undefined)
    const session = new VoiceCall((event) => {
      // Final fragments can arrive while the transport drains after hang-up.
      if (event.type === 'caption' || event.type === 'voice.boundary' || event.type === 'voice.discard') {
        latest.current.onTranscript?.(event)
      }
      if (event.type === 'saved' || event.type === 'delivery') latest.current.refresh()
      if (event.type === 'error') toast.error(event.message)
      if (session !== call.current) return
      if (event.type === 'error') {
        release(session, 'error')
        setState('idle')
      } else if (event.type === 'connected') setState('active')
      else if (event.type === 'caption') {
        setSpeaker(event.role)
        setCaption(event.text)
      } else if (event.type === 'delivery') {
        const label = intl.formatMessage(deliveryLabels[event.status])
        setSpeaker(undefined)
        setCaption(label)
        if (event.draft || event.status === 'unknown' || event.status === 'accepted') toast.warning(label)
        if (event.draft) inputRef.current.setInput([inputRef.current.value, event.draft].filter(Boolean).join('\n'))
      }
    })
    call.current = session
    if (voiceRef) voiceRef.current = session
    const settings = await client
      .fetchQuery({ ...voiceSettingsQuery, staleTime: 0, retry: false })
      .catch(() => undefined)
    // The user may have hung up or switched chats while settings loaded.
    if (session !== call.current) return
    if (!settings || !settings.configured[settings.provider]) {
      release(session, 'error')
      setState('idle')
      if (settings) openSettingsTab('voice')
      else toast.error(intl.formatMessage({ id: 'voice.loadError', defaultMessage: "Couldn't load voice settings." }))
      return
    }
    setProvider(settings.provider)
    const { chatId } = latest.current
    // The target stays live up to the first bind, including across editor remounts.
    const target =
      typeof chatId === 'number'
        ? chatId
        : () => {
            const current = latest.current.chatId
            return typeof current === 'number' ? chatId : current
          }
    void session.start(target, settings.provider, settings.voices[settings.provider])
  }

  if (state === 'idle')
    return showTrigger
      ? controls(
          <Button
            type="button"
            variant="brand"
            size="icon-sm"
            className="rounded-lg"
            aria-label={title}
            title={title}
            onClick={start}
          >
            <AudioLines />
          </Button>,
        )
      : null

  const mode = muted ? 'muted' : thinking ? 'thinking' : 'listening'
  const speakerLabel = speakerMuted
    ? intl.formatMessage({ id: 'voice.unmuteSpeaker', defaultMessage: 'Unmute speaker' })
    : intl.formatMessage({ id: 'voice.muteSpeaker', defaultMessage: 'Mute speaker' })
  const micLabel = muted
    ? intl.formatMessage({ id: 'voice.unmute', defaultMessage: 'Unmute' })
    : intl.formatMessage({ id: 'voice.mute', defaultMessage: 'Mute' })
  const endLabel = intl.formatMessage({ id: 'voice.end', defaultMessage: 'End voice chat' })
  return controls(
    <div data-in-call className="flex items-center gap-1 text-muted-foreground">
      {host &&
        createPortal(
          state === 'connecting' ? (
            <div role="status" className="flex h-[min(92px,16vh)] items-center justify-center">
              <span className="flex items-center gap-2 whitespace-nowrap rounded-full bg-background px-3 py-2 text-xs text-muted-foreground shadow-float">
                <Spinner aria-hidden="true" className="motion-reduce:animate-none" />
                <FormattedMessage id="voice.connect" defaultMessage="Connecting…" />
              </span>
            </div>
          ) : (
            <Tooltip>
              <TooltipTrigger asChild>
                <span
                  tabIndex={0}
                  aria-label={provider ? voiceProviders[provider].name : title}
                  className="rounded-full"
                >
                  <VoiceOrb call={call} mode={mode} />
                </span>
              </TooltipTrigger>
              <TooltipContent className="max-w-xs break-words" dir="auto">
                {speaker && (
                  <span className="mr-1.5 font-medium">
                    {speaker === 'user' ? (
                      <FormattedMessage id="voice.you" defaultMessage="You" />
                    ) : (
                      <FormattedMessage id="voice.speaker" defaultMessage="Voice" />
                    )}
                  </span>
                )}
                {caption ||
                  (muted ? (
                    <FormattedMessage id="voice.muted" defaultMessage="Microphone muted" />
                  ) : (
                    <FormattedMessage id="voice.listen" defaultMessage="Listening…" />
                  ))}
              </TooltipContent>
            </Tooltip>
          ),
          host,
        )}
      <Button
        type="button"
        size="icon-sm"
        variant="ghost"
        className="rounded-lg"
        aria-label={speakerLabel}
        title={speakerLabel}
        aria-pressed={speakerMuted}
        onClick={() => {
          call.current?.muteSpeaker(!speakerMuted)
          setSpeakerMuted(!speakerMuted)
        }}
      >
        {speakerMuted ? <VolumeX /> : <Volume2 />}
      </Button>
      <Button
        type="button"
        size="icon-sm"
        variant="ghost"
        className="rounded-lg"
        disabled={state !== 'active'}
        aria-label={micLabel}
        title={micLabel}
        aria-pressed={muted}
        onClick={() => {
          call.current?.mute(!muted)
          setMuted(!muted)
        }}
      >
        {muted ? <MicOff /> : <Mic />}
      </Button>
      <Button
        type="button"
        variant="brand"
        className="rounded-lg"
        size="icon-sm"
        aria-label={endLabel}
        title={endLabel}
        onClick={() => {
          if (call.current) release(call.current, 'user')
          setState('idle')
        }}
      >
        <X />
      </Button>
    </div>,
  )
}
