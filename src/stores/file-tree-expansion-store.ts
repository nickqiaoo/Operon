import { create } from "zustand"

interface FileTreeExpansionStore {
  /** Open folders of the file tree per workspace root (tree paths, ending in "/"). */
  expandedByRoot: Record<string, readonly string[]>
  setExpanded: (rootPath: string, paths: readonly string[]) => void
}

/**
 * Which folders the file tree had open, so closing and reopening the pane (or
 * switching tabs) brings the tree back as it was left. Not persisted: a
 * restart starts with a closed tree.
 */
export const useFileTreeExpansionStore = create<FileTreeExpansionStore>()((set) => ({
  expandedByRoot: {},
  setExpanded: (rootPath, paths) =>
    set((s) => ({ expandedByRoot: { ...s.expandedByRoot, [rootPath]: paths } })),
}))
