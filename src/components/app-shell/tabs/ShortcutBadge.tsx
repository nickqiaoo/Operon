import { formatAccelerator } from '@/lib/shortcuts/accelerator'
import { commandIdForTabType, defaultKeysFor } from '@/lib/shortcuts/commands'
import { useShortcutsStore } from '@/stores/shortcuts-store'
import { cn } from '@/lib/utils'
import type { TabType } from './types'

const NO_KEYS: string[] = []

/**
 * A command's key hint. Reads the live binding rather than a hard-coded string,
 * so a shortcut rebound in Settings prints its new keys here. Renders nothing
 * for a command left unbound.
 */
export function CommandKeys({ commandId, className }: { commandId: string | undefined; className?: string }) {
  // Both branches return references the store already holds, so this selector
  // is identity-stable between unrelated store updates.
  const bindings = useShortcutsStore((s) =>
    commandId == null ? NO_KEYS : (s.overrides[commandId] ?? defaultKeysFor(commandId)),
  )

  const first = bindings[0]
  if (first == null) return null

  return (
    <kbd
      className={cn(
        'shrink-0 rounded-md bg-muted px-1.5 py-0.5 font-sans text-[11px] leading-4 text-muted-foreground',
        className,
      )}
    >
      {formatAccelerator(first)}
    </kbd>
  )
}

/** The key hint next to a new-tab entry; nothing for an entry with no command. */
export function ShortcutBadge({ tabType, className }: { tabType: TabType; className?: string }) {
  return <CommandKeys commandId={commandIdForTabType(tabType)} className={className} />
}
