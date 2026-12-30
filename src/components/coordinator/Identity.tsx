import { useId, type ReactNode } from 'react'
import { cn } from '@/lib/utils'

// Keep the same small visual cue in the rail, directory, chat and inspector.
const palettes = [
  'text-indigo-500 dark:text-indigo-300',
  'text-teal-600 dark:text-teal-300',
  'text-sky-600 dark:text-sky-300',
  'text-amber-600 dark:text-amber-300',
  'text-violet-500 dark:text-violet-300',
  'text-rose-500 dark:text-rose-300',
]

function colorOf(key: string) {
  let hash = 0
  for (const ch of key) hash = (hash * 31 + ch.codePointAt(0)!) >>> 0
  return palettes[hash % palettes.length]
}

export function ProjectMark({ id, className }: { id: string; className?: string }) {
  const gradient = useId()
  const front = 'M1 17a4 4 0 0 1 4-4h30a4 4 0 0 1 4 4l-1 11a5.5 5.5 0 0 1-5.5 5.5h-25A5.5 5.5 0 0 1 2 28Z'
  return (
    <svg viewBox="0 0 40 36" aria-hidden className={cn('size-5 shrink-0', colorOf(id), className)}>
      <defs>
        <linearGradient id={gradient} x1="0" y1="0" x2="0.2" y2="1">
          <stop stopColor="currentColor" stopOpacity=".64" />
          <stop offset="1" stopColor="currentColor" stopOpacity=".92" />
        </linearGradient>
      </defs>
      <path
        fill="currentColor"
        d="M2 8a5 5 0 0 1 5-5h8c3 0 4 4 7 4h11a5 5 0 0 1 5 5v16a5 5 0 0 1-5 5H7a5 5 0 0 1-5-5Z"
      />
      <rect x="6" y="9" width="28" height="17" rx="2.4" fill="white" opacity=".65" transform="rotate(-5 20 17)" />
      <rect x="5" y="11" width="30" height="17" rx="2.5" fill="white" />
      <path d={front} fill="var(--color-background)" />
      <path d={front} fill={`url(#${gradient})`} />
    </svg>
  )
}

export function ChatWelcome({
  icon,
  name,
  description,
  children,
}: {
  icon: ReactNode
  name: ReactNode
  description: string
  children?: ReactNode
}) {
  return (
    <div className="absolute inset-0 flex flex-col overflow-auto px-6 py-5" data-testid="coordinator-welcome">
      <div className="m-auto flex w-full max-w-md flex-col items-center text-center">
        {icon}
        <h1 className="mt-4 line-clamp-2 max-w-full break-words text-xl font-semibold tracking-tight">{name}</h1>
        <p className="mt-2 line-clamp-3 max-w-full break-words text-sm leading-relaxed text-muted-foreground">
          {description}
        </p>
        {children && <div className="mt-5 flex flex-wrap justify-center gap-2">{children}</div>}
      </div>
    </div>
  )
}
