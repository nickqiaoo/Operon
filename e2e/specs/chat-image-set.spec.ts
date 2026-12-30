import { mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Project, Workspace } from '../../src/stores/project-store'
import { test, expect, fakeOnly, resetServerState } from '../ci-fixtures'

const apiUrl = `http://127.0.0.1:${process.env.PW_CI_SERVER_PORT ?? 4100}/api`
const PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

test.beforeEach(async () => {
  fakeOnly()
  await resetServerState()
})

test('the viewer steps through every image of the conversation, whatever row they are on', async ({
  page,
}, testInfo) => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'operon-image-set-'))
  const [first, second] = [join(root, 'first.png'), join(root, 'second.png')]
  for (const file of [first, second]) writeFileSync(file, Buffer.from(PNG_BASE64, 'base64'))
  const gone = join(root, 'gone.png')
  const read = (toolCallId: string, path: string) => ({
    type: 'dynamic-tool',
    toolName: 'Read',
    toolCallId,
    state: 'output-available',
    input: { file_path: path },
    output: '[image]',
  })

  const { project } = (await (
    await page.request.post(`${apiUrl}/projects`, { data: { name: 'Image Repo', rootPath: root } })
  ).json()) as { project: Project }
  const { workspace } = (await (
    await page.request.post(`${apiUrl}/projects/${project.id}/workspaces`, {
      data: { name: 'repo-main', branchName: 'main', worktreePath: root },
    })
  ).json()) as { workspace: Workspace }
  await page.request.post(`${apiUrl}/chat-history`, {
    data: {
      providerId: 'fake',
      model: 'fake-1',
      workspaceId: workspace.id,
      tp: 'chat',
      title: 'Image set',
      messages: [
        {
          id: 'user-1',
          role: 'user',
          parts: [
            { type: 'file', mediaType: 'image/png', filename: 'mine.png', url: `data:image/png;base64,${PNG_BASE64}` },
            { type: 'text', text: 'Compare them' },
          ],
        },
        {
          id: 'assistant-1',
          role: 'assistant',
          parts: [
            read('r1', first),
            { type: 'text', text: 'The first one is fine.' },
            read('r2', gone),
            { type: 'text', text: 'Now the next.' },
            read('r3', second),
            { type: 'text', text: 'All done.' },
          ],
        },
      ],
    },
  })
  await page.reload()
  const workspaceRow = page.getByText('repo-main').first()
  if (!(await workspaceRow.isVisible())) await page.getByText('Image Repo').first().click()
  await workspaceRow.click()
  await page.getByRole('button', { name: 'Chat history' }).click()
  await page.getByText('Image set').first().click()

  const trigger = page.getByTestId('reply-image-gallery').getByRole('button', { name: 'Preview second.png' })
  await trigger.click()
  const dialog = page.getByRole('dialog')
  const previous = dialog.getByRole('button', { name: 'Previous image' })
  const next = dialog.getByRole('button', { name: 'Next image' })
  const shows = async (name: string, position: string) => {
    await expect(dialog.getByRole('img', { name })).toBeVisible()
    await expect(dialog.getByText(position)).toBeVisible()
  }

  // The deleted file is not a stop.
  await shows('second.png', '3 of 3')
  await expect(next).toBeDisabled()
  await previous.click()
  await shows('first.png', '2 of 3')
  await page.screenshot({ path: testInfo.outputPath('viewer.png') })
  await page.keyboard.press('ArrowLeft')
  await shows('mine.png', '1 of 3')
  await expect(previous).toBeDisabled()
  await next.click()
  await shows('first.png', '2 of 3')

  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(trigger).toBeFocused()

  await page.getByRole('button', { name: 'Preview mine.png' }).click()
  await shows('mine.png', '1 of 3')
})
