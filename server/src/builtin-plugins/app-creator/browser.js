// The page builder supplies App and source. All author code runs inside the sandbox.
const app = new App({ name: document.title, version: '1.0.0' }, { tools: {} }, { autoResize: false })
const logs = []
let status = 'starting'
function log(level, message) {
  logs.push({ level, message: String(message).slice(0, 600) })
  if (logs.length > 12) logs.shift()
}
for (const level of ['error', 'warn', 'log']) {
  const output = console[level].bind(console)
  console[level] = (...args) => {
    log(level, args.join(' '))
    output(...args)
  }
}
window.addEventListener('error', (event) => log('error', event.message))
window.addEventListener('unhandledrejection', (event) => log('error', event.reason))
app.oncalltool = async ({ name }) => {
  if (name !== 'app_status') throw Error('Unknown app request')
  return { content: [], structuredContent: { status, logs, text: document.body.innerText.slice(0, 1800) } }
}
window.operon = {
  app,
  load(fallback) {
    const value = localStorage.getItem('state')
    return value == null ? fallback : JSON.parse(value)
  },
  save(value) {
    localStorage.setItem('state', JSON.stringify(value))
  },
  async call(name, args = {}) {
    const result = await app.callServerTool({ name, arguments: args })
    if (result.isError) throw Error(result.content.find((item) => item.type === 'text')?.text || 'Tool failed')
    return result.structuredContent
  },
  context(data) {
    return app.updateModelContext(data == null ? { content: [] } : { structuredContent: data })
  },
  async message(text, target = 'active') {
    const result = await app.sendMessage({
      role: 'user',
      content: [{ type: 'text', text }],
      _meta: { 'openai/message': { target, send: false } },
    })
    if (result.isError) throw Error('Open a local project workspace first.')
  },
}
await app.connect()
const script = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }))
try {
  await import(script)
  status = 'ready'
} catch (error) {
  status = 'error'
  log('error', error)
  const output = document.createElement('pre')
  output.role = 'alert'
  output.style.cssText = 'white-space:pre-wrap;color:var(--danger);margin:1rem'
  output.textContent = String(error)
  document.body.prepend(output)
} finally {
  URL.revokeObjectURL(script)
}
