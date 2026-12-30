import type { Page } from '@playwright/test'
import { test, expect, fakeOnly, resetServerState } from '../ci-fixtures'

test.beforeEach(async () => {
  fakeOnly()
  await resetServerState()
})

async function remoteFocus(page: Page, request: object = { toolName: 'Read', inputPreview: 'README.md' }) {
  const nodeId = 'b'.repeat(32)
  const now = Date.now()
  const writes: { path: string; data: unknown }[] = []
  const state = { online: true, paired: true }
  let answered = false
  await page.route('**/api/delegations/local/machines', (route) =>
    route.fulfill({
      json: {
        machines: [
          { nodeId: 'home', label: 'Home', online: true, current: true },
          { nodeId, label: 'Studio', ...state, current: false },
        ],
      },
    }),
  )
  await page.route('**/api/remote/' + nodeId + '/**', (route) => {
    const req = route.request()
    const path = new URL(req.url()).pathname.split(nodeId)[1]
    if (req.method() === 'POST') writes.push({ path, data: req.postDataJSON() })
    if (path === '/inbox')
      return route.fulfill({
        json: {
          notifications: [
            {
              id: 9,
              chatId: 7,
              title: 'Remote request',
              severity: 'action',
              kind: 'chat_needs_input',
              createdAt: now,
              updatedAt: now,
            },
          ],
        },
      })
    if (path === '/chat-history') return route.fulfill({ json: [{ id: 7, title: 'Remote release', updatedAt: now }] })
    if (path === '/ai/pending-approvals/7')
      return route.fulfill({
        json: { approvals: answered ? [] : [{ approvalId: 'office-7', requestedAt: now, ...request }] },
      })
    if (path === '/ai/permission-response') {
      answered = true
      return route.fulfill({ json: { success: true } })
    }
    if (path === '/inbox/read') return route.fulfill({ json: { ids: [9] } })
    if (path === '/projects') return route.fulfill({ json: { projects: [] } })
    return route.fulfill({ status: 404, json: { error: 'unsupported' } })
  })
  await page.reload()
  await page.getByTestId('sidebar-focus-button').click()
  const focus = page.getByTestId('sidebar-focus')
  const review = focus.getByRole('button', { name: 'Review requests for Remote release' })
  await expect(review).toBeVisible()
  return { focus, review, writes, state }
}

test('Focus sends the approval and read receipt to the owning machine', async ({ page }) => {
  const { review, writes } = await remoteFocus(page)
  await review.click()
  const dialog = page.getByRole('dialog', { name: 'Remote release' })
  await expect(dialog).toContainText('Studio')
  await dialog.getByRole('button', { name: 'Allow', exact: true }).click()
  await expect(dialog).toContainText('No requests are pending.')
  await page.keyboard.press('Escape')
  await page.getByTestId('focus-mark-all-read').click()
  await expect
    .poll(() => writes)
    .toEqual([
      { path: '/ai/permission-response', data: { id: 'office-7', chatId: 7, outcome: 'allow' } },
      { path: '/inbox/read', data: { ids: [9] } },
    ])
})

test('a remote dispatch needs a structured executor choice, never generic Allow', async ({ page }) => {
  const { review, writes } = await remoteFocus(page, {
    toolName: 'dispatch_confirm',
    toolInput: {
      runs: [
        {
          operationId: 'op-7',
          description: 'Review the release',
          prompt: 'Review the checklist',
          workspace: 'Studio / main',
          locked: {},
          suggested: { botId: 4 },
        },
      ],
      providers: [{ providerId: 'fake', name: 'Fake', models: [{ id: 'fake-1' }] }],
      bots: [{ botId: 4, name: 'Alex', providerId: 'fake', model: 'fake-1' }],
    },
  })
  await review.click()
  const dialog = page.getByRole('dialog', { name: 'Remote release' })
  await expect(dialog.getByTestId('dispatch-confirm-form')).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Allow', exact: true })).toHaveCount(0)
  expect(writes).toEqual([])
  await dialog.getByTestId('dispatch-confirm-submit').click()
  await expect(dialog).toContainText('No requests are pending.')
  expect(writes).toEqual([
    {
      path: '/ai/permission-response',
      data: {
        id: 'office-7',
        chatId: 7,
        outcome: {
          outcome: 'allow',
          updatedInput: {
            answers: { runs: [{ operationId: 'op-7', selected: true, botId: 4 }] },
          },
        },
      },
    },
  ])
})

test('a dispatch row offers the permission mode, starting on the automatic one', async ({ page }, testInfo) => {
  const { review, writes } = await remoteFocus(page, {
    toolName: 'dispatch_confirm',
    toolInput: {
      runs: [
        {
          operationId: 'op-7',
          description: 'Review the release',
          prompt: 'Review the checklist',
          workspace: 'Studio / main',
          locked: {},
          suggested: { providerId: 'claude-code', model: 'opus' },
        },
      ],
      providers: [
        {
          providerId: 'claude-code',
          name: 'Claude Code',
          models: [{ id: 'opus', name: 'Opus' }],
          efforts: ['low', 'high'],
          modes: [
            { id: 'default', name: 'Default' },
            { id: 'auto', name: 'Auto' },
            { id: 'plan', name: 'Plan' },
          ],
        },
      ],
      bots: [],
    },
  })
  await review.click()
  const dialog = page.getByRole('dialog', { name: 'Remote release' })
  const mode = dialog.getByRole('combobox', { name: 'Permission mode' })
  await expect(mode).toHaveText('Auto')
  await page.screenshot({ path: testInfo.outputPath('row.png'), animations: 'disabled' })
  await mode.click()
  await page.getByRole('option', { name: 'Plan' }).click()
  await dialog.getByTestId('dispatch-confirm-submit').click()
  await expect
    .poll(() => writes)
    .toMatchObject([
      {
        data: {
          outcome: {
            updatedInput: {
              answers: { runs: [{ operationId: 'op-7', providerId: 'claude-code', model: 'opus', modeId: 'plan' }] },
            },
          },
        },
      },
    ])
})

test('Focus keeps disconnected rows read-only and drops unpaired machines', async ({ page }) => {
  await page.clock.install()
  const { focus, review, writes, state } = await remoteFocus(page)
  const row = focus.getByRole('button', { name: 'Remote release Studio' })
  await expect(row).toBeEnabled()
  state.online = false
  await page.clock.fastForward(31000)
  await expect(row).toBeDisabled()
  await expect(focus).not.toContainText('Studio is offline')
  await expect(row).toHaveAttribute('title', /Studio is offline/)
  await expect(review).toHaveCount(0)
  state.online = true
  await page.clock.fastForward(31000)
  await expect(review).toBeVisible()
  state.paired = false
  await page.clock.fastForward(31000)
  await expect(focus.getByText('Remote release')).toHaveCount(0)
  expect(writes).toEqual([])
})
