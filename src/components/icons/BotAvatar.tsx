import type { ReactElement } from 'react'
import { botAvatarId, botAvatarParts, type BotAvatarId, type BotEyes, type BotShell } from '@shared/bot-avatars'
import { cn } from '@/lib/utils'

const ink = '#25262b'
const ivory = '#fff2d7'

function Eyes({ x = 48, y, expression }: { x?: number; y: number; expression: BotEyes }) {
  const arc = 'M-7 3 Q0 -8 7 3'
  return (
    <g transform={`translate(${x} ${y})`} fill="none" stroke={ivory} strokeWidth="6" strokeLinecap="round">
      <g className="bot-eyes">
        {[-11, 11].map((dx) => {
          if (expression === 'dots') return <circle key={dx} cx={dx} r="5" fill={ivory} stroke="none" />
          if (expression === 'stars' || expression === 'hearts') {
            const star = 'M0 -8Q1.5 -1.5 8 0Q1.5 1.5 0 8Q-1.5 1.5 -8 0Q-1.5 -1.5 0 -8Z'
            const heart = 'M0 7C-2 5 -8 1 -8 -3C-8 -8 -2 -9 0 -5C2 -9 8 -8 8 -3C8 1 2 5 0 7Z'
            return (
              <path
                key={dx}
                transform={`translate(${dx} 0)`}
                fill={ivory}
                stroke={ivory}
                strokeWidth="1.2"
                strokeLinejoin="round"
                d={expression === 'stars' ? star : heart}
              />
            )
          }
          const smile = expression === 'smile' || (expression === 'wink' && dx > 0)
          if (expression === 'focused') return <path key={dx} transform={`translate(${dx} 0)`} d="M-4 0H4" />
          if (smile || expression === 'rest')
            return (
              <path key={dx} transform={`translate(${dx} 0) scale(1 ${smile ? 1 : -1})`} strokeWidth="4.4" d={arc} />
            )
          return <path key={dx} transform={`translate(${dx} 0)`} d="M0 -4.5V4.5" strokeWidth="7" />
        })}
      </g>
    </g>
  )
}

export function BotEyePreview({ eyes }: { eyes: BotEyes }) {
  return (
    <svg viewBox="0 0 58 32" aria-hidden="true" className="w-12 max-w-full">
      <rect width="58" height="32" rx="16" fill={ink} />
      <Eyes x={29} y={16} expression={eyes} />
    </svg>
  )
}

