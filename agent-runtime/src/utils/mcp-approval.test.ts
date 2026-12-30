import { expect, it } from 'vitest'
import { sdkAllowedTools } from './mcp-approval.js'

it('only flattens unconditional host grants on mounted SDK servers', () => {
  const options = { cwd: '/tmp', mcpServers: { docs: { command: 'docs' }, calendar: { command: 'calendar' } } }
  expect(sdkAllowedTools(options)).toEqual([])
  expect(
    sdkAllowedTools({
      ...options,
      mcpAutoApprove: [
        { server: 'docs', tools: ['lookup', '*', 'bad__name'] },
        { server: 'docs', tools: ['remove'], mode: 'auto' },
        { server: 'calendar', tools: '*' },
        { server: 'missing', tools: '*' },
      ],
    }),
  ).toEqual(['mcp__docs__lookup', 'mcp__calendar'])
})
