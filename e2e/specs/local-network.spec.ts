import jsQR from 'jsqr'
import { test, expect, fakeOnly } from '../ci-fixtures'
import { settings } from '../helpers'
import type { DirectLinkStatus } from '../../shared/delegations'
import type { RemotePairingQrPayload } from '../../shared/e2ee/protocol'

test('Remote can pair a phone on Wi-Fi without signing in or enabling Tailscale', async ({ page }) => {
  fakeOnly()
  // Keep the CI desktop off the physical LAN. Only the two settings APIs are simulated.
  const lan = { hosts: ['192.168.2.14'], port: 47422, pin: 'c'.repeat(64) }
  const state: DirectLinkStatus = {
    lan: { enabled: false, addresses: [] },
    enabled: false,
    port: 47420,
    tailscale: { state: 'not_found' },
    peers: [],
    phones: { enabled: false, httpsPort: 47421 },
    broker: { enabled: false, signedIn: false },
  }
  const changes: unknown[] = []
  await page.route('**/api/delegations/local/direct*', (route) => {
    if (route.request().method() === 'POST') {
      const input = route.request().postDataJSON() as { lan: boolean }
      changes.push(input)
      state.lan = { enabled: input.lan, addresses: input.lan ? ['192.168.2.14:47422'] : [] }
    }
    return route.fulfill({ json: state })
  })
  const payload: RemotePairingQrPayload = {
    v: 1,
    nodeId: 'e'.repeat(32),
    desktopId: crypto.randomUUID(),
    desktopName: 'Test computer',
    pairingSecret: Buffer.alloc(32, 1).toString('base64'),
    pairingId: crypto.randomUUID(),
    nodeFingerprint: 'f'.repeat(64),
    nodePublicKey: Buffer.alloc(32, 2).toString('base64'),
    expiresAt: Date.now() + 300_000,
    lan,
  }
  await page.route('**/api/e2ee/pair/start', (route) =>
    state.lan?.enabled ? route.fulfill({ json: payload }) : route.fulfill({ status: 409 }),
  )
  await page.route('**/api/e2ee/pair/session/**', (route) => route.fulfill({ json: { status: 'waiting' } }))

  await settings.open(page)
  await settings.openTab(page, 'saas')
  const toggle = page.getByRole('switch', { name: 'Local Network' })
  const tailscale = page.getByRole('switch', { name: 'Direct connections (Tailscale)' })
  await expect(toggle).not.toBeChecked()
  await toggle.click()
  await expect(toggle).toBeChecked()
  await expect(tailscale).not.toBeChecked()
  await expect(page.getByText('192.168.2.14:47422', { exact: true })).toBeVisible()

  await page.getByRole('button', { name: 'Pair device' }).click()
  const image = page.getByRole('img', { name: 'Secure pairing QR code' })
  await expect(image).toBeVisible()
  // Decode the rendered code at its on-screen size with the same reader as the phone.
  const { pixels, size } = await image.evaluate(async (img: HTMLImageElement) => {
    await img.decode()
    const size = img.clientWidth
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = size
    const ctx = canvas.getContext('2d')!
    ctx.imageSmoothingEnabled = false
    ctx.drawImage(img, 0, 0, size, size)
    return { pixels: Array.from(ctx.getImageData(0, 0, size, size).data), size }
  })
  const qr = jsQR(new Uint8ClampedArray(pixels), size, size)
  expect(qr?.data).toBe(JSON.stringify(payload))
  await page.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(image).toBeHidden()
  await toggle.click()
  await expect(toggle).not.toBeChecked()
  await expect(tailscale).not.toBeChecked()
  expect(changes).toEqual([{ lan: true }, { lan: false }])
})

test('Remote belongs to the selected machine and stays usable here while Broker is down', async ({ page }) => {
  fakeOnly()
  // Broker lists this machine as offline once its own connection drops.
  await page.route('**/api/delegations/local/machines', (route) =>
    route.fulfill({
      json: {
        machines: [
          { nodeId: 'a'.repeat(32), label: 'Studio', online: false, current: true },
          { nodeId: 'b'.repeat(32), label: 'Air', online: true, current: false, paired: true },
          { nodeId: 'c'.repeat(32), label: 'Cloud', online: true, current: false, paired: true, device: 'server' },
        ],
      },
    }),
  )
  await settings.open(page)
  await settings.openTab(page, 'saas')
  await page.getByRole('button', { name: 'Show code' }).click({ trial: true })

  await page.getByTestId('machine-target').click()
  await page.getByRole('option', { name: 'Air' }).click()
  await expect(page.getByText('Open Operon on that machine to change these settings.')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Show code' })).toHaveCount(0)

  await page.getByTestId('machine-target').click()
  await page.getByRole('option', { name: 'Cloud' }).click()
  await expect(page.getByText('operon remote', { exact: true })).toBeVisible()
})
