import { describe, expect, it } from 'vitest'
import { parseVisualizationRef, prepareVisualizations } from './visualize'

const path = '/project/dist/visualize/agent-loop.html'
const json = JSON.stringify({ path, title: 'Agent loop', mode: 'wide' })
const token = '\ue200visualize\ue202' + json + '\ue201'
const fence = '\x60'.repeat(3)

describe('visualize references', () => {
  it('keeps partial markers hidden at every chunk boundary and accepts consecutive references', () => {
    for (let end = 1; end < token.length; end++) {
      expect(prepareVisualizations('Before\n' + token.slice(0, end), true)).toBe('Before\n')
    }
    const prepared = prepareVisualizations('Before\r\n' + token + '\r\n' + token + '\nAfter', false)
    expect(prepared.match(/island-visualize/g)).toHaveLength(2)
    expect(prepared).toContain('Before')
    expect(prepared).toContain('After')
    expect(parseVisualizationRef(json, '/project/')).toEqual({ path, title: 'Agent loop' })
  })

  it('leaves code examples, ordinary prose and unrelated tokens alone', () => {
    const text = [
      fence + 'text',
      token,
      fence,
      '~~~',
      token,
      '~~~',
      '    ' + token,
      '\x60' + token + '\x60',
      'Example ' + token,
      '\ue200cite\ue202abc\ue201',
    ].join('\n')
    expect(prepareVisualizations(text, false)).toBe(text)
  })

  it('requires a local HTML file under the chat root', () => {
    for (const path of [
      null,
      7,
      '//host/file.html',
      'https://site/a.html',
      'file.html',
      '/project2/out.html',
      '/project/../out.html',
      '/project/a.html\0.html',
      '/project/path\\out.html',
      '/project/notes.txt',
    ]) {
      expect(parseVisualizationRef(JSON.stringify({ path }), '/project')).toBeNull()
    }
    expect(parseVisualizationRef(json, null)).toBeNull()
    expect(parseVisualizationRef('{', '/project')).toBeNull()
  })
})
