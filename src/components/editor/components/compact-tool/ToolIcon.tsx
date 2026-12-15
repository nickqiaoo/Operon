import { useContext } from 'react';
import { QueryClientContext, useQuery } from '@tanstack/react-query';
import {
  FilePenIcon,
  FileTextIcon,
  GlobeIcon,
  ListTodoIcon,
  PlugIcon,
  SearchIcon,
  TerminalIcon,
  WrenchIcon,
  type LucideIcon,
} from 'lucide-react';
import type { McpAppInfo } from '@shared/mcp-apps';
import { AppIcon } from '@/components/mcp-apps/AppIcon';
import { useChatNodeId } from '@/lib/chat-api-context';
import { appCatalog } from '@/lib/mcp-app-queries';
import { installedPluginsOn } from '@/lib/plugin-queries';
import { cn } from '@/lib/utils';
import type { OperonPluginDTO } from '@/types/plugin';
import { displayToolName } from '../toolName';
import { categorizeTool, type ToolCategory } from './buildToolGroupSummary';
import { builtinTool } from './builtinTools';

const CATEGORY_ICONS: Record<ToolCategory, LucideIcon> = {
  read: FileTextIcon,
  write: FilePenIcon,
  search: SearchIcon,
  command: TerminalIcon,
  web: GlobeIcon,
  task: ListTodoIcon,
  mcp: PlugIcon,
  other: WrenchIcon,
};

const normalizeSlug = (value: string) => value.replace(/[^A-Za-z0-9_]/g, '_').toLowerCase();

/**
 * Resolve an MCP tool call's plugin/app logo from the cached plugin list and
 * MCP App catalog (e.g. `mcp__plugin_open_artifacts__Artifact` → Open Artifacts logo).
 */
export function findMcpToolLogo(
  toolName: string,
  plugins: readonly OperonPluginDTO[] | undefined,
  apps: readonly McpAppInfo[] | undefined,
): string | undefined {
  const clean = displayToolName(toolName);
  const mcp = /^mcp__(.+?)__(.+)$/.exec(clean);
  if (!mcp) return undefined;

  const serverNorm = normalizeSlug(mcp[1]);

  const matchedApp = apps?.find(
    (app) =>
      normalizeSlug(app.mount) === serverNorm ||
      app.tools.some((tool) => tool.qualifiedName === clean),
  );
  if (matchedApp) {
    const appPlugin = matchedApp.pluginId
      ? plugins?.find((plugin) => plugin.id === matchedApp.pluginId)
      : undefined;
    const logo = appPlugin?.logo ?? matchedApp.icon;
    if (logo) return logo;
  }

  let bestPlugin: OperonPluginDTO | undefined;
  let bestScore = -1;
  for (const plugin of plugins ?? []) {
    const idSlug = normalizeSlug(plugin.id);
    const mountSlug = `plugin_${idSlug}`;
    if (serverNorm === mountSlug || serverNorm === idSlug) {
      bestPlugin = plugin;
      break;
    }
    if (serverNorm.startsWith(`${mountSlug}_`) && mountSlug.length > bestScore) {
      bestPlugin = plugin;
      bestScore = mountSlug.length;
    }
  }
  if (!bestPlugin) return undefined;

  return bestPlugin.logo ?? apps?.find((app) => app.pluginId === bestPlugin.id && app.icon)?.icon;
}

function McpToolIcon({ toolName, className }: { toolName: string; className?: string }) {
  const nodeId = useChatNodeId();
  const pluginsQuery = useQuery(installedPluginsOn(nodeId));
  const appsQuery = useQuery(appCatalog(nodeId));
  const logo = findMcpToolLogo(toolName, pluginsQuery.data, appsQuery.data);
  if (logo) {
    return <AppIcon src={logo} className={cn('size-4', className)} />;
  }
  return <PlugIcon className={cn('shrink-0', className)} />;
}

/**
 * Leading icon for a tool row, picked by the same categories the group summary
 * uses. Operon's built-in MCP servers have their own icons; MCP plugin tools show
 * their installed plugin logo when available.
 */
export function ToolIcon({ toolName, className }: { toolName: string; className?: string }) {
  // Operon's own servers have no plugin logo; each has its own icon instead of the plug.
  const builtin = builtinTool(toolName);
  if (builtin) return <builtin.icon className={cn('shrink-0', className)} />;
  const category = categorizeTool(toolName);
  const queryClient = useContext(QueryClientContext);
  if (category === 'mcp' && queryClient) {
    return <McpToolIcon toolName={toolName} className={className} />;
  }
  const Icon = CATEGORY_ICONS[category];
  return <Icon className={cn('shrink-0', className)} />;
}
