import { test, expect } from './fixtures'

test.describe('Bot worker models', () => {
  test('selects and clears independent defaults without creating a bot', async ({ appPage: page }) => {
    await page
      .getByRole('region', { name: 'Bots' })
      .getByRole('button', { name: /^(New bot|新建 Bot)$/i })
      .click()
    const dialog = page.getByRole('dialog')
    try {
      await expect(dialog).toBeVisible()
      if (await dialog.getByRole('heading', { name: /Choose machine|Select machine|选择机器/i }).isVisible()) {
        await dialog.getByRole('button', { disabled: false }).first().click()
      }
      await dialog.getByRole('combobox').first().click()
      await page.getByRole('option', { name: 'Codex', exact: true }).click()
      const worker = dialog.getByRole('combobox', { name: /Worker model|Worker 模型/i })
      const background = dialog.getByRole('combobox', { name: /Background model|后台模型/i })
      await expect(worker).toHaveValue('')
      await expect(background).toHaveValue('')
      const models = await worker
        .locator('option')
        .evaluateAll((options) => options.slice(1).map((o) => (o as HTMLOptionElement).value))
      expect(models.length).toBeGreaterThan(1)
      await worker.selectOption(models[0])
      await expect(background).toHaveValue('')
      await background.selectOption(models[1])
      await expect(worker).toHaveValue(models[0])
      await expect(background).toHaveValue(models[1])
      await worker.selectOption('')
      await expect(background).toHaveValue(models[1])
      await background.selectOption('')
      await expect(worker).toHaveValue('')
      await expect(background).toHaveValue('')
    } finally {
      await page.keyboard.press('Escape')
      await expect(dialog).toBeHidden()
    }
  })
})
