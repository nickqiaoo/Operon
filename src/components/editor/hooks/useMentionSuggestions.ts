import { useQuery } from '@tanstack/react-query';
import { record } from '@shared/mcp-apps';
import { appAction, appCatalog } from '@/lib/mcp-app-queries';
import { installedPluginsOn } from '@/lib/plugin-queries';
import { installedSkillsOn } from '@/lib/skill-queries';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useDebouncedValue } from '@/hooks/useDebouncedValue';
import { useFileMentionDir, useFileMentionSearch } from '@/lib/file-mention-queries';
import { projectsOn, useProjectStore } from '@/stores/project-store';
import { sameNode } from '@/lib/chat-ref';
import { useChatNodeId } from '@/lib/chat-api-context';
import type { SlashCommandItem } from '../hooks/useModelManagement';

export interface ComposerAction {
  id: 'goal' | 'plan';
  label: string;
  description: string;
  active: boolean;
  disabled: boolean;
  toggle: () => void;
}

export type MentionEntryKind = 'action' | 'plugin' | 'skill' | 'app-resource' | 'file';

export interface MentionSearchScope {
  /** MCP app runtime id passed to `appAction(appId, 'search', ...)` */
  appId: string;
  pluginId?: string;
  title: string;
  icon?: string;
  searchHint?: string;
}

export interface ActiveMentionScope {
  /** Chip `path` (e.g. `plugin:canvas-workflow`) to replace once a resource is selected */
  chipPath: string;
  scope: MentionSearchScope;
  /** Cursor offset in `input` where the scoped search query begins */
  startPos: number;
}

export interface FileEntry {
  kind?: MentionEntryKind;
  action?: ComposerAction;
  name: string;
  path: string;
  isDirectory: boolean;
  app?: string;
  appId?: string;
  appIcon?: string;
  pluginId?: string;
  mentionSubmenu?: MentionSearchScope;
  skill?: SlashCommandItem;
  description?: string;
}

interface MentionState {
  isOpen: boolean;
  query: string;
  /** The start index of '@' in the input string */
  triggerIndex: number;
}

const NO_ENTRIES: FileEntry[] = [];
const NO_SKILLS: SlashCommandItem[] = [];
const MENTION_SEARCH_DEBOUNCE_MS = 120;

const normalizeToPosixPath = (value: string) => value.replace(/\\/g, '/');

function matchRank(queryLower: string, primary: string, secondary?: string, extra?: string): number {
  if (!queryLower) return 1;
  const p = primary.toLowerCase();
  if (p === queryLower) return 4;
  if (p.startsWith(queryLower)) return 3;
  if (p.includes(queryLower)) return 2;
  if (extra && extra.toLowerCase().includes(queryLower)) return 2;
  if (secondary && secondary.toLowerCase().includes(queryLower)) return 1;
  return 0;
}

export function parseMentionSearchItems(
  data: Record<string, unknown> | undefined,
  scope: MentionSearchScope,
): FileEntry[] {
  if (!Array.isArray(data?.items)) return [];
  return data.items.flatMap((value): FileEntry[] => {
    const item = record(value);
    if (!item) return [];
    if (item.type === 'resource_link' && typeof item.uri === 'string' && typeof item.name === 'string') {
      return [
        {
          kind: 'app-resource',
          path: item.uri,
          name: typeof item.title === 'string' && item.title.trim() ? item.title : item.name,
          description: typeof item.description === 'string' ? item.description : undefined,
          isDirectory: false,
          app: scope.title,
          appId: scope.appId,
          appIcon: scope.icon,
        },
      ];
    }
    if (item.type === 'resource' && typeof item.resourceUri === 'string' && typeof item.title === 'string') {
      return [
        {
          kind: 'app-resource',
          path: item.resourceUri,
          name: item.title,
          description: typeof item.subtitle === 'string' ? item.subtitle : undefined,
          isDirectory: false,
          app: scope.title,
          appId: scope.appId,
          appIcon: scope.icon,
        },
      ];
    }
    return [];
  });
}

export interface UseMentionSuggestionsOptions {
  actions?: ComposerAction[];
  localMentions?: boolean;
  skills?: SlashCommandItem[];
  selectedSkillNames?: ReadonlySet<string>;
  activeScope?: ActiveMentionScope | null;
  onExitScope?: () => void;
}

