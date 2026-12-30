import { SiSlack, SiTelegram } from 'react-icons/si'
import { cn } from '@/lib/utils'

export function MessagingIcon({ source, className }: { source: string; className?: string }) {
  return source === 'telegram' ? (
    <SiTelegram aria-hidden className={cn('size-4 shrink-0 rounded-full bg-white text-[#229ED9]', className)} />
  ) : (
    <SiSlack aria-hidden className={cn('size-4 shrink-0 text-[#611f69] dark:text-[#dfabe6]', className)} />
  )
}
