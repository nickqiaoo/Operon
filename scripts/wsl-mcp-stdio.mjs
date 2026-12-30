// Invoked by WSL through Windows interop using Operon's existing Electron
// binary in Node mode. No listener, extra install, or long-lived service.
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'

const endpoint = JSON.parse(process.env.OPERON_MCP_ENDPOINT || '{}')
delete process.env.OPERON_MCP_ENDPOINT
const url = new URL(endpoint.url)
if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.pathname.startsWith('/api/')) {
  throw Error('Expected an Operon loopback endpoint')
}
const http = new StreamableHTTPClientTransport(url, {
  requestInit: { headers: endpoint.headers, redirect: 'error' },
})
const stdio = new StdioServerTransport()

function stop() {
  void http.close()
  void stdio.close()
}
process.stdin.once('end', stop)
process.stdin.once('error', stop)
http.onmessage = (message) => {
  void stdio.send(message).catch(stop)
}
stdio.onmessage = (message) => {
  void http.send(message).catch(() => {
    if ('method' in message && 'id' in message) {
      void stdio
        .send({
          jsonrpc: '2.0',
          id: message.id,
          error: { code: -32000, message: 'Operon could not reach the local MCP endpoint.' },
        })
        .catch(stop)
    }
  })
}
await http.start()
await stdio.start()
