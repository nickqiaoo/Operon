// Only loaded by the chat's preview worker. The host can still read the tail if a tool hangs or exits.
import { appendFileSync, constants, renameSync, statSync } from 'node:fs'
import { formatWithOptions } from 'node:util'

const file = new URL('./server.jsonl', import.meta.url)
const previous = new URL('./server.previous.jsonl', import.meta.url)
const flag = constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW
let status = 'running'

function record(level, text) {
  try {
    const message = text
      ?.trim()
      .replace(/(bearer\s+)[^\s,;]+/gi, '$1[redacted]')
      .replace(
        /((?:api[_-]?key|password|secret|token|authorization|cookie)["']?\s*[:=]\s*["']?)[^"'\s,;]+/gi,
        '$1[redacted]',
      )
      .slice(0, 1000)
    const row = JSON.stringify({ time: new Date().toISOString(), status, level, message })
    if (statSync(file, { throwIfNoEntry: false })?.size > 256 * 1024) renameSync(file, previous)
    appendFileSync(file, row + '\n', { flag, mode: 0o600 })
  } catch {
    // A closed preview or a failed diagnostic write must not break a tool call.
  }
}

for (const method of ['log', 'info', 'debug', 'warn', 'error']) {
  console[method] = (...args) => {
    const message = formatWithOptions({ depth: 3, maxArrayLength: 20, maxStringLength: 1000 }, ...args)
    record(method === 'log' ? 'info' : method, message)
  }
}
// Keep raw stderr in the preview too, without echoing unredacted output into desktop logs.
process.stderr.write = (chunk, encoding, callback) => {
  record('error', String(chunk))
  const done = typeof encoding === 'function' ? encoding : callback
  if (typeof done === 'function') process.nextTick(done)
  return true
}

export function failure(tool, error, duringImport) {
  if (duringImport) status = 'error'
  record('error', tool + ' — ' + String(error?.stack ?? error))
}

process.on('uncaughtExceptionMonitor', (error) => failure('Uncaught exception', error, true))
process.on('exit', (code) => {
  if (status === 'error') return
  status = code ? 'error' : 'idle'
  if (code) record('error', 'Backend exited with code ' + code)
  else record()
})
record()
