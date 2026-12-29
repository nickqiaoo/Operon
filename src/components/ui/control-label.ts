import { createContext } from "react"

/** The id of the text naming the control beside it. A row provides it, so its switch needs no `aria-label` of its own. */
export const ControlLabelContext = createContext<string | undefined>(undefined)
