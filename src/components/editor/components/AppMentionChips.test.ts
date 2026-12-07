import { describe, expect, it } from 'vitest'
import { appMentionToFile, formatAppMentionLine } from './AppMentionChips'
import { parseMentionSearchItems } from '../hooks/useMentionSuggestions'

describe('AppMentionChips serialization', () => {
  it('formats and serializes plugin mentions as context blocks', () => {
    const item = {
      kind: 'plugin' as const,
      path: 'plugin:notion',
      name: 'Notion',
      app: 'Notion',
      pluginId: 'notion',
      description: 'Create docs, tasks, databases',
    }
    expect(formatAppMentionLine(item)).toBe('Plugin: Notion (notion) — Create docs, tasks, databases')
    const file = appMentionToFile(item)
    expect(file.filename).toBe('Plugin · Notion')
    expect(file.asText).toBe(true)
    expect(file.content).toContain('Use the "Notion" plugin (notion)')
  })

  it('formats and serializes MCP App resource mentions with URI', () => {
    const item = {
      kind: 'resource' as const,
      path: 'workflow://workflows/8',
      name: 'Release pipeline',
      app: 'Canvas Workflows',
      description: 'Daily release flow',
    }
    expect(formatAppMentionLine(item)).toBe('Release pipeline (workflow://workflows/8) — Daily release flow')
    const file = appMentionToFile(item)
    expect(file.filename).toBe('Canvas Workflows · Release pipeline')
    expect(file.content).toBe('Release pipeline (workflow://workflows/8) — Daily release flow')
  })
})

describe('parseMentionSearchItems', () => {
  const scope = {
    appId: 'plugin-canvas-workflow:canvas-workflow',
    pluginId: 'canvas-workflow',
    title: 'Canvas Workflows',
    icon: 'data:image/svg+xml;base64,abc',
  }

  it('parses both resource_link and resource items from searchTool output', () => {
    const entries = parseMentionSearchItems(
      {
        items: [
          {
            type: 'resource_link',
            uri: 'workflow://workflows/1',
            name: 'wf-1',
            title: 'Deploy Flow',
            description: 'Production deploy',
          },
          {
            type: 'resource',
            resourceUri: 'workflow://runs/2',
            title: 'Run 2 · success',
            subtitle: 'Completed',
          },
          { type: 'invalid' },
        ],
      },
      scope,
    )
    expect(entries).toEqual([
      {
        kind: 'app-resource',
        path: 'workflow://workflows/1',
        name: 'Deploy Flow',
        description: 'Production deploy',
        isDirectory: false,
        app: 'Canvas Workflows',
        appId: scope.appId,
        appIcon: scope.icon,
      },
      {
        kind: 'app-resource',
        path: 'workflow://runs/2',
        name: 'Run 2 · success',
        description: 'Completed',
        isDirectory: false,
        app: 'Canvas Workflows',
        appId: scope.appId,
        appIcon: scope.icon,
      },
    ])
  })
})
