import type { ComponentProps } from "react"
import { Info } from "lucide-react"

/** Session panel entry icon, shared by desktop top bar and mobile header. */
export function SessionPanelIcon(props: ComponentProps<typeof Info>) {
  return <Info aria-hidden="true" {...props} />
}
