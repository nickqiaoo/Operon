import { useEffect, useState } from 'react'
import { useAuthedObjectUrl } from './useAuthedObjectUrl'
import { isAttachmentUrl, resolveAttachmentUrl } from '@/lib/attachments'
import { useChatTransport } from '@/lib/chat-api-context'

/**
 * What an `<img>` loads for an image of a conversation: a stored attachment from
 * the machine the conversation lives on, anything else (data:, blob:, https:) as
 * it is. Null until it is known, and while `enabled` is false.
 */
export function useAttachmentSrc(url: string | null, enabled = true): string | null {
  const transport = useChatTransport()
  const stored = url !== null && isAttachmentUrl(url)
  const resolved = stored && enabled ? resolveAttachmentUrl(url, transport) : null
  // The web client's image URLs need the bearer header; desktop's carry the token.
  const authed = useAuthedObjectUrl(__APP_TARGET__ === 'web' ? resolved : null)
  if (!stored) return url
  return __APP_TARGET__ === 'web' ? authed : resolved
}

/**
 * Whether the element given the ref has come near the screen; stays true from then
 * on. For images fetched by script, which `loading="lazy"` does nothing for.
 */
export function useSeen(margin = '600px'): [ref: (element: Element | null) => void, seen: boolean] {
  const [element, setElement] = useState<Element | null>(null)
  const [seen, setSeen] = useState(() => typeof IntersectionObserver === 'undefined')
  useEffect(() => {
    if (seen || !element) return
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) setSeen(true)
      },
      { rootMargin: margin },
    )
    observer.observe(element)
    return () => observer.disconnect()
  }, [element, seen, margin])
  return [setElement, seen]
}
