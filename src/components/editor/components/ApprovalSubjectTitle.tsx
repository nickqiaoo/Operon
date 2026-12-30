import { FormattedMessage } from 'react-intl'
import type { ApprovalSubject } from '@operon/agent-runtime'

/** A site as people say it: the host, or the origin as given when it is not a URL. */
export function siteName(origin: string): string {
  try {
    return new URL(origin).host || origin
  } catch {
    return origin
  }
}

/** The question an approval card asks, naming the app or site rather than the script using it. */
export function ApprovalSubjectTitle({ subject }: { subject: ApprovalSubject }) {
  if (subject.kind === 'app' && subject.app) {
    return (
      <FormattedMessage
        id="editor.confirm.useApp"
        defaultMessage="Allow Operon to use {app}?"
        values={{ app: subject.app.name }}
      />
    )
  }
  if (subject.kind === 'history') {
    return (
      <FormattedMessage id="editor.confirm.readHistory" defaultMessage="Allow Operon to read your browsing history?" />
    )
  }
  const site = subject.origin ? siteName(subject.origin) : undefined
  if (site && subject.kind === 'site') {
    return (
      <FormattedMessage id="editor.confirm.openSite" defaultMessage="Allow Operon to open {site}?" values={{ site }} />
    )
  }
  if (site && subject.kind === 'upload') {
    return (
      <FormattedMessage
        id="editor.confirm.uploadTo"
        defaultMessage="Allow Operon to upload files to {site}?"
        values={{ site }}
      />
    )
  }
  if (site && subject.kind === 'download') {
    return (
      <FormattedMessage
        id="editor.confirm.downloadFrom"
        defaultMessage="Allow Operon to download files from {site}?"
        values={{ site }}
      />
    )
  }
  return <>{subject.message}</>
}
