import { strict as assert } from 'node:assert'
import { hash, randomBytes } from 'node:crypto'
import { test } from 'node:test'
import worker from './worker.mjs'

test('only authenticated downloads of versioned macOS archives reach R2', async () => {
  const token = randomBytes(32).toString('hex')
  const keys = []
  const env = {
    TOKEN_SHA256: hash('sha256', token),
    BUCKET: {
      get(key) {
        keys.push(key)
        return { body: 'zip' }
      },
    },
  }
  const get = (file, auth = token, method = 'GET') =>
    worker.fetch(
      new Request('https://example.test/electron/45.6.1-operon.1/' + file, {
        method,
        headers: { Authorization: 'Bearer ' + auth },
      }),
      env,
    )
  const arm = 'electron-darwin-arm64.zip'
  assert.equal((await get(arm, '')).status, 401)
  assert.equal((await get(arm, '0'.repeat(64))).status, 401)
  assert.equal((await get(arm, token, 'PUT')).status, 404)
  assert.equal((await get('manifest.json')).status, 404)
  assert.equal((await get('../' + arm)).status, 404)
  assert.deepEqual(keys, [])
  for (const file of [arm, 'electron-darwin-x64.zip']) {
    const response = await get(file)
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('cache-control'), 'private, no-store')
    assert.equal(await response.text(), 'zip')
    assert.equal(keys.at(-1), 'electron/45.6.1-operon.1/' + file)
  }
})
