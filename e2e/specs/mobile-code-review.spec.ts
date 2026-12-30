import type { Page } from '@playwright/test'
import type { PullFile, PullList, PullOverview, PullThread } from '../../shared/code-review'
import { test, expect, fakeOnly } from '../ci-fixtures'

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

const api = `http://127.0.0.1:${process.env.PW_CI_SERVER_PORT ?? 4100}/api`
const url = 'https://github.com/acme/operon/pull/412'
const bee = { login: 'bee' }
const now = new Date().toISOString()

const item = (number: number, title: string): PullList['items'][number] => ({
  url: `https://github.com/acme/operon/pull/${number}`,
  repo: 'acme/operon',
  number,
  title,
  state: 'OPEN',
  isDraft: false,
  author: bee,
  updatedAt: now,
  additions: 64,
  deletions: 12,
  reviewDecision: 'REVIEW_REQUIRED',
  checks: 'passed',
})

const pull = (changes: Partial<PullOverview> = {}): PullOverview => ({
  ...item(412, 'Keep the composer above the keyboard when the phone rotates'),
  body:
    'The composer measured the keyboard once.\n\nSee https://github.com/acme/operon/pull/398 for the first try.\n\n' +
    'It now follows every resize. '.repeat(12),
  createdAt: now,
  headRefName: 'fix/composer-rotation',
  baseRefName: 'main',
  headRefOid: 'h1',
  baseRefOid: 'b1',
  changedFiles: 4,
  commentCount: 1,
  mergeable: 'MERGEABLE',
  mergeStateStatus: 'CLEAN',
  autoMerge: false,
  runs: [
    { name: 'Test', workflow: 'CI', state: 'passed' },
    { name: 'Lint', workflow: 'CI', state: 'pending', startedAt: now },
  ],
  reviewers: [{ login: 'wasp' }],
  activity: [
    { kind: 'commit', id: 'c1', author: bee, at: now, sha: 'abcdef1234', message: 'Follow every resize', url },
  ],
  activityTruncated: false,
  viewer: { login: 'me', isAuthor: false, canMerge: true, canRequestReviews: true },
  mergeMethods: ['squash', 'merge'],
  ...changes,
})

const patch = (path: string, long = '') =>
  `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -10,4 +10,5 @@ export function useKeyboard() {\n   const [height, setHeight] = useState(0)\n-  const [open] = useState(false)\n+  const open = height > 0\n+  const label = "${long || 'keyboard'}"\n   useEffect(() => {\n     return observe(setHeight)\n`
const file = (path: string, changes: Partial<PullFile> = {}): PullFile => ({
  path,
  status: 'M',
  additions: 2,
  deletions: 1,
  patch: patch(path),
  sha: 'sha-' + path,
  ...changes,
})
const files = [
  file('src/hooks/use-keyboard.ts', {
    patch: patch(
      'src/hooks/use-keyboard.ts',
      'a line that is much longer than any phone is wide, so it goes on past the edge of the screen and has to be swiped',
    ),
  }),
  file('src/components/mobile/Composer.tsx', { additions: 2400, deletions: 180 }),
  file('assets/keyboard.png', { status: 'A', additions: 0, deletions: 0, patch: '', missing: 'binary' }),
  file('README.md'),
]
const above = Array.from({ length: 9 }, (_, i) => `// line ${i + 1}\n`).join('')
const versions = {
  before: `${above}  const [height, setHeight] = useState(0)\n  const [open] = useState(false)\n  useEffect(() => {\n    return observe(setHeight)\n`,
  after:
    above +
    files[0].patch
      .split('\n')
      .slice(4)
      .filter((line) => /^[ +]/.test(line))
      .map((line) => line.slice(1) + '\n')
      .join(''),
}
const threads: PullThread[] = [
  {
    id: 't1',
    path: 'src/hooks/use-keyboard.ts',
    side: 'RIGHT',
    line: 11,
    startLine: null,
    isResolved: false,
    isOutdated: false,
    canResolve: true,
    canUnresolve: true,
    canReply: true,
    comments: [
      {
        id: 'm1',
        author: bee,
        at: now,
        body: 'Is the height ever negative here? iOS reported one while rotating.',
        url,
      },
    ],
  },
]

