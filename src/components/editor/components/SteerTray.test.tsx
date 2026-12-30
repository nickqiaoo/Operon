import { renderToStaticMarkup } from 'react-dom/server'
import { IntlProvider } from 'react-intl'
import { describe, expect, it } from 'vitest'
import { SteerTray } from './SteerTray'
import type { LiveSteerItem } from './steer-message'

describe('SteerTray delivery uncertainty', () => {
  it('allows retry only for known unsent messages and keeps uncertain messages dismissible', () => {
    const render = (status: 'failed' | 'unknown') =>
      renderToStaticMarkup(
        <IntlProvider locale="en">
          <SteerTray
            items={[{ localId: 'local', messageId: 'client', text: 'adjust', status }]}
            canRetry
            canWithdraw
            canSendNow
            onControl={() => undefined}
            onRetry={() => undefined}
            onDismiss={() => undefined}
          />
        </IntlProvider>,
      )
    expect(render('failed')).toContain('data-testid="steer-retry"')
    const uncertain = render('unknown')
    expect(uncertain).toContain('Delivery unknown')
    expect(uncertain).not.toContain('data-testid="steer-retry"')
    expect(uncertain).toContain('data-testid="steer-dismiss"')
  })

  it('offers only what the agent supports, and only for a message it has not read', () => {
    const render = (item: Partial<LiveSteerItem>, can: { withdraw: boolean; sendNow: boolean }) =>
      renderToStaticMarkup(
        <IntlProvider locale="en">
          <SteerTray
            items={[{ localId: 'local', messageId: 'client', text: 'adjust', status: 'sent', ...item }]}
            canRetry
            canWithdraw={can.withdraw}
            canSendNow={can.sendNow}
            onControl={() => undefined}
            onRetry={() => undefined}
            onDismiss={() => undefined}
          />
        </IntlProvider>,
      )
    const both = render({}, { withdraw: true, sendNow: true })
    expect(both).toContain('data-testid="steer-send-now"')
    expect(both).toContain('data-testid="steer-withdraw"')
    // Codex can interrupt, but has no way to take a message back.
    const codex = render({}, { withdraw: false, sendNow: true })
    expect(codex).toContain('data-testid="steer-send-now"')
    expect(codex).not.toContain('data-testid="steer-withdraw"')
    expect(render({ status: 'sending' }, { withdraw: true, sendNow: true })).not.toContain('steer-withdraw')
    expect(render({ control: 'send-now' }, { withdraw: true, sendNow: true }).match(/disabled=""/g)).toHaveLength(2)
  })
})
