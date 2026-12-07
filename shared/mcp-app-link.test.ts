import { describe, expect, it } from 'vitest'
import { parseAppLink } from './mcp-app-link'
describe('MCP App links', () => {
  it('resolves local and qualified plugin names and an encoded app-relative URL', () => {
    expect(parseAppLink('operon://plugins/drawio/app/gallery')).toEqual({
      plugin: 'drawio',
      tool: 'gallery',
      path: '/',
    })
    expect(parseAppLink('operon://plugins/drawio@studio/app/gallery?path=%2Fdiagram%3Fpage%3D2')).toEqual({
      plugin: 'drawio@studio',
      tool: 'gallery',
      path: '/diagram?page=2',
    })
  })
  it.each([
    'https://plugins/foo/app/t',
    'operon://other/foo/app/t',
    'operon://plugins/foo/app/t?path=//example.com',
    'operon://plugins/foo/app/t?path=%2Fpage%23part',
  ])('rejects %s', (value) => {
    expect(parseAppLink(value)).toBeUndefined()
  })
})
