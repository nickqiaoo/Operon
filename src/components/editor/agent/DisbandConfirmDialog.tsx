import { FormattedMessage } from 'react-intl'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import type { PeerTeamDTO } from '@/types/peers'

/** Disbanding stops running teammates. Teams bundles with per-team stats retain accepted mail. */
export function DisbandConfirmDialog({
  team,
  onCancel,
  onConfirm,
}: {
  team: PeerTeamDTO | null
  onCancel: () => void
  onConfirm: () => void
}) {
  const members = team?.members ?? []
  const running = members.filter((m) => m.status === 'running').length

  return (
    <ConfirmDialog
      open={team !== null}
      destructive
      title={
        <FormattedMessage
          id="editor.team.disband.title"
          defaultMessage="Disband {name}?"
          values={{ name: team?.name ?? '' }}
        />
      }
      description={
        <>
          {team?.stats ? (
            <FormattedMessage
              id="editor.team.disband.queued"
              defaultMessage="Closes {count, plural, =0 {the team} one {# teammate's session} other {# teammates' sessions}} and frees their names. Queued messages may still arrive."
              values={{ count: members.length }}
            />
          ) : (
            <FormattedMessage
              id="editor.team.disband.desc"
              defaultMessage="Closes {count, plural, =0 {the team} one {# teammate's session} other {# teammates' sessions}} and frees their names. Undelivered messages between them are dropped."
              values={{ count: members.length }}
            />
          )}
          {running > 0 && (
            <>
              <br />
              <br />
              <span className="text-status-warn">
                <FormattedMessage
                  id="editor.team.disband.running"
                  defaultMessage="{count, plural, one {# teammate is} other {# teammates are}} working right now and will be cut off mid-task."
                  values={{ count: running }}
                />
              </span>
            </>
          )}
          <br />
          <br />
          <FormattedMessage
            id="editor.team.disband.transcripts"
            defaultMessage="Their conversations are kept — you can still open and read them afterwards."
          />
        </>
      }
      confirmLabel={<FormattedMessage id="editor.team.disband.confirm" defaultMessage="Disband" />}
      onCancel={onCancel}
      onConfirm={onConfirm}
    />
  )
}
