import { formatAccelerator } from "@/lib/shortcuts/accelerator"
import { useShortcutsStore } from "@/stores/shortcuts-store"

/** "Back (⌘[)", or "Back (Ctrl+[)" off macOS: the label, with the key bound to it now, if any. */
export function useLabelWithShortcut(commandId: string, label: string): string {
  const key = useShortcutsStore((s) => s.keysFor(commandId)[0])
  const shortcut = key ? formatAccelerator(key) : ""
  return shortcut ? `${label} (${shortcut})` : label
}
