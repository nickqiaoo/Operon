import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { LogicalProject } from '../../shared/coordinators'
import type { Project } from '../../src/stores/project-store'
import type { TaskDetail } from '../../src/types/task'
import { test, expect, fakeOnly, setFakeScript } from '../ci-fixtures'

const apiUrl = `http://127.0.0.1:${process.env.PW_CI_SERVER_PORT ?? 4100}/api`
const RULE = '## Billing\n\nNever touch the billing tables.'
const INSTRUCTIONS = 'Report to me every Friday.'

test.describe('Project rules', () => {
  test.beforeEach(() => fakeOnly())

  test('are written on the Context page; a dispatched sub-task gets its parent task, not the instructions', async ({
    page,
  }) => {
    const root = mkdtempSync(join(realpathSync(tmpdir()), 'operon-rules-'))
    writeFileSync(join(root, 'README.md'), '# Shop\n')
    const git = (...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=e2e', '-c', 'user.email=e2e@example.com', ...args], { cwd: root })
    git('init', '-b', 'main')
    git('add', '.')
    git('commit', '-m', 'init')

    await page.evaluate(() => localStorage.setItem('operon.chat.last-provider:v1', 'fake'))
    await page.getByTestId('sidebar-group-projects-add').click()
    await page.getByTestId('new-project-dialog').locator('#new-project-name').fill('Shop')
    await page.getByTestId('new-project-submit').click()
    await expect(page.getByTestId('project-title')).toHaveText('Shop')
    await page.getByRole('button', { name: 'Context', exact: true }).click()

    await page.getByRole('button', { name: 'Add instructions' }).click()
    await page.getByRole('textbox', { name: 'Instructions' }).fill(INSTRUCTIONS)
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await page.getByTestId('project-rules').click()
    const rules = page.getByRole('dialog', { name: 'Rules' })
    await expect(rules).toContainText('rules.md')
    await rules.getByRole('textbox', { name: 'Rules' }).fill(RULE)
    await rules.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(rules).toHaveCount(0)
    await page.getByTestId('project-rules').click()
    await expect(rules.getByRole('textbox', { name: 'Rules' })).toHaveValue(RULE)
    await rules.getByRole('button', { name: 'Close' }).click()
    await expect(rules).toHaveCount(0)

    const json = async <T>(response: Promise<import('@playwright/test').APIResponse>) => {
      const result = await response
      expect(result.ok(), await result.text()).toBe(true)
      return (await result.json()) as T
    }
    const { project } = await json<{ project: Project }>(
      page.request.post(`${apiUrl}/projects`, { data: { name: 'shop', rootPath: root } }),
    )
    await json(
      page.request.post(`${apiUrl}/projects/${project.id}/workspaces`, {
        data: { name: 'shop-main', branchName: 'main', worktreePath: root },
      }),
    )
    const {
      items: [shop],
    } = await json<{ items: LogicalProject[] }>(page.request.get(`${apiUrl}/logical-projects`))
    const { task: parent } = await json<{ task: TaskDetail }>(
      page.request.post(`${apiUrl}/tasks`, {
        data: { projectId: project.id, title: 'Checkout', description: 'Prices are in cents.' },
      }),
    )
    const { task: child } = await json<{ task: TaskDetail }>(
      page.request.post(`${apiUrl}/tasks`, {
        data: { projectId: project.id, title: 'Checkout API', parentTaskId: parent.id },
      }),
    )
    await json(
      page.request.post(`${apiUrl}/logical-projects/${shop.logicalProjectId}/links`, {
        data: {
          linkId: crypto.randomUUID(),
          target: { nodeId: shop.coordinatorRef.nodeId, kind: 'task', id: parent.id },
        },
      }),
    )
    await setFakeScript('echo')
    // That the thread is given the rules is covered by server/src/services/task-conversation.test.ts.
    await json(
      page.request.post(`${apiUrl}/tasks/${child.id}/dispatch`, { data: { providerId: 'fake', model: 'fake-1' } }),
    )

    const { task: started } = await json<{ task: TaskDetail }>(page.request.get(`${apiUrl}/tasks/${child.id}`))
    expect(started.conversation?.logicalProjectId).toBe(shop.logicalProjectId)
    const prompt = async () => (await page.request.get(`${apiUrl}/chat-history/${started.executionChatId}`)).text()
    await expect.poll(prompt).toContain('Prices are in cents.')
    expect(await prompt()).toContain(`Parent task #${parent.number}: Checkout`)
    expect(await prompt()).not.toContain(INSTRUCTIONS)
  })
})
