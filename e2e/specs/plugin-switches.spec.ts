import type { Page } from '@playwright/test'
import type { OperonPluginDTO, OperonPluginInfoDTO, OperonPluginMcpServerDTO } from '../../src/types/plugin'
import { test, expect } from '../ci-fixtures'

const server = (name: string, state: Partial<OperonPluginMcpServerDTO> = {}): OperonPluginMcpServerDTO => ({
  name,
  enabled: true,
  transport: 'http',
  requiresAuth: true,
  authenticated: false,
  pending: false,
  ...state,
})

/** Open the page of one installed plugin, served from memory: no store, no real sign-in. */
async function openPlugin(page: Page, id: string, mcpServers: OperonPluginMcpServerDTO[]) {
  const plugin: OperonPluginDTO = {
    id,
    displayName: id,
    enabled: true,
    state: 'ok',
    skillCount: 0,
    mcpServerCount: mcpServers.length,
    enabledMcpServerCount: mcpServers.length,
    hasErrors: false,
    source: 'local-path',
  }
  const info = (): OperonPluginInfoDTO => ({ ...plugin, mcpServers, apps: [], skills: [] })
  await page.route('**/api/plugins/marketplace', (route) =>
    route.fulfill({ json: { sources: [], entries: [], errors: [] } }),
  )
  await page.route('**/api/plugins/list', (route) => route.fulfill({ json: { plugins: [plugin] } }))
  await page.route('**/api/plugins/info?*', (route) => route.fulfill({ json: { info: info() } }))
  await page.route('**/api/plugins/set-enabled', (route) => {
    plugin.enabled = (route.request().postDataJSON() as { enabled: boolean }).enabled
    return route.fulfill({ json: { ok: true } })
  })
  await page.route('**/api/plugins/mcp-auth/begin', (route) => {
    const target = mcpServers.find((s) => s.name === (route.request().postDataJSON() as { server: string }).server)
    if (target) target.authenticated = true
    return route.fulfill({ json: { alreadyAuthorized: true } })
  })
  await page.getByTestId('sidebar').getByRole('button', { name: 'Plugins', exact: true }).click()
  await page.getByTestId('plugins-tab-installed').click()
  await page.getByTestId(`installed-plugin-${id}`).click()
  await expect(page.getByRole('heading', { name: id, exact: true })).toBeVisible()
}

test('a plugin with one MCP server has one switch and one Connect', async ({ page }, testInfo) => {
  // Listing the apps can take many seconds. The page's own buttons must not wait for it.
  await page.route('**/api/mcp-apps', () => {})
  await openPlugin(page, 'solo', [server('solo-server')])
  const connect = page.getByRole('button', { name: 'Connect', exact: true })

  await expect(page.getByText('Not connected', { exact: true })).toBeVisible()
  await expect(connect).toHaveCount(1)
  await expect(page.getByRole('switch')).toHaveCount(1)
  await page.screenshot({ path: testInfo.outputPath('solo-signed-out.png') })

  // Signing in needs the plugin to be on, so the offer goes away with it.
  await page.getByRole('switch').click()
  await expect(connect).toHaveCount(0)
  await page.getByRole('switch').click()

  await connect.click()
  await expect(page.getByText('Connected', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Disconnect', exact: true })).toBeEnabled()
  await expect(page.getByRole('switch')).toBeEnabled()
  await expect(connect).toHaveCount(0)
  await expect(page.getByRole('switch')).toHaveCount(1)
  await page.screenshot({ path: testInfo.outputPath('solo-connected.png') })
})

test('a plugin with several MCP servers keeps a switch and Connect for each', async ({ page }, testInfo) => {
  await openPlugin(page, 'suite', [
    server('mail', { authenticated: true }),
    server('calendar'),
    server('chat', { enabled: false }),
  ])
  // The plugin's own, plus one per server.
  await expect(page.getByRole('switch')).toHaveCount(4)
  await expect(page.getByRole('switch', { name: 'chat', exact: true })).not.toBeChecked()
  const connect = page.getByRole('button', { name: 'Connect', exact: true })
  await expect(connect).toHaveCount(2)
  await expect(connect.nth(0)).toBeEnabled()
  await expect(connect.nth(1)).toBeDisabled()
  await page.screenshot({ path: testInfo.outputPath('suite.png') })
})