const faces: Record<BotShell, (eyes: BotEyes) => ReactElement> = {
  headphones: (eyes) => (
    <>
      <path d="M15 48V40C15 4 81 4 81 40V48" fill="none" stroke="#4066cf" strokeWidth="7" />
      <rect x="3" y="40" width="90" height="34" rx="12" fill="#3052ad" />
      <path fill="#5784eb" d="M16 56Q16 30 43 30H53Q80 30 80 56V69Q80 85 63 85H33Q16 85 16 69Z" />
      <rect x="23" y="45" width="50" height="31" rx="13" fill={ink} />
      <Eyes y={60} expression={eyes} />
    </>
  ),
  fox: (eyes) => (
    <>
      <path fill="#fa7917" d="M12 49L23 14Q25 8 29 13L42 34H54L67 13Q71 8 73 14L84 49Z" />
      <path
        fill="#ff9422"
        d="M8 55Q7 52 10 49L30 32Q32 30 36 30H60Q64 30 66 32L86 49Q89 52 88 55L79 78Q76 85 69 85H27Q20 85 17 78Z"
      />
      <path
        fill={ink}
        d="M18 61Q17 58 19 56L32 43Q34 41 37 41H59Q62 41 64 43L77 56Q79 58 78 61L73 73Q72 76 68 76H28Q24 76 23 73Z"
      />
      <Eyes y={59} expression={eyes} />
    </>
  ),
  sprout: (eyes) => (
    <>
      <path fill="#279566" d="M46 37Q44 30 46 24Q26 26 26 9Q43 7 48 21Q55 5 71 7Q70 25 51 24L50 37Z" />
      <path fill="#31a272" d="M10 63C10 45 27 29 48 29S86 45 86 63Q86 86 62 86H34Q10 86 10 63" />
      <rect x="20" y="46" width="56" height="30" rx="15" fill={ink} />
      <Eyes y={61} expression={eyes} />
    </>
  ),
  antenna: (eyes) => (
    <>
      <path d="M35 39L21 18M61 39L75 18" stroke="#664592" strokeWidth="5" />
      <g fill="#7955a9">
        <circle cx="21" cy="18" r="6.5" />
        <circle cx="75" cy="18" r="6.5" />
        <ellipse cx="48" cy="37" rx="18" ry="12" />
        <rect x="5" y="47" width="86" height="25" rx="6" />
      </g>
      <rect x="13" y="34" width="70" height="52" rx="11" fill="#a37bce" />
      <rect x="22" y="43" width="52" height="34" rx="10" fill={ink} />
      <Eyes y={60} expression={eyes} />
    </>
  ),
  builder: (eyes) => (
    <>
      <ellipse cx="48" cy="54" rx="44" ry="10" fill="#d88206" />
      <rect x="14" y="44" width="68" height="40" rx="15" fill="#ffbd24" />
      <rect x="21" y="49" width="54" height="26" rx="13" fill={ink} />
      <Eyes y={62} expression={eyes} />
      <path fill="#ffce36" d="M14 47Q17 16 48 16T82 47Z" />
      <rect x="39" y="11" width="18" height="34" rx="6" fill="#f6a619" />
      <path fill="#ffb423" d="M4 55Q3 37 48 37T92 55C84 47 12 47 4 55" />
    </>
  ),
  bunny: (eyes) => (
    <>
      <path fill="#f46283" d="M27 49C11 13 21 3 30 6Q41 8 41 45M49 42Q57 -2 83 23C93 34 78 44 65 29L61 49Z" />
      <path fill="#cc4264" d="M53 34Q59 7 66 30L61 46Z" />
      <path fill={ivory} d="M31 42Q22 15 30 16Q35 16 36 39M56 39L61 24L67 31L62 42Z" />
      <path fill="#f65d80" d="M13 67Q16 37 48 37T83 67Q84 88 48 88T13 67" />
      <ellipse cx="48" cy="63" rx="24" ry="17" fill={ink} />
      <Eyes y={63} expression={eyes} />
    </>
  ),
  wings: (eyes) => (
    <>
      <path
        fill="#078b8d"
        d="M31 35L4 22Q0 33 15 42L2 38Q1 49 17 55L5 53Q9 65 28 65H68Q87 65 91 53L79 55Q95 49 94 38L81 42Q96 33 92 22L65 35Z"
      />
      <path fill="#15acae" d="M44 17Q48 15 52 17C87 36 91 58 65 72L52 79Q48 81 44 79L31 72C5 58 9 36 44 17" />
      <rect x="23" y="36" width="50" height="30" rx="15" fill={ink} />
      <Eyes y={51} expression={eyes} />
    </>
  ),
  astronaut: (eyes) => (
    <>
      <rect x="5" y="38" width="86" height="26" rx="7" fill="#df4948" />
      <circle cx="48" cy="49" r="37" fill="#ef605a" />
      <circle cx="48" cy="49" r="27" fill={ink} stroke={ivory} strokeWidth="6" />
      <Eyes y={49} expression={eyes} />
    </>
  ),
  wizard: (eyes) => (
    <>
      <ellipse cx="48" cy="60" rx="45" ry="11" fill="#30335a" />
      <rect x="17" y="48" width="62" height="36" rx="16" fill="#494c94" />
      <rect x="24" y="48" width="48" height="30" rx="14" fill={ink} />
      <Eyes y={65} expression={eyes} />
      <path fill="#474990" d="M19 51C33 9 47 -3 71 22Q74 31 57 23L74 52Z" />
      <path fill="#859ff7" d="M25 37Q44 31 64 37L70 48H21Z" />
      <path fill="#424589" d="M3 61C2 31 94 31 93 61C81 48 15 48 3 61" />
    </>
  ),
  whale: (eyes) => (
    <>
      <path fill="#1ca5b3" d="M62 40Q72 35 70 26Q56 26 56 11Q67 11 73 20Q77 12 90 11Q91 25 76 26Q76 32 83 43L86 62Z" />
      <path fill="#2bb4c1" d="M7 60C7 16 87 14 87 60Q87 83 65 83H31Q7 83 7 60Z" />
      <rect x="18" y="45" width="58" height="29" rx="15" fill={ink} />
      <Eyes x={47} y={59} expression={eyes} />
    </>
  ),
  bear: (eyes) => (
    <>
      <g fill={ivory} stroke="#b85827" strokeWidth="8">
        <circle cx="22" cy="28" r="12" />
        <circle cx="74" cy="28" r="12" />
      </g>
      <rect x="9" y="24" width="78" height="59" rx="23" fill="#cf6e32" />
      <rect x="19" y="38" width="58" height="35" rx="16" fill={ink} />
      <Eyes y={55} expression={eyes} />
    </>
  ),
  saucer: (eyes) => (
    <>
      <circle cx="48" cy="41" r="26" fill="#cfe496" />
      <path d="M31 34Q34 27 43 25" fill="none" stroke="#fffbe2" strokeWidth="5" strokeLinecap="round" />
      <ellipse cx="48" cy="59" rx="43" ry="21" fill="#829624" />
      <path fill="#adc93a" d="M2 58C19 27 77 27 94 58Q99 72 48 72T2 58" />
      <rect x="21" y="45" width="54" height="23" rx="12" fill={ink} />
      <Eyes y={56} expression={eyes} />
    </>
  ),
}

export function BotAvatar({
  bot,
  className,
}: {
  bot: BotAvatarId | { id: number; avatarId?: BotAvatarId }
  className?: string
}) {
  const avatar = typeof bot === 'string' ? bot : botAvatarId(bot)
  const { shell, eyes } = botAvatarParts(avatar)
  return (
    <svg viewBox="0 0 96 96" aria-hidden="true" data-bot-avatar={avatar} className={cn('size-6 shrink-0', className)}>
      {faces[shell](eyes)}
    </svg>
  )
}
