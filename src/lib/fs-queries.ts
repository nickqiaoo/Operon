import { queryOptions, useQueries, useQuery } from '@tanstack/react-query'
import { api } from './api'
import { apiOn, onNode, useChatApi, useChatNodeId } from './chat-api-context'
import { readFileForPreview } from './file-preview'

/**
 * Small file-system reads rendered inside chat messages. A long conversation
 * cites the same file dozens of times and remounts rows as it scrolls; one cache
 * entry per path turns that into one request.
 *
 * Read on the machine of the tab asking: the files a remote chat's agent read
 * are on that machine.
 */

export const fsKeys = {
  all: ['fs'] as const,
  stat: (path: string) => ['fs', 'stat', path] as const,
  file: (path: string) => ['fs', 'file', path] as const,
  fileUrl: (path: string) => ['fs', 'file-url', path] as const,
  skillFile: (path: string) => ['fs', 'skill-file', path] as const,
  previewText: (path: string, read: string) => ['fs', 'preview-text', path, read] as const,
  previewUrl: (path: string, read: string) => ['fs', 'preview-url', path, read] as const,
}

const fileStatQuery = (path: string | null, nodeId: string | undefined) =>
  queryOptions({
    queryKey: onNode(fsKeys.stat(path ?? ''), nodeId),
    queryFn: () => apiOn(nodeId).stat(path!),
    enabled: !!path,
    staleTime: 30_000,
    // A missing file is an answer, not a failure worth retrying three times.
    retry: false,
  })

/** Whether a cited file still exists. Rechecked after 30s; a click rechecks anyway. */
export function useFileStat(path: string | null) {
  return useQuery(fileStatQuery(path, useChatNodeId()))
}

/** Which of these files are known to be gone. One not checked yet counts as there. */
export function useMissingFiles(paths: string[]): ReadonlySet<string> {
  const nodeId = useChatNodeId()
  const stats = useQueries({ queries: paths.map((path) => fileStatQuery(path, nodeId)) })
  return new Set(paths.filter((_, i) => stats[i].isError || stats[i].data?.isFile === false))
}

/** A URL an `<img>` can load the file from. */
export function useFileUrl(path: string | null) {
  const nodeId = useChatNodeId()
  return useQuery({
    queryKey: onNode(fsKeys.fileUrl(path ?? ''), nodeId),
    queryFn: () => apiOn(nodeId).getFileUrl(path!),
    enabled: !!path,
    staleTime: 5 * 60_000,
    retry: false,
  })
}

/** A text file's content (e.g. a plan file). */
export function useFileContent(path: string | null | undefined, options?: { enabled?: boolean }) {
  const nodeId = useChatNodeId()
  return useQuery({
    queryKey: onNode(fsKeys.file(path ?? ''), nodeId),
    queryFn: () => apiOn(nodeId).readFile(path!),
    enabled: !!path && (options?.enabled ?? true),
    staleTime: 5_000,
    retry: false,
  })
}

/** A file preview shows what is on disk when it opens, never an earlier read of it. */
const FRESH_READ = {
  staleTime: 0,
  gcTime: 0,
  retry: false,
  refetchOnWindowFocus: false,
  refetchOnReconnect: false,
} as const

/** The text a file preview shows. A new `read` reads the file again. */
export function usePreviewText(path: string | null, read: string) {
  const api = useChatApi()
  const nodeId = useChatNodeId()
  return useQuery({
    queryKey: onNode(fsKeys.previewText(path ?? '', read), nodeId),
    queryFn: () => readFileForPreview(path!, api),
    enabled: path != null,
    ...FRESH_READ,
  })
}

/** A skill's own file, read from this machine each time it is opened. */
export function useSkillFile(path: string | null) {
  return useQuery({
    queryKey: fsKeys.skillFile(path ?? ''),
    queryFn: () => api.readFile(path!),
    enabled: path != null,
    ...FRESH_READ,
  })
}

/** Where a file preview loads an image from. A new `read` loads it again. */
export function usePreviewUrl(path: string | null, read: string) {
  const api = useChatApi()
  const nodeId = useChatNodeId()
  return useQuery({
    queryKey: onNode(fsKeys.previewUrl(path ?? '', read), nodeId),
    queryFn: () => api.getFileUrl(path!),
    enabled: path != null,
    ...FRESH_READ,
  })
}
