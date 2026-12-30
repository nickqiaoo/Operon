// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, expect, it, vi } from 'vitest'
import type { McpAppInfo } from '@shared/mcp-apps'
import { ChatApiProvider } from '@/lib/chat-api-context'
import { fileAppFor } from '@/lib/file-app'
import { appCatalog } from '@/lib/mcp-app-queries'
import { FileAppIcon } from './FileAppIcon'

const shell = vi.hoisted(() => ({ value: 'desktop' }))
vi.mock('@/lib/app-platform', async (original) => ({
  ...(await original<typeof import('@/lib/app-platform')>()),
  appShell: () => shell.value,
}))

const app: McpAppInfo = {
  id: 'drawio',
  title: 'draw.io',
  icon: 'data:image/png;base64,AA==',
  mount: 'plugin_drawio',
  tools: [],
  resources: [],
  entrypoints: [
    { type: 'file', extensions: ['.drawio', '.drawio.svg'], tool: 'diagram_file', uri: 'ui://drawio/library' },
  ],
  displayModes: {},
  declaresApp: true,
  hasSettings: false,
  hasMentions: false,
  capabilities: {},
}

function render(name: string, nodeId?: string) {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } })
  client.setQueryData(appCatalog().queryKey, [app])
  const box = document.createElement('div')
  act(() =>
    createRoot(box).render(
      <QueryClientProvider client={client}>
        <ChatApiProvider nodeId={nodeId}>
          <FileAppIcon name={name} />
        </ChatApiProvider>
      </QueryClientProvider>,
    ),
  )
  return box.querySelector('img')?.getAttribute('src')
}

afterEach(() => vi.unstubAllGlobals())

it('matches a file to the app that opens it, whatever the case', () => {
  expect(fileAppFor([app], '/tmp/Flow.DRAWIO')).toMatchObject({ id: 'drawio', tool: 'diagram_file' })
  expect(fileAppFor([app], '/tmp/flow.svg')).toBeUndefined()
})

it("shows the app's logo only where the file opens in the app", () => {
  expect(render('flow.drawio')).toBe(app.icon)
  expect(render('flow.ts')).not.toBe(app.icon)
  expect(render('flow.drawio', 'other-mac')).not.toBe(app.icon)
  // The phone layout has no room for an app yet.
  shell.value = 'mobile'
  expect(render('flow.drawio')).not.toBe(app.icon)
})