export function useMentionSuggestions(
  input: string,
  cursorPos: number,
  enabled: boolean,
  options: UseMentionSuggestionsOptions = {},
) {
  const { actions, localMentions = true, skills = NO_SKILLS, selectedSkillNames, activeScope = null, onExitScope } = options;
  const [mentionState, setMentionState] = useState<MentionState>({
    isOpen: false,
    query: '',
    triggerIndex: -1,
  });
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [dismissedMatchKey, setDismissedMatchKey] = useState<string | null>(null);

  // Subscribe reactively to project store so we get the path after persistence loads
  // The tab's machine: its project tree is that machine's.
  const nodeId = useChatNodeId();
  const workspacePath = useProjectStore((state) => {
    if (!enabled) return null;
    // The active workspace is another machine's: nothing of it applies here.
    if (!sameNode(state.activeNodeId, nodeId)) return null;
    const projects = projectsOn(state, nodeId);
    const wsId = state.activeWorkspaceId;
    if (wsId) {
      for (const project of projects) {
        const ws = project.workspaces.find((w) => w.id === wsId);
        if (ws) return ws.worktreePath;
      }
    }
    // Fallback to active project rootPath
    const proj = projects.find((p) => p.id === state.activeProjectId);
    return proj?.rootPath ?? null;
  });

  // Exit scoped search if cursor moves before startPos or crosses a newline
  useEffect(() => {
    if (!activeScope) return;
    if (cursorPos < activeScope.startPos || input.slice(activeScope.startPos, cursorPos).includes('\n')) {
      onExitScope?.();
    }
  }, [activeScope, cursorPos, input, onExitScope]);

  // Detect @ trigger in input based on cursor position (disabled while in scoped resource search)
  useEffect(() => {
    if (!enabled || activeScope) {
      if (mentionState.isOpen) setMentionState({ isOpen: false, query: '', triggerIndex: -1 });
      return;
    }
    const textBeforeCursor = input.slice(0, cursorPos);
    const lastAtIndex = textBeforeCursor.lastIndexOf('@');

    if (lastAtIndex === -1) {
      if (dismissedMatchKey !== null) setDismissedMatchKey(null);
      if (mentionState.isOpen) {
        setMentionState({ isOpen: false, query: '', triggerIndex: -1 });
      }
      return;
    }

    // @ must be at start or preceded by whitespace
    if (lastAtIndex > 0 && !/\s/.test(input[lastAtIndex - 1])) {
      if (dismissedMatchKey !== null) setDismissedMatchKey(null);
      if (mentionState.isOpen) {
        setMentionState({ isOpen: false, query: '', triggerIndex: -1 });
      }
      return;
    }

    // Extract query: everything between @ and cursor
    const query = input.slice(lastAtIndex + 1, cursorPos);

    // If query contains a space, the mention is done
    if (/\s/.test(query)) {
      if (dismissedMatchKey !== null) setDismissedMatchKey(null);
      if (mentionState.isOpen) {
        setMentionState({ isOpen: false, query: '', triggerIndex: -1 });
      }
      return;
    }

    const matchKey = `${lastAtIndex}:${cursorPos}:${query}`;
    if (dismissedMatchKey === matchKey) {
      if (mentionState.isOpen) {
        setMentionState({ isOpen: false, query: '', triggerIndex: -1 });
      }
      return;
    }
    if (dismissedMatchKey !== null) setDismissedMatchKey(null);

    setMentionState({ isOpen: true, query, triggerIndex: lastAtIndex });
    setSelectedIndex(0);
  }, [input, cursorPos, enabled, activeScope, dismissedMatchKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // Reset highlight index whenever entering/leaving scoped search or changing scoped query
  const scopedRawQuery = activeScope && cursorPos >= activeScope.startPos
    ? input.slice(activeScope.startPos, cursorPos)
    : '';
  const scopedTrimmed = scopedRawQuery.trim();
  const scopedQuery = useDebouncedValue(scopedTrimmed, scopedTrimmed.length > 0 ? MENTION_SEARCH_DEBOUNCE_MS : 0);

  useEffect(() => {
    if (activeScope) setSelectedIndex(0);
  }, [activeScope, scopedRawQuery]);

  // Mode 1: top-level @ (Plugins, Skills on non-empty query, Workspace files)
  const trimmedQuery = mentionState.query.trim();
  const query = useDebouncedValue(trimmedQuery, trimmedQuery.length > 0 ? MENTION_SEARCH_DEBOUNCE_MS : 0);
  const topLevelOpen = enabled && localMentions && !activeScope && mentionState.isOpen;
  const filesActive = topLevelOpen && !!workspacePath;
  const useGlobalSearch = query.length > 0 && !query.includes('/');
  const { dirPath, filter } = resolveDirectoryQuery(workspacePath ?? '', query);
  const searchQuery = useFileMentionSearch(workspacePath, query, { enabled: filesActive && useGlobalSearch });
  const dirQuery = useFileMentionDir(workspacePath, dirPath, { enabled: filesActive && !useGlobalSearch });
  const activeFileQuery = useGlobalSearch ? searchQuery : dirQuery;

  const catalogEnabled = topLevelOpen && !query.includes('/');
  const pluginsQuery = useQuery({ ...installedPluginsOn(nodeId), enabled: catalogEnabled });
  const appsQuery = useQuery({ ...appCatalog(nodeId), enabled: catalogEnabled });
  const installedSkillsQuery = useQuery({ ...installedSkillsOn(nodeId, workspacePath), enabled: catalogEnabled });

  // Mode 2: scoped MCP App resource search (only calls searchTool for the ONE active plugin)
  const scopedSearch = useQuery({
    queryKey: ['mcp-apps', 'mentions', nodeId ?? 'local', activeScope?.scope.appId ?? '', scopedQuery],
    enabled: enabled && !!activeScope,
    queryFn: async () => {
      if (!activeScope) return NO_ENTRIES;
      const data = await appAction(activeScope.scope.appId, 'search', { query: scopedQuery }, nodeId);
      return parseMentionSearchItems(data, activeScope.scope);
    },
  });

  const pluginEntries = useMemo<FileEntry[]>(() => {
    if (!catalogEnabled) return NO_ENTRIES;
    const apps = appsQuery.data ?? [];
    const mentionAppByPlugin = new Map<string, (typeof apps)[number]>();
    for (const app of apps) {
      if (app.pluginId && app.hasMentions && !mentionAppByPlugin.has(app.pluginId)) {
        mentionAppByPlugin.set(app.pluginId, app);
      }
    }
    const entries: FileEntry[] = [];
    const seenPluginIds = new Set<string>();
    for (const plugin of pluginsQuery.data ?? []) {
      if (!plugin.enabled || plugin.state !== 'ok') continue;
      seenPluginIds.add(plugin.id);
      const mentionApp = mentionAppByPlugin.get(plugin.id);
      const appForIcon = mentionApp ?? apps.find((a) => a.pluginId === plugin.id);
      const icon = plugin.logo ?? appForIcon?.icon;
      entries.push({
        kind: 'plugin',
        name: plugin.displayName,
        path: `plugin:${plugin.id}`,
        isDirectory: false,
        pluginId: plugin.id,
        app: plugin.displayName,
        appId: mentionApp?.id ?? appForIcon?.id,
        appIcon: icon,
        description: plugin.description,
        ...(mentionApp && {
          mentionSubmenu: {
            appId: mentionApp.id,
            pluginId: plugin.id,
            title: plugin.displayName,
            icon,
            searchHint: mentionApp.mentionSearchHint,
          },
        }),
      });
    }
    // Include any standalone MCP App with mentions not listed in installed plugins
    for (const app of apps) {
      if (!app.hasMentions) continue;
      if (app.pluginId && seenPluginIds.has(app.pluginId)) continue;
      const title = app.title ?? app.id;
      entries.push({
        kind: 'plugin',
        name: title,
        path: `plugin:${app.pluginId ?? app.id}`,
        isDirectory: false,
        pluginId: app.pluginId,
        app: title,
        appId: app.id,
        appIcon: app.icon,
        mentionSubmenu: {
          appId: app.id,
          pluginId: app.pluginId,
          title,
          icon: app.icon,
          searchHint: app.mentionSearchHint,
        },
      });
    }
    const q = trimmedQuery.toLowerCase();
    return entries
      .map((entry) => ({ entry, score: matchRank(q, entry.name, entry.description, entry.pluginId) }))
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score || a.entry.name.localeCompare(b.entry.name))
      .map((x) => x.entry);
  }, [catalogEnabled, pluginsQuery.data, appsQuery.data, trimmedQuery]);

  // Merge provider/session skills with globally installed skills so @ always shows installed skills
  const skillEntries = useMemo<FileEntry[]>(() => {
    if (!catalogEnabled) return NO_ENTRIES;
    const merged: SlashCommandItem[] = [];
    const seen = new Set<string>();
    for (const s of skills) {
      if (seen.has(s.name) || selectedSkillNames?.has(s.name)) continue;
      seen.add(s.name);
      merged.push(s);
    }
    for (const s of installedSkillsQuery.data ?? []) {
      if (seen.has(s.name) || selectedSkillNames?.has(s.name)) continue;
      seen.add(s.name);
      merged.push({ name: s.name, description: s.description ?? '', type: 'skill' });
    }
    if (merged.length === 0) return NO_ENTRIES;
    const q = trimmedQuery.toLowerCase();
    return merged
      .map((skill) => ({
        skill,
        score: matchRank(q, skill.name, skill.description),
      }))
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score || a.skill.name.localeCompare(b.skill.name))
      .map(({ skill }): FileEntry => ({
        kind: 'skill',
        name: skill.name,
        path: `skill:${skill.name}`,
        isDirectory: false,
        description: skill.description || undefined,
        skill,
      }));
  }, [catalogEnabled, trimmedQuery, skills, installedSkillsQuery.data, selectedSkillNames]);

  const paths = useMemo<FileEntry[]>(() => {
    if (!filesActive) return NO_ENTRIES;
    if (useGlobalSearch) return searchQuery.data ?? NO_ENTRIES;
    return dirQuery.data ? filterEntries(dirQuery.data, filter) : NO_ENTRIES;
  }, [filesActive, useGlobalSearch, searchQuery.data, dirQuery.data, filter]);

  const suggestions = useMemo<FileEntry[]>(() => {
    if (activeScope) return scopedSearch.data ?? NO_ENTRIES;
    const shortcuts = actions?.filter(action => matchRank(trimmedQuery.toLowerCase(), action.id, action.label))
      .map((action): FileEntry => ({
        kind: 'action', action, name: action.label, description: action.description,
        path: action.id, isDirectory: false,
      })) ?? [];
    return [...shortcuts, ...pluginEntries, ...skillEntries, ...paths];
  }, [activeScope, scopedSearch.data, actions, trimmedQuery, pluginEntries, skillEntries, paths]);

  useEffect(() => {
    if (selectedIndex >= suggestions.length) {
      setSelectedIndex(Math.max(0, suggestions.length - 1));
    }
  }, [suggestions.length, selectedIndex]);

  const isOpen = enabled && (!!activeScope || mentionState.isOpen);
  const loading = activeScope
    ? scopedSearch.isFetching || scopedTrimmed !== scopedQuery
    : (filesActive && activeFileQuery.isFetching) || (catalogEnabled && (pluginsQuery.isFetching || installedSkillsQuery.isFetching));

  const dismiss = useCallback(() => {
    if (activeScope) {
      onExitScope?.();
      return;
    }
    if (mentionState.triggerIndex >= 0) {
      setDismissedMatchKey(`${mentionState.triggerIndex}:${cursorPos}:${mentionState.query}`);
    }
    setMentionState({ isOpen: false, query: '', triggerIndex: -1 });
  }, [activeScope, onExitScope, mentionState.triggerIndex, mentionState.query, cursorPos]);

  const moveUp = useCallback(() => {
    setSelectedIndex((prev) => (prev <= 0 ? Math.max(0, suggestions.length - 1) : prev - 1));
  }, [suggestions.length]);

  const moveDown = useCallback(() => {
    setSelectedIndex((prev) => (prev >= suggestions.length - 1 ? 0 : prev + 1));
  }, [suggestions.length]);

  /** Build the relative path for a selected entry */
  const getRelativePath = useCallback((entry: FileEntry) => {
    if (!workspacePath) return entry.name;
    const normalizedWorkspacePath = normalizeToPosixPath(workspacePath);
    const normalizedEntryPath = normalizeToPosixPath(entry.path);
    if (!normalizedEntryPath.startsWith(normalizedWorkspacePath)) return entry.name;
    const relativePath = normalizedEntryPath.slice(normalizedWorkspacePath.length).replace(/^\/+/, '');
    return relativePath.length > 0 ? relativePath : entry.name;
  }, [workspacePath]);

  return {
    isOpen,
    query: activeScope ? scopedRawQuery : mentionState.query,
    triggerIndex: mentionState.triggerIndex,
    activeScope: activeScope?.scope ?? null,
    suggestions,
    loading,
    selectedIndex,
    setSelectedIndex,
    moveUp,
    moveDown,
    dismiss,
    getRelativePath,
  };
}

function resolveDirectoryQuery(workspacePath: string, query: string): { dirPath: string; filter: string } {
  if (!query.includes('/')) {
    return { dirPath: workspacePath, filter: query };
  }

  const lastSlash = query.lastIndexOf('/');
  const parentPath = query.slice(0, lastSlash + 1);
  const filter = query.slice(lastSlash + 1);

  const normalizedParentPath = parentPath.replace(/^\/+/, '');
  const dirPath = `${workspacePath}/${normalizedParentPath}`.replace(/\/+$/, '');
  return { dirPath, filter };
}

function filterEntries(entries: FileEntry[], filter: string): FileEntry[] {
  if (!filter) return entries;
  const lowerFilter = filter.toLowerCase();
  return entries.filter((entry) => {
    const normalizedPath = normalizeToPosixPath(entry.path).toLowerCase();
    return entry.name.toLowerCase().includes(lowerFilter) || normalizedPath.includes(lowerFilter);
  });
}
