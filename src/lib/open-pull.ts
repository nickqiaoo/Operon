import { useNavigationStore } from '@/stores/navigation-store'
import { normalPullUrl } from './code-review-queries'
import { openExternalUrl } from './open-external'

let phone: ((url: string) => void) | null = null

/** While the phone shell is up, pull requests open on its own page, over whatever is on screen. */
export function onPhoneOpenPull(open: (url: string) => void): () => void {
  phone = open
  return () => {
    if (phone === open) phone = null
  }
}

/** Opens a pull request on the Code Review page; anything that page cannot show opens in the browser. */
export function openPull(url: string): void {
  // A fragment names one comment, which only GitHub can scroll to.
  const known = url.includes('#') ? undefined : normalPullUrl(url)
  if (!known) return openExternalUrl(url)
  if (phone) return phone(known)
  const nav = useNavigationStore.getState()
  for (const page of nav.pages) nav.closePage(page.kind)
  nav.showMain({ kind: 'code-review', url: known })
}
