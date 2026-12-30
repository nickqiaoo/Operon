import { useContext } from 'react'
import { useIntl } from 'react-intl'
import { toast } from 'sonner'
import { MessageAction } from '@/components/ai-elements/message'
import { NativeFeaturesContext } from '@/components/mobile/useMobileTabs'
import { useIsMobileShell } from '@/hooks/useIsMobile'
import { isNativeApp, NativeShell } from '@/lib/native'

export function ShareButton({ text }: { text: string }) {
  const intl = useIntl()
  const mobile = useIsMobileShell()
  const supportsShare = useContext(NativeFeaturesContext).shareText
  const native = isNativeApp() && supportsShare
  if (!native && (!mobile || typeof navigator.share !== 'function')) return null

  async function share(button: HTMLButtonElement) {
    try {
      if (native) {
        // Pin the iPad popover to the tapped button even in a resized window.
        const rect = button.getBoundingClientRect()
        await NativeShell.shareText({
          text,
          x: (rect.left + rect.width / 2) / window.innerWidth,
          y: (rect.top + rect.height / 2) / window.innerHeight,
        })
      } else {
        await navigator.share({ text })
      }
    } catch (error) {
      if (error && typeof error === 'object' && 'name' in error && error.name === 'AbortError') return
      toast.error(
        intl.formatMessage({ id: 'editor.action.shareFailed', defaultMessage: 'Could not open the share sheet.' }),
      )
    }
  }

  return (
    <MessageAction
      label={intl.formatMessage({ id: 'editor.action.share', defaultMessage: 'Share' })}
      onClick={(event) => void share(event.currentTarget)}
    >
      <svg
        aria-hidden="true"
        viewBox="0 0 24 24"
        className="size-3.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M8 6.5 12 2.5l4 4M12 3v11M7.5 10H6a2 2 0 0 0-2 2v6.5a3 3 0 0 0 3 3h10a3 3 0 0 0 3-3V12a2 2 0 0 0-2-2h-1.5" />
      </svg>
    </MessageAction>
  )
}
