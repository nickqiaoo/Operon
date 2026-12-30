import { BotAvatar } from './BotAvatar'
import type { Agent } from '@/types/channel'
import { Bot, User } from 'lucide-react'
import { cn } from '@/lib/utils'
import { providerLogo } from '@/lib/provider-logos'
import { LogoImage } from './LogoImage'

// Keep avatar boxes round for overlapping member lists and activity timelines.
const SIZE_CLASSES: Record<NonNullable<AgentAvatarProps['size']>, { box: string; img: string }> = {
  sm: { box: 'w-6 h-6', img: 'w-4 h-4' },
  md: { box: 'w-8 h-8', img: 'w-5 h-5' },
  lg: { box: 'w-10 h-10', img: 'w-7 h-7' },
}

interface AgentAvatarProps {
  /** A saved Bot has its own identity across assignments and channels. */
  agent?: Pick<Agent, 'id' | 'avatarId'> | null
  /** Provider / agent id (`claude-code`, `codex`, `gemini`, …). Falls back to a neutral icon if unknown. */
  provider?: string | null
  size?: 'sm' | 'md' | 'lg'
  className?: string
}

/**
 * An agent as an actor — who is doing the work (a task's assignee, a channel message, a
 * coding agent's row). Provider-only sessions show the provider's logo.
 * Controls (model pickers, tabs, chips) use `ProviderIcon` instead.
 */
export function AgentAvatar({ agent, provider, size = 'md', className }: AgentAvatarProps) {
  const dims = SIZE_CLASSES[size]
  if (agent) {
    return (
      <span className={cn('inline-flex flex-none items-center justify-center rounded-full', dims.box, className)}>
        <BotAvatar bot={agent} className="size-full" />
      </span>
    )
  }
  const logo = providerLogo(provider)
  return (
    <div className={cn('flex-none flex items-center justify-center rounded-full', dims.box, className)}>
      {logo ? (
        <LogoImage logo={logo} className={dims.img} />
      ) : (
        <Bot className={cn(dims.img, 'text-muted-foreground')} />
      )}
    </div>
  )
}

export function UserAvatar({ size = 'md', className }: Pick<AgentAvatarProps, 'size' | 'className'>) {
  const dims = SIZE_CLASSES[size]
  return (
    <div
      className={cn(
        'flex-none flex items-center justify-center rounded-full text-muted-foreground',
        dims.box,
        className,
      )}
    >
      <User className={dims.img} />
    </div>
  )
}
