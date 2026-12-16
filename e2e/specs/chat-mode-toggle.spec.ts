import { test, expect, setFakeScript, resetServerState } from '../ci-fixtures'
import { chat } from '../helpers'

test.beforeEach(async () => {
  await resetServerState()
})

test('mode picker and fast toggle are reachable when present', async ({ page }) => {
  await setFakeScript('verbatim-echo')
  await chat.openNewChat(page)

  const modeBtn = page.getByTestId('chat-mode-toggle')
  if ((await modeBtn.count()) > 0) {
    await modeBtn.first().click()
    // The picker opens a menu of modes; choosing one closes it.
    const option = page.getByRole('menuitemradio', { checked: false }).first()
    if ((await option.count()) > 0) await option.click()
    else await page.keyboard.press('Escape')
    await expect(page.getByRole('menu')).toBeHidden()
  }

  const thinking = page.getByTestId('chat-thinking-toggle').first()
  const fastBtn = page.getByTestId('chat-fast-toggle')
  await expect(fastBtn).toBeHidden()
  if (await thinking.isVisible()) {
    await thinking.click()
    if (await fastBtn.isVisible()) {
      const enabled = await fastBtn.getAttribute('aria-pressed')
      await fastBtn.click()
      await expect(fastBtn).toHaveAttribute('aria-pressed', enabled === 'true' ? 'false' : 'true')
    }
    await page.keyboard.press('Escape')
  }

  // Sanity: input still focused and accepts text after toggling.
  const input = page.getByPlaceholder('Ask anything, @ to mention files, / to use commands...')
  await input.fill('still works')
  await expect(input).toHaveValue('still works')
})
