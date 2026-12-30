import { renderToStaticMarkup } from 'react-dom/server'
import { IntlProvider } from 'react-intl'
import { describe, expect, it } from 'vitest'
import { CompactToolCall } from './CompactToolCall'

const allow = async () => true

describe('a Codex MCP tool row', () => {
  it('names the tool once and summarizes its arguments, not the envelope', () => {
    // The part Codex's tool tracker produces for an `mcptoolcall` item.
    const part = {
      type: 'dynamic-tool',
      toolName: 'mcp__github__github_list_issues',
      toolCallId: 'c1',
      state: 'output-available',
      input: { server: 'github', tool: 'github_list_issues', arguments: { status: 'running' }, status: 'completed' },
      output: { content: [] },
    }
    const html = renderToStaticMarkup(
      <IntlProvider locale="en">
        <CompactToolCall toolPart={part} messageId="m" partIndex={0} onPermissionDecide={allow} />
      </IntlProvider>,
    )
    expect(html).toContain('github · list_issues')
    expect(html).toContain('status=running')
    expect(html).not.toContain('server=github')
    expect(html).not.toContain('tool=github_list_issues')
  })

  it('names an Operon tool by its action, even when Codex sends no arguments', () => {
    const part = {
      type: 'dynamic-tool',
      toolName: 'mcp__external_agent__external_agent_list',
      toolCallId: 'c2',
      state: 'output-available',
      input: { server: 'external_agent', tool: 'external_agent_list' },
      output: { content: [] },
    }
    const html = renderToStaticMarkup(
      <IntlProvider locale="en">
        <CompactToolCall toolPart={part} messageId="m" partIndex={0} onPermissionDecide={allow} />
      </IntlProvider>,
    )
    expect(html).toContain('Look up threads')
    expect(html).not.toContain('external_agent · list')
    expect(html).not.toContain('server=external_agent')
  })
})
