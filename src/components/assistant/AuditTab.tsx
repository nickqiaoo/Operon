import { useState } from "react"
import { ChevronDown, ShieldCheck } from "lucide-react"
import { FormattedMessage, useIntl } from "react-intl"
import { cn } from "@/lib/utils"
import type { AuditRecord } from "./types"
import { AuditIconTile, Empty } from "./shared"
import { auditDetail, DECISION_MESSAGES } from "./assistant-i18n"
import { formatRelativeTime } from "@/lib/format"

interface AuditTabProps {
  onActivity?: (chatId: number) => void
  records: AuditRecord[]
}

/**
 * Every permission decision a worker ran into that reached the assistant — the user's answers on
 * approval cards, a site the user named, a step skipped while nobody was watching. Newest first.
 * What an agent's own mode let through never reaches the assistant, so it is not listed here.
 */
export function AuditTab({ records, onActivity }: AuditTabProps) {
  const intl = useIntl()
  const [expanded, setExpanded] = useState<string | null>(null)

  if (records.length === 0) {
    return (
      <Empty icon={ShieldCheck}
        title={intl.formatMessage({ id: "bots.emptyAuditTitle", defaultMessage: "No permission decisions yet" })}
        text={intl.formatMessage({ id: "bots.emptyAuditHint", defaultMessage: "When you approve or deny a request from this bot, your decision will appear here." })}
      />
    )
  }

  return (
    <div className="px-2 pb-4 pt-1">
      {records.map((r) => {
        const open = expanded === r.id
        const linked = onActivity && r.activityId
        return (
          <div key={r.id} className="rounded-lg px-2 py-2">
            <button
              type="button"
              disabled={!linked && !r.args}
              onClick={() => onActivity && r.activityId ? onActivity(Number(r.activityId)) : setExpanded(open ? null : r.id)}
              className="flex w-full items-start gap-3 text-left"
            >
              <AuditIconTile icon={r.icon} />
              <div className="min-w-0 flex-1">
                <div className="break-words text-sm font-medium text-foreground/90">{r.title}</div>
                <div className="break-words text-xs text-muted-foreground">{onActivity && !r.detail ? <FormattedMessage id="bots.activityPrivate" defaultMessage="Private chat" /> : auditDetail(intl, r.detail)}</div>
                <div className="mt-0.5 text-[11px] text-muted-foreground/70">
                  <span className={cn(r.decision === "denied" && "text-status-error")}>
                    <FormattedMessage {...DECISION_MESSAGES[r.decision]} />
                  </span>
                  {" · "}
                  {formatRelativeTime(intl, r.at)}
                </div>
              </div>
              {linked && <ChevronDown className="mt-1 size-3.5 -rotate-90 text-muted-foreground" />}
              {r.args && (
                <ChevronDown
                  className={cn("mt-1 h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform", open && "rotate-180")}
                />
              )}
            </button>
            {open && r.args && (
              <pre className="ml-11 mt-2 max-h-48 overflow-auto rounded-lg border border-border/40 bg-background/40 p-3 text-[11px] leading-relaxed text-muted-foreground">
                {JSON.stringify(r.args, null, 2)}
              </pre>
            )}
          </div>
        )
      })}
    </div>
  )
}
