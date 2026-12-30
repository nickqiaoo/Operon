export type PullPolicy = { watch: boolean; fixCI: boolean; addressReviews: boolean; reply: boolean }
export const defaultPullPolicy: PullPolicy = { watch: true, fixCI: false, addressReviews: false, reply: false }

export type PullSnapshot = {
  title: string
  state: 'OPEN' | 'CLOSED' | 'MERGED'
  isDraft: boolean
  headRefOid: string
  baseRefOid: string
  headRefName: string
  baseRefName: string
  reviewDecision: string
  mergeStateStatus: string
  autoMerge: boolean
  additions: number
  deletions: number
  changedFiles: number
  checks: { passed: number; pending: number; failed: string[] }
  updatedAt?: string
  commentCount?: number
  fetchedAt: number
}

export type ThreadPull = {
  url: string
  snapshot?: PullSnapshot
  unavailable?: boolean
  policy?: PullPolicy
  notice?: string
}

export type PullDetails = PullSnapshot & {
  author?: string
  isCrossRepository?: boolean
  comments?: { id?: string; author: string; body: string; path?: string; line?: number; url?: string }[]
  inlineUnavailable?: boolean
  body: string
  reviews: { id?: string; author: string; state: string; body: string }[]
  runs: { name: string; status: string; url?: string }[]
}

export type ThreadPrSource = { chatId: number; linkId: string; messageUid: string }

export type ThreadDelivery = {
  progress?: string
  summary?: string
  pulls?: ThreadPull[]
  changes?: { messageUid: string; count: number; additions: number; deletions: number; overlapped?: boolean }
}

export type PullAction = { url: string } & (
  | { action: 'view' }
  | { action: 'watch'; policy: PullPolicy | null }
  | { action: 'diff'; head: string; base: string }
  | { action: 'merge'; head: string; base: string; baseRefName: string; method: 'merge' | 'squash' | 'rebase' }
)

export function pullStage(pr?: PullSnapshot) {
  if (!pr || pr.state !== 'OPEN' || pr.isDraft) return
  if (pr.reviewDecision === 'APPROVED' && (pr.autoMerge || canMergePull(pr))) return 'landing'
  if (pr.reviewDecision !== 'CHANGES_REQUESTED' && !pr.checks.failed.length) return 'review'
}

export function canMergePull(pr: PullSnapshot) {
  return (
    pr.state === 'OPEN' &&
    !pr.isDraft &&
    !pr.checks.failed.length &&
    !pr.checks.pending &&
    !['CHANGES_REQUESTED', 'REVIEW_REQUIRED'].includes(pr.reviewDecision) &&
    !['BLOCKED', 'DIRTY', 'BEHIND', 'DRAFT'].includes(pr.mergeStateStatus)
  )
}
