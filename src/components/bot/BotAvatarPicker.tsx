import { useState } from "react"
import { useIntl } from "react-intl"
import { Check, Pencil } from "lucide-react"
import { BOT_AVATAR_IDS, type BotAvatarId } from "@shared/bot-avatars"
import { BotAvatar } from "@/components/icons/BotAvatar"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"

export function BotAvatarPicker({ value, onChange }: {
  value: BotAvatarId
  onChange: (avatar: BotAvatarId) => void
}) {
  const intl = useIntl()
  const [open, setOpen] = useState(false)
  const title = intl.formatMessage({ id: "bots.avatar.choose", defaultMessage: "Choose avatar" })
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button type="button" data-testid="bot-avatar-picker" aria-label={title} title={title}
          className="relative shrink-0 rounded-xl outline-none hover:bg-row-hover focus-visible:ring-2 focus-visible:ring-ring/50">
          <BotAvatar bot={value} className="size-16" />
          <span className="absolute -bottom-0.5 -right-0.5 grid size-5 place-items-center rounded-full bg-background text-muted-foreground shadow-card">
            <Pencil className="size-3" />
          </span>
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" aria-label={title} className="w-[min(19rem,calc(100vw-2rem))] p-3"
        onOpenAutoFocus={event => {
          if (!(event.currentTarget instanceof HTMLElement)) return
          event.preventDefault()
          event.currentTarget.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus()
        }}>
        <p className="mb-2 px-1 text-sm font-medium">{title}</p>
        <div className="grid grid-cols-4 gap-1">
          {BOT_AVATAR_IDS.map((avatar, index) => (
            <button key={avatar} type="button" aria-pressed={avatar === value}
              aria-label={intl.formatMessage({ id: "bots.avatar.option", defaultMessage: "Avatar {number}" }, { number: String(index + 1).padStart(2, "0") })}
              className="relative grid aspect-square place-items-center rounded-xl p-1.5 outline-none hover:bg-row-hover focus-visible:ring-2 focus-visible:ring-ring/60 aria-pressed:bg-tint-muted"
              onClick={() => { onChange(avatar); setOpen(false) }}>
              <BotAvatar bot={avatar} className="size-full" />
              {avatar === value && <Check className="absolute bottom-0.5 right-0.5 size-4 rounded-full bg-tint p-0.5 text-tint-fg" strokeWidth={3} />}
            </button>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  )
}
