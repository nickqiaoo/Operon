// Run with Node >=24 from the worktree root.
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { chromium, _electron } from 'playwright'
import { buildHtmlRenderDocument, HTML_RENDER_DEFAULT_THEMES } from '../../shared/html-render.ts'
const dir = new URL('./', import.meta.url)
const policy = "frame-src 'none'"
const content = buildHtmlRenderDocument(
  readFileSync(new URL('frame.html', dir), 'utf8'),
  HTML_RENDER_DEFAULT_THEMES.light,
)
if (!content.includes(policy)) throw Error('Base frame policy changed')
const srcdoc = content.replace(policy, 'frame-src https://embed.diagrams.net')
const html = `<!doctype html><pre></pre><iframe sandbox="allow-scripts" style="width:96vw;height:80vh"></iframe><script>
const f=document.querySelector('iframe')
onmessage=e=>{if(e.source===f.contentWindow && e.data?.stage) document.querySelector('pre').textContent+=JSON.stringify(e.data)+'\\n'}
f.srcdoc=${JSON.stringify(srcdoc).replaceAll('<', '\\u003c')}
</script>`
const server = createServer((req, res) => res.writeHead(200, { 'content-type': 'text/html' }).end(html))
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const url = 'http://127.0.0.1:' + server.address().port
async function check(kind) {
  const browser =
    kind === 'electron'
      ? await _electron.launch({ args: [new URL('electron.cjs', dir).pathname, url] })
      : await chromium.launch({ channel: 'chrome', headless: false })
  try {
    const page = kind === 'electron' ? await browser.firstWindow() : await browser.newPage()
    page.on('console', (m) => {
      if (m.type() === 'error') console.log(kind, m.text().slice(0, 600))
    })
    page.on('response', (r) => {
      if (r.status() >= 400) console.log(kind, r.status(), r.url())
    })
    page.on('pageerror', (e) => console.log(kind, e.message))
    page.on('requestfailed', (r) => console.log(kind, r.url(), r.failure()))
    await page.goto(url, { waitUntil: 'domcontentloaded' })
    try {
      await page.waitForFunction(() => document.querySelector('pre').textContent.includes('"roundtrip"'), null, {
        timeout: 45000,
      })
    } catch {}
    console.log(kind, await page.evaluate(() => navigator.userAgent), await page.locator('pre').innerText())
    for (const frame of page.frames())
      console.log(kind, frame.url(), await frame.evaluate(() => document.body?.innerText?.slice(0, 400)).catch(String))
    await page.screenshot({ path: new URL(kind + '.png', dir).pathname })
    if (!(await page.locator('pre').innerText()).includes('"stage":"roundtrip","detail":true'))
      throw Error(kind + ' XML check failed')
  } finally {
    await browser.close()
  }
}
try {
  await Promise.all((process.argv.length > 2 ? process.argv.slice(2) : ['web', 'electron']).map(check))
} finally {
  server.close()
}