test('a pull request is read, reviewed and merged on the phone', async ({ page }) => {
  fakeOnly()
  const { writes } = await mountPhone(page)
  const button = (name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' })

  // Focus says what waits, and does not count it as something holding an agent up.
  await expect(page.getByRole('navigation').getByRole('button', { name: 'Focus' })).toHaveText('Focus')
  await button(/2 pull requests need you/).click()
  await expect(page.getByRole('heading', { name: 'Code Review' })).toBeVisible()
  await expect(page.getByRole('navigation')).toHaveCount(0)
  await button(/Keep the composer/).click()
  await expect(page.getByRole('heading', { name: '#412' })).toBeVisible()
  await expect(page.getByText('fix/composer-rotation')).toBeVisible()

  // One file at a time, with what is said about its lines.
  await button(/^Changes/).click()
  await expect(page.getByText('0/4 viewed')).toBeVisible()
  await button(/use-keyboard\.ts src\/hooks/).click()
  await expect(page.getByRole('heading', { name: 'use-keyboard.ts' })).toBeVisible()
  const comment = page.getByText('Is the height ever negative here?')
  await expect(comment).toBeVisible()
  // The code goes sideways; what is written about it stays between the line numbers and the edge.
  const scroller = page.locator('.pierre-hscroll')
  const card = page.getByPlaceholder('Reply on GitHub')
  const inView = async () => {
    const box = (await card.boundingBox())!
    expect(box.x).toBeGreaterThan(40)
    expect(box.x + box.width).toBeLessThan(390)
  }
  expect(await scroller.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeGreaterThan(100)
  await inView()
  await scroller.evaluate((el) => {
    el.scrollLeft = 300
  })
  await inView()
  await scroller.evaluate((el) => {
    el.scrollLeft = 0
  })
  // The lines between the changes come when they are asked for.
  await page.locator('[data-expand-button]').first().tap()
  await expect(page.getByText('// line 5')).toBeVisible()

  await button('Viewed, next file').click()
  await expect(page.getByRole('heading', { name: 'Composer.tsx' })).toBeVisible()
  await button('Show changes').click()
  await expect(page.getByText('const open = height > 0')).toBeVisible()
  await button('Viewed, next file').click()
  await expect(page.getByText('This file has no text to compare.')).toBeVisible()
  await button('Back').click()
  await expect(page.getByText('2/4 viewed')).toBeVisible()
  await button('Viewed: README.md').click()
  await expect(page.getByText('3/4 viewed')).toBeVisible()
  await button(/keyboard\.png assets/).click()
  await button('Done').click()
  await expect(page.getByText('4/4 viewed')).toBeVisible()

  await button('Submit review').click()
  const sheet = page.getByRole('dialog')
  await sheet.getByRole('textbox').fill('Works on my phone')
  await sheet.getByRole('button', { name: 'Submit review' }).click()
  await expect(sheet).toHaveCount(0)
  expect(writes.at(-1)).toMatchObject({ action: 'review', event: 'APPROVE', body: 'Works on my phone', head: 'h1' })

  // Merging is asked about first.
  await button('Merge').click()
  expect(writes).toHaveLength(1)
  await page.getByRole('dialog').getByRole('button', { name: /merge/i }).last().click()
  await expect.poll(() => writes.at(-1)).toMatchObject({ action: 'merge', method: 'squash', head: 'h1' })
})

test('Back goes to where the pull request was opened from', async ({ page }) => {
  fakeOnly()
  await mountPhone(page)
  const button = (name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' })
  await button('Code Review').click()
  await button(/Keep the composer/).click()
  // A link in one leads to the other, and is one step back.
  await page.getByRole('link', { name: /398/ }).or(button(/398/)).first().click()
  await expect(page.getByRole('heading', { name: '#398' })).toBeVisible()
  await button('Back').click()
  await expect(page.getByRole('heading', { name: '#412' })).toBeVisible()
  await button('Back').click()
  await expect(page.getByRole('heading', { name: 'Code Review' })).toBeVisible()
  await button('Back').click()
  await expect(page.getByRole('navigation').getByRole('button', { name: 'Focus' })).toHaveAttribute(
    'aria-current',
    'page',
  )
})

test('a conversation is where it was after a pull request opened from it', async ({ page }) => {
  fakeOnly()
  const { workspaceId } = await (await page.request.post(`${api}/test/db/reset`)).json()
  const lines = (from: number) => Array.from({ length: 30 }, (_, i) => `Paragraph ${from + i}.`).join('\n\n')
  const created = await page.request.post(`${api}/chat-history`, {
    data: {
      title: 'Rotation fix',
      tp: 'chat',
      workspaceId,
      providerId: 'fake',
      messages: [
        { id: 'asked', role: 'user', parts: [{ type: 'text', text: 'Fix it' }] },
        {
          id: 'answered',
          role: 'assistant',
          parts: [{ type: 'text', text: `${lines(0)}\n\nOpened ${url} for this.\n\n${lines(30)}` }],
        },
      ],
    },
  })
  expect(created.ok()).toBe(true)
  await mountPhone(page)
  const button = (name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' })
  await button('Chats').click()
  await button(/^Rotation fix/).click()
  const scroller = page.locator('[data-conversation-scroller]')
  const link = scroller.getByRole('link', { name: 'PR #412' })
  await link.scrollIntoViewIfNeeded()
  await page.waitForTimeout(500)
  const before = await scroller.evaluate((el) => el.scrollTop)
  expect(before).toBeGreaterThan(300)
  await link.click()
  await expect(page.getByRole('heading', { name: '#412' })).toBeVisible()
  await expect(scroller).toBeHidden()
  await button('Back').click()
  await expect(link).toBeInViewport()
  await page.waitForTimeout(500)
  expect(Math.abs((await scroller.evaluate((el) => el.scrollTop)) - before)).toBeLessThanOrEqual(2)
})

test('a merge that is not allowed says why, and a machine without gh says what to run', async ({ page }) => {
  fakeOnly()
  const { github } = await mountPhone(page, { mergeStateStatus: 'BLOCKED' })
  const button = (name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' })
  await button('Code Review').click()
  await button(/Keep the composer/).click()
  await button('Merge').click({ force: true })
  await expect(page.getByText('A review is required')).toBeVisible()
  await expect(page.getByRole('dialog')).toHaveCount(0)

  github.signedIn = false
  await page.reload()
  await button('Code Review').click()
  await expect(page.getByText('gh auth login')).toBeVisible()
  github.signedIn = true
  await button('Check again').click()
  await expect(button(/Keep the composer/).first()).toBeVisible()
})

async function mountPhone(page: Page, changes?: Partial<PullOverview>) {
  // The build is still the desktop one: mount the phone shell in it, and tell the shared pages they are on a phone.
  const js = (body: string) => ({ contentType: 'application/javascript', body })
  await page.route('**/src/Root.tsx*', (route) =>
    route.fulfill(js('export { MobileApp as default } from "/src/components/mobile/MobileApp.tsx"')),
  )
  await page.route('**/src/hooks/useIsMobile.ts*', (route) =>
    route.fulfill(js('export const useIsMobile = () => true; export const useIsMobileShell = () => true')),
  )
  // GitHub, as the server reads it through `gh`.
  const github = { signedIn: true }
  const writes: Record<string, unknown>[] = []
  await page.route('**/api/code-review/**', async (route) => {
    const { pathname, searchParams } = new URL(route.request().url())
    const list: PullList = { items: [item(412, pull().title), item(398, 'Measure the keyboard')], total: 2 }
    switch (pathname.split('/code-review/')[1]) {
      case 'status':
        return route.fulfill({ json: { isInstalled: true, isAuthenticated: github.signedIn } })
      case 'pulls':
        return route.fulfill({ json: searchParams.get('group') === 'review' ? list : { items: [], total: 0 } })
      case 'pull':
        return route.fulfill({
          json:
            searchParams.get('url') === url
              ? pull(changes)
              : { ...pull(), ...item(398, 'Measure the keyboard'), body: '' },
        })
      case 'files':
        return route.fulfill({ json: { head: 'h1', base: 'b1', files, truncated: false } })
      case 'file':
        return route.fulfill({ json: versions })
      case 'threads':
        return route.fulfill({ json: { threads } })
      case 'report':
        return route.fulfill({ json: { report: null } })
      case 'write':
        writes.push(route.request().postDataJSON() as Record<string, unknown>)
        return route.fulfill({ json: { success: true } })
      default:
        return route.fallback()
    }
  })
  await page.reload()
  return { writes, github }
}
