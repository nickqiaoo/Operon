import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import type { McpAppInfo } from '@shared/mcp-apps';
import { appCatalog } from '@/lib/mcp-app-queries';
import { installedPluginsOn } from '@/lib/plugin-queries';
import type { OperonPluginDTO } from '@/types/plugin';
import { findMcpToolLogo, ToolIcon } from './ToolIcon';

const makePlugin = (overrides: Partial<OperonPluginDTO> & Pick<OperonPluginDTO, 'id' | 'displayName'>): OperonPluginDTO => ({
  enabled: true,
  state: 'ok',
  skillCount: 0,
  mcpServerCount: 1,
  enabledMcpServerCount: 1,
  hasErrors: false,
  source: 'local-path',
  ...overrides,
});

const makeApp = (overrides: Partial<McpAppInfo> & Pick<McpAppInfo, 'id' | 'mount'>): McpAppInfo => ({
  tools: [],
  resources: [],
  entrypoints: [],
  displayModes: {},
  declaresApp: true,
  hasSettings: false,
  hasMentions: false,
  capabilities: {},
  ...overrides,
});

describe('findMcpToolLogo', () => {
  const artifactsIcon = 'data:image/svg+xml;base64,YXJ0';
  const linearIcon = 'data:image/svg+xml;base64,bGlu';
  const driveIcon = 'data:image/svg+xml;base64,ZHJ2';

  const plugins: OperonPluginDTO[] = [
    makePlugin({ id: 'linear', displayName: 'Linear', logo: linearIcon }),
    makePlugin({ id: 'google', displayName: 'Google', logo: 'data:image/svg+xml;base64,Z29v' }),
    makePlugin({ id: 'google-drive', displayName: 'Google Drive', logo: driveIcon }),
  ];

  const apps: McpAppInfo[] = [
    makeApp({
      id: 'plugin-open-artifacts:open-artifacts',
      pluginId: 'open-artifacts',
      mount: 'plugin_open_artifacts',
      title: 'Open Artifacts',
      icon: artifactsIcon,
    }),
  ];

  it('matches MCP App tools by mount name', () => {
    expect(findMcpToolLogo('mcp__plugin_open_artifacts__Artifact', plugins, apps)).toBe(artifactsIcon);
  });

  it('matches MCP-only plugins by plugin_<id> and prefers the longest prefix', () => {
    expect(findMcpToolLogo('mcp__plugin_linear__get_issue', plugins, apps)).toBe(linearIcon);
    expect(findMcpToolLogo('mcp__plugin_google_drive_drive__search', plugins, apps)).toBe(driveIcon);
  });

  it('returns undefined for non-MCP tools or unknown servers', () => {
    expect(findMcpToolLogo('Bash', plugins, apps)).toBeUndefined();
    expect(findMcpToolLogo('mcp__custom_server__run', plugins, apps)).toBeUndefined();
  });
});

describe('ToolIcon', () => {
  it('renders the cached plugin logo for plugin MCP tool calls', () => {
    const queryClient = new QueryClient();
    const icon = 'data:image/svg+xml;base64,b3Blbg==';
    queryClient.setQueryData(installedPluginsOn().queryKey, []);
    queryClient.setQueryData<McpAppInfo[]>(appCatalog().queryKey, [
      makeApp({
        id: 'plugin-open-artifacts:open-artifacts',
        pluginId: 'open-artifacts',
        mount: 'plugin_open_artifacts',
        title: 'Open Artifacts',
        icon,
      }),
    ]);

    const html = renderToStaticMarkup(
      <QueryClientProvider client={queryClient}>
        <ToolIcon toolName="mcp__plugin_open_artifacts__Artifact" />
      </QueryClientProvider>,
    );

    expect(html).toContain(`src="${icon}"`);
  });

  it('falls back to PlugIcon when no logo is cached or outside QueryClientProvider', () => {
    const html = renderToStaticMarkup(<ToolIcon toolName="mcp__plugin_open_artifacts__Artifact" />);
    expect(html).toContain('<svg');
    expect(html).not.toContain('<img');
  });
});
