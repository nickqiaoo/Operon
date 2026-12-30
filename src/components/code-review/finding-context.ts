import { createContext } from 'react'
import type { ReviewFinding } from '@shared/code-review'

/** Shows a finding on its line of the diff. Null where there is no diff beside the chat. */
export const OpenFindingContext = createContext<
  ((finding: Pick<ReviewFinding, 'path' | 'side' | 'line'>) => void) | null
>(null)
