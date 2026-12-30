import { useState } from 'react'
import { defineMessages, FormattedMessage, useIntl } from 'react-intl'
import { Pencil, Shuffle } from 'lucide-react'
import { BOT_AVATAR_IDS, BOT_EYES, botAvatarParts, composeBotAvatar, type BotAvatarId } from '@shared/bot-avatars'
import { Button } from '@/components/ui/button'
import { BotAvatar, BotEyePreview } from '@/components/icons/BotAvatar'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'

const labels = defineMessages({
  headphones: { id: 'bots.avatar.headphones', defaultMessage: 'Headphones' },
  fox: { id: 'bots.avatar.fox', defaultMessage: 'Fox' },
  sprout: { id: 'bots.avatar.sprout', defaultMessage: 'Sprout' },
  antenna: { id: 'bots.avatar.antenna', defaultMessage: 'Antenna' },
  builder: { id: 'bots.avatar.builder', defaultMessage: 'Builder' },
  bunny: { id: 'bots.avatar.bunny', defaultMessage: 'Bunny' },
  wings: { id: 'bots.avatar.wings', defaultMessage: 'Wings' },
  astronaut: { id: 'bots.avatar.astronaut', defaultMessage: 'Astronaut' },
  wizard: { id: 'bots.avatar.wizard', defaultMessage: 'Wizard' },
  whale: { id: 'bots.avatar.whale', defaultMessage: 'Whale' },
  bear: { id: 'bots.avatar.bear', defaultMessage: 'Bear' },
  saucer: { id: 'bots.avatar.saucer', defaultMessage: 'Saucer' },
  open: { id: 'bots.avatar.open', defaultMessage: 'Open' },
  smile: { id: 'bots.avatar.smile', defaultMessage: 'Smile' },
  wink: { id: 'bots.avatar.wink', defaultMessage: 'Wink' },
  rest: { id: 'bots.avatar.rest', defaultMessage: 'Rest' },
  focused: { id: 'bots.avatar.focused', defaultMessage: 'Focused' },
  dots: { id: 'bots.avatar.dots', defaultMessage: 'Dots' },
  stars: { id: 'bots.avatar.stars', defaultMessage: 'Stars' },
  hearts: { id: 'bots.avatar.hearts', defaultMessage: 'Hearts' },
})

const optionClass =
  'grid place-items-center rounded-xl outline-none hover:bg-row-hover focus-visible:ring-2 focus-visible:ring-ring/60 aria-pressed:bg-tint-muted aria-pressed:ring-2 aria-pressed:ring-inset aria-pressed:ring-tint'

export function BotAvatarPicker({ value, onChange }: { value: BotAvatarId; onChange: (avatar: BotAvatarId) => void }) {
  const intl = useIntl()
  const [open, setOpen] = useState(false)
  const { shell, eyes } = botAvatarParts(value)
  const shuffle = intl.formatMessage({ id: 'bots.avatar.shuffle', defaultMessage: 'Randomize avatar' })
  const title = intl.formatMessage({ id: 'bots.avatar.choose', defaultMessage: 'Choose avatar' })
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-testid="bot-avatar-picker"
          aria-label={title}
          title={title}
          className="relative shrink-0 rounded-xl outline-none hover:bg-row-hover focus-visible:ring-2 focus-visible:ring-ring/50"
        >
          <BotAvatar bot={value} className="size-16" />
          <span className="absolute -bottom-0.5 -right-0.5 grid size-5 place-items-center rounded-full bg-background text-muted-foreground shadow-card">
            <Pencil className="size-3" />
          </span>
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        aria-label={title}
        collisionPadding={12}
        className="max-h-[var(--radix-popover-content-available-height)] w-[min(21rem,calc(100vw-2rem))] overflow-y-auto p-3"
        onOpenAutoFocus={(event) => {
          if (!(event.currentTarget instanceof HTMLElement)) return
          event.preventDefault()
          event.currentTarget.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus()
        }}
      >
        <div className="mb-2 grid grid-cols-[1fr_auto_1fr] items-center">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={shuffle}
            title={shuffle}
            onClick={() =>
              onChange(
                composeBotAvatar(
                  BOT_AVATAR_IDS[Math.floor(Math.random() * BOT_AVATAR_IDS.length)],
                  BOT_EYES[Math.floor(Math.random() * BOT_EYES.length)],
                ),
              )
            }
          >
            <Shuffle />
          </Button>
          <BotAvatar bot={value} className="size-20" />
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="justify-self-end text-tint"
            onClick={() => setOpen(false)}
          >
            <FormattedMessage id="common.done" defaultMessage="Done" />
          </Button>
        </div>
        <fieldset>
          <legend className="mb-1 px-1 text-xs font-medium text-muted-foreground">
            <FormattedMessage id="bots.avatar.shell" defaultMessage="Shell" />
          </legend>
          <div className="grid grid-cols-6 gap-1">
            {BOT_AVATAR_IDS.map((id) => {
              const label = intl.formatMessage(labels[id])
              return (
                <button
                  key={id}
                  type="button"
                  aria-pressed={id === shell}
                  aria-label={label}
                  title={label}
                  className={optionClass + ' aspect-square p-1'}
                  onClick={() => onChange(composeBotAvatar(id, eyes))}
                >
                  <BotAvatar bot={composeBotAvatar(id, eyes)} className="size-full" />
                </button>
              )
            })}
          </div>
        </fieldset>
        <fieldset className="mt-3">
          <legend className="mb-1 px-1 text-xs font-medium text-muted-foreground">
            <FormattedMessage id="bots.avatar.eyes" defaultMessage="Eyes" />
          </legend>
          <div className="grid grid-cols-4 gap-1">
            {BOT_EYES.map((id) => {
              const label = intl.formatMessage(labels[id])
              return (
                <button
                  key={id}
                  type="button"
                  aria-pressed={id === eyes}
                  aria-label={label}
                  title={label}
                  className={optionClass + ' h-11 px-1'}
                  onClick={() => onChange(composeBotAvatar(shell, id))}
                >
                  <BotEyePreview eyes={id} />
                </button>
              )
            })}
          </div>
        </fieldset>
      </PopoverContent>
    </Popover>
  )
}
