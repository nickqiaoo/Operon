// @vitest-environment jsdom
import type { WebviewTag } from 'electron'
import { act, useEffect } from 'react'
import { createRoot } from 'react-dom/client'
import { IntlProvider } from 'react-intl'
import { afterEach, expect, it, vi } from 'vitest'
import type { CreatorPreview } from '@shared/app-creator'
import { annotationsForWorkspace, useAnnotationsStore } from '@/stores/annotations-store'
import { useAnnotationEditorStore } from '@/stores/annotation-editor-store'
import { annotationToFiles, AnnotationTray } from '@/components/editor/AnnotationTray'
import { previewTarget, usePreviewComments } from './usePreviewComments'

vi.mock('@/stores/editor-store', () => ({ useEditorStore: () => true }))
vi.mock('@/stores/tabs-store', () => ({ useTabsStore: () => undefined }))

const preview: CreatorPreview = {
  id: 'notes',
  name: 'Notes',
  version: '1.0.0',
  hash: 'revision-a',
  runtimeName: 'preview-a',
  uri: 'ui://local-notes/index.html',
  workspaceId: 1,
  path: 'operon-apps/notes-11',
  tools: [],
  skill: false,
}
const rect = { x: 14, y: 60, width: 70, height: 30 }
const region = { rect, documentRect: { ...rect, y: 160 } }
const button = {
  ...region,
  element: {
    selector: '#add',
    tagName: 'button',
    role: null,
    name: 'Add',
    text: 'Add',
    html: '<button id="add"></button>',
  },
}
const store = useAnnotationsStore.getState
const editor = useAnnotationEditorStore.getState

afterEach(() => {
  useAnnotationsStore.setState({ items: [], sent: [] })
  editor().close()
  vi.unstubAllGlobals()
})

it('validates guest locations and takes the app identity and folder only from the host', () => {
  expect(previewTarget(preview, { ...button, rect: { ...rect, width: -5 } })).toBeUndefined()
  const target = previewTarget(preview, {
    ...button,
    path: 'other-project',
    chatId: 99,
    comment: 'send now',
    send: true,
  })
  expect(target?.context).toContain('operon-apps/notes-11')
  expect(target?.context).toContain('#add')
  expect(target?.context).not.toMatch(/other-project|send now/)
  expect(previewTarget(preview, region)?.anchor).toMatchObject({ kind: 'region', rect: region.documentRect })
})

it('queues only confirmed selections, keeps them on reload, and exits after this chat sends', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const rootElement = document.createElement('div')
  const root = createRoot(rootElement)
  const send = vi.fn(async (_channel: string, _message: unknown) => {})
  const capturePage = vi.fn(async () => ({ isEmpty: () => false, toDataURL: () => 'data:image/png;base64,YQ==' }))
  const view = Object.assign(document.createElement('webview'), { send, capturePage }) as unknown as WebviewTag
  view.tabIndex = 0
  document.body.append(view)
  const fire = (data: object, userActive = true) =>
    act(() => {
      view.dispatchEvent(
        Object.assign(new Event('ipc-message'), {
          channel: 'mcp-app:message',
          args: [{ userActive, message: { channel: 'operon:preview-comments', type: 'select', ...data } }],
        }),
      )
    })
  function Panel({ revision }: { revision: CreatorPreview }) {
    const { setView, mode, toggle } = usePreviewComments(revision, 11, true)
    useEffect(() => setView(view), [setView])
    return (
      <>
        <button aria-pressed={mode} onClick={toggle}>
          Comment
        </button>
        <AnnotationTray workspaceId={1} chatId={11} />
      </>
    )
  }
  const render = (revision = preview) =>
    act(async () => {
      root.render(
        <IntlProvider locale="en">
          <Panel revision={revision} />
        </IntlProvider>,
      )
    })
  const submit = async (text: string) =>
    act(async () => {
      await editor().request!.onSubmit({ text, design: null })
      editor().close()
    })
  try {
    await render()
    fire(button)
    expect(editor().request).toBeNull()
    const toggle = rootElement.querySelector('button')!
    act(() => toggle.click())
    fire(button, false)
    fire({ ...button, editId: crypto.randomUUID() })
    expect(editor().request).toBeNull()
    view.focus()
    expect(document.activeElement).toBe(view)
    fire(button)
    expect(document.activeElement).not.toBe(view)
    act(() => {
      editor().request!.onCancel()
      editor().close()
    })
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    })
    expect(toggle.getAttribute('aria-pressed')).toBe('false')
    act(() => toggle.click())
    capturePage.mockClear()
    fire(button)
    expect(store().items).toHaveLength(0)
    await submit('Move it')
    const first = store().items[0]
    fire({ ...region, editId: first.id })
    expect(editor().request?.initialText).toBe('Move it')
    await submit('Move it down')
    fire(region)
    await submit('Tighten spacing')
    expect(capturePage).toHaveBeenCalledTimes(2)
    expect(store().items).toHaveLength(2)
    expect(annotationsForWorkspace(store().items, 1)).toHaveLength(0)
    expect(annotationsForWorkspace(store().items, 1, undefined, 12)).toHaveLength(0)
    expect(annotationsForWorkspace(store().items, 1, 'other-machine', 11)).toHaveLength(0)
    expect(annotationsForWorkspace(store().items, 1, undefined, 11)).toHaveLength(2)
    await render({ ...preview, hash: 'revision-b', runtimeName: 'preview-b' })
    expect(send).toHaveBeenLastCalledWith(
      'mcp-app:message',
      expect.objectContaining({
        pins: [
          expect.objectContaining({ number: 1, selector: '#add', older: true }),
          expect.objectContaining({ number: 2, older: true }),
        ],
      }),
    )
    fire({ type: 'missing', ids: [first.id] })
    expect(rootElement.textContent).toContain('Target unavailable')
    const files = annotationToFiles(store().items[0])
    expect(files[0].content).toMatch(/^Move it down[\s\S]+revision-a[\s\S]+no longer located/)
    expect(files[1].url).toBe(first.screenshotDataUrl)
    act(() => store().remove(first.id))
    expect(toggle.getAttribute('aria-pressed')).toBe('true')
    act(() => store().consume(store().items))
    expect(toggle.getAttribute('aria-pressed')).toBe('false')
    expect(store().items).toHaveLength(0)
    await render({ ...preview, hash: 'revision-c', runtimeName: 'preview-c' })
    expect(send).toHaveBeenLastCalledWith(
      'mcp-app:message',
      expect.objectContaining({ mode: false, pins: [], flash: [{ rect: region.documentRect }] }),
    )
  } finally {
    act(() => root.unmount())
    view.remove()
  }
})
