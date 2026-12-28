import { defineMessages } from "react-intl"
import type { MergeBlock, MergeMethod, ReviewState } from "@shared/code-review"

/** Why a pull request cannot be merged, as the Merge button and the overview say it. */
export const mergeBlockMessages: Record<MergeBlock, { id: string; defaultMessage: string }> = defineMessages({
  closed: { id: "codeReview.merge.closed", defaultMessage: "This pull request is closed" },
  draft: { id: "codeReview.merge.draft", defaultMessage: "This pull request is still a draft" },
  permission: { id: "codeReview.merge.permission", defaultMessage: "You don’t have permission to merge here" },
  conflicts: { id: "codeReview.merge.conflicts", defaultMessage: "There are merge conflicts" },
  "checks-failed": { id: "codeReview.merge.checksFailed", defaultMessage: "Required checks failed" },
  "checks-pending": { id: "codeReview.merge.checksPending", defaultMessage: "Waiting for required checks" },
  "changes-requested": { id: "codeReview.merge.changesRequested", defaultMessage: "Changes were requested" },
  "review-required": { id: "codeReview.merge.reviewRequired", defaultMessage: "A review is required" },
  behind: { id: "codeReview.merge.behind", defaultMessage: "The branch is behind its base" },
  blocked: { id: "codeReview.merge.blocked", defaultMessage: "The repository’s rules don’t allow merging yet" },
  unknown: { id: "codeReview.merge.unknown", defaultMessage: "GitHub is still checking for conflicts" },
})

export const mergeMethodMessages: Record<MergeMethod, { id: string; defaultMessage: string }> = defineMessages({
  merge: { id: "codeReview.method.merge", defaultMessage: "Merge commit" },
  squash: { id: "codeReview.method.squash", defaultMessage: "Squash" },
  rebase: { id: "codeReview.method.rebase", defaultMessage: "Rebase" },
})

export const reviewStateMessages: Record<ReviewState, { id: string; defaultMessage: string }> = defineMessages({
  APPROVED: { id: "codeReview.state.approved", defaultMessage: "Approved" },
  CHANGES_REQUESTED: { id: "codeReview.state.changesRequested", defaultMessage: "Changes requested" },
  COMMENTED: { id: "codeReview.state.commented", defaultMessage: "Commented" },
  DISMISSED: { id: "codeReview.state.dismissed", defaultMessage: "Dismissed" },
  PENDING: { id: "codeReview.state.pending", defaultMessage: "Pending" },
})
