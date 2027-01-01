import { createIntl } from 'react-intl'
import { expect, it } from 'vitest'
import zh from '@/i18n/locales/zh-CN.json'
import type { Notification } from '@/types/notification'
import { localizeNotification } from './localize-notification'

const intl = createIntl({ locale: 'zh-CN', messages: zh })
// As server/src/app.ts words them.
const paired = (access: string) =>
  ({
    kind: 'device_paired',
    title: 'Machine paired',
    body: `MacBook-Pro.local is now paired with this machine${access}. Fingerprint AVTQ-PZ4S. Revoke it in Settings → Remote if this was not you.`,
  }) as Notification

it('translates the notice about a paired machine, and whether it can open this one', () => {
  expect(localizeNotification(paired(' and can open it'), intl)).toEqual({
    title: '电脑已配对',
    body: 'MacBook-Pro.local 已和这台电脑配对，可以打开这台电脑。指纹 AVTQ-PZ4S。如果不是你本人操作，请在 设置 → 远程 中撤销。',
  })
  expect(localizeNotification(paired(''), intl).body).toContain('已和这台电脑配对。指纹 AVTQ-PZ4S。')
})
