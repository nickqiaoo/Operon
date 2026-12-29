import { FormattedMessage } from "react-intl"
import { ChevronRight, GitPullRequest } from "lucide-react"
import { FIRST } from "@/components/code-review/PullListPane"
import { repoName } from "@/components/code-review/parts"
import { ChatApiProvider } from "@/lib/chat-api-context"
import { usePullList } from "@/lib/code-review-queries"
import { useReviewMachine } from "./use-review-machine"

/**
 * On Focus, while pull requests wait for the user's review. One row for all of them, and
 * not counted on the tab: those are work to get to, while what Needs you is holding an agent up.
 */
export function MobileReviewRequests({ active, onOpen }: { active: boolean; onOpen: () => void }) {
  const { found } = useReviewMachine(active)
  return found && <ChatApiProvider nodeId={found.nodeId}><Requests active={active} onOpen={onOpen} /></ChatApiProvider>
}

function Requests({ active, onOpen }: { active: boolean; onOpen: () => void }) {
  const { data } = usePullList("review", FIRST, active)
  if (!data?.total) return null
  return (
    <button type="button" onClick={onOpen} className="mt-3 flex min-h-mobile-row w-full items-center gap-3 rounded-xl bg-field px-3 py-2 text-left active:bg-field-hover">
      <GitPullRequest className="size-5 shrink-0 text-status-ok" strokeWidth={1.75} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[15px] font-medium">
          <FormattedMessage id="codeReview.requests" defaultMessage="{count, plural, one {# pull request to review} other {# pull requests to review}}" values={{ count: data.total }} />
        </span>
        <span className="block truncate text-[13px] text-muted-foreground">
          {data.items.slice(0, 3).map((item) => `${repoName(item.repo)} #${item.number}`).join(" · ")}
        </span>
      </span>
      <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
    </button>
  )
}
