import { expect, fakeOnly, test, waitForStreamIdle } from '../ci-fixtures'
import { chat } from '../helpers'

test.describe('Desktop message actions', () => {
  test('keeps Send to Tab and Copy without a share button', async ({ page }) => {
    fakeOnly()
    await chat.openNewChat(page, 'verbatim-echo')
    await chat.sendMessage(page, 'First tab')
    await waitForStreamIdle(page)
    await chat.openNewChat(page)
    await page.getByRole('textbox', { name: /Ask anything/ }).fill('Check the second tab')
    await page.getByRole('button', { name: 'Submit', exact: true }).click()
    await waitForStreamIdle(page)

    const reply = page
      .locator('[data-message-item-role="assistant"]')
      .filter({ hasText: 'received: Check the second tab' })
    await expect(reply.getByRole('button', { name: 'Send to tab', exact: true })).toBeVisible()
    await expect(reply.getByRole('button', { name: 'Copy', exact: true })).toBeVisible()
    await page.waitForTimeout(5_000)
    await expect(reply.getByRole('button', { name: /share/i })).toHaveCount(0)
  })
})
