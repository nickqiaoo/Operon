import { useId, type ReactNode } from 'react'

import { ControlLabelContext } from '@/components/ui/control-label'
import { cn } from '@/lib/utils'

export function SettingsSection({
  title,
  description,
  action,
  className,
  children,
}: {
  /** Left out for the one group that would repeat the page's name. */
  title?: ReactNode
  description?: ReactNode
  action?: ReactNode
  className?: string
  children?: ReactNode
}) {
  const titleId = useId()
  return (
    <section className={cn('settings-section space-y-4', className)}>
      {(title || description || action) && (
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            {title && (
              <h2 id={titleId} className="mb-1 text-sm font-semibold">
                {title}
              </h2>
            )}
            {description && <div className="text-xs text-muted-foreground">{description}</div>}
          </div>
          {action && (
            <div className="flex shrink-0 items-center gap-1.5">
              <ControlLabelContext value={title ? titleId : undefined}>{action}</ControlLabelContext>
            </div>
          )}
        </div>
      )}
      {children}
    </section>
  )
}

/**
 * A label/description on the left and a control on the right, for the toggle-and-
 * picker lists inside a SettingsSection. Consecutive rows divide themselves; put
 * them in a plain `<div>` so the first one doesn't draw a rule under the header.
 * The title names a switch in `control`.
 */
export function SettingsRow({
  title,
  description,
  control,
}: {
  title: ReactNode
  description?: ReactNode
  control: ReactNode
}) {
  const titleId = useId()
  return (
    <div className="flex items-center justify-between gap-6 border-t border-border/40 py-3 first:border-t-0 first:pt-0 last:pb-0 dark:border-border/35">
      <div className="min-w-0 space-y-0.5">
        <div id={titleId} className="text-sm font-medium">
          {title}
        </div>
        {description && <div className="text-xs text-muted-foreground">{description}</div>}
      </div>
      <div className="shrink-0">
        <ControlLabelContext value={titleId}>{control}</ControlLabelContext>
      </div>
    </div>
  )
}
