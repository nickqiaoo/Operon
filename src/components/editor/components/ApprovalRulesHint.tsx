import { useIntl } from 'react-intl';
import type { ApprovalOption } from '@operon/agent-runtime';
import { cn } from '@/lib/utils';
import { approvalOptionLabel, lastingApprovalRules } from './approval-options';

/**
 * Footnote beneath approval buttons showing what a lasting allow covers and
 * where the agent writes it (e.g. `.claude/settings.local.json`).
 */
export function ApprovalRulesHint({
  options,
  className,
}: {
  options: ApprovalOption[] | undefined;
  className?: string;
}) {
  const intl = useIntl();
  const rules = lastingApprovalRules(options);
  if (rules.length === 0) return null;

  return (
    <div className={cn('space-y-0.5 text-[11px] leading-relaxed text-muted-foreground', className)}>
      {rules.map((option) => (
        <div key={option.id} className="break-words">
          <span className="font-medium text-muted-foreground/90">
            {intl.formatMessage(
              { id: 'editor.approval.optionRulePrefix', defaultMessage: '{option}: ' },
              { option: approvalOptionLabel(option, intl, true) },
            )}
          </span>
          {option.rule ? <code className="font-mono text-[11px] text-foreground/75">{option.rule}</code> : null}
          {option.rule && option.savedTo ? <span className="mx-1.5 opacity-50">·</span> : null}
          {option.savedTo ? (
            <span>
              {intl.formatMessage(
                { id: 'editor.approval.savedTo', defaultMessage: 'Saved to {path}' },
                { path: <code className="font-mono text-[11px] text-foreground/75">{option.savedTo}</code> },
              )}
            </span>
          ) : null}
        </div>
      ))}
    </div>
  );
}
