import { useNavigationStore } from '@/stores/navigation-store'
import { normalPullUrl } from './code-review-queries'
import { openExternalUrl } from './open-external'

/** The phone layout has no Code Review page. */
const isPhoneShell = () => __APP_TARGET__ === 'web' && window.matchMedia('(max-width: 768px)').matches

/** Opens a pull request on the Code Review page; anything that page cannot show opens in the browser. */
export function openPull(url: string): void {
  // A fragment names one comment, which only GitHub can scroll to.
  const known = isPhoneShell() || url.includes('#') ? undefined : normalPullUrl(url)
  if (!known) return openExternalUrl(url)
  const nav = useNavigationStore.getState()
  for (const page of nav.pages) nav.closePage(page.kind)
  nav.showMain({ kind: 'code-review', url: known })
}
