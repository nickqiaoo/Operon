import { useChatApi } from '@/lib/chat-api-context'
import { useCallback, useEffect, useState } from "react"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { parse as parseToml } from "smol-toml"
import { settingsKeys, useAgentConfigFiles, useHomePath } from "@/lib/settings-queries"

export interface ConfigFileState {
    /** What the editor shows: the unsaved draft, else the file on disk. */
    content: string
    loading: boolean
    saving: boolean
    /** The file could not be read; the editor has nothing to show. */
    error: string | null
    /** The last save failed; the draft is kept. */
    saveError: string | null
    saved: boolean
    validationError: string | null
}

export interface ConfigFileDefinition<T extends string = string> {
    id: T
    label: React.ReactNode
    filename: string
    icon: React.ComponentType<{ className?: string }>
    /** "json" | "toml" | "none" */
    validation: "json" | "toml" | "none"
    placeholder?: string
    description?: React.ReactNode
}

function validateJson(content: string): string | null {
    if (!content.trim()) return null
    try {
        JSON.parse(content)
        return null
    } catch (e) {
        if (e instanceof SyntaxError) {
            const match = e.message.match(/position (\d+)/)
            if (match) {
                const position = parseInt(match[1])
                const lines = content.substring(0, position).split('\n')
                const line = lines.length
                const column = lines[lines.length - 1].length + 1
                return `JSON Error at line ${line}, column ${column}: ${e.message.replace(/at position \d+/, '').trim()}`
            }
            return `JSON Error: ${e.message}`
        }
        return `JSON Error: ${e}`
    }
}

function validateToml(content: string): string | null {
    if (!content.trim()) return null
    try {
        parseToml(content)
        return null
    } catch (e) {
        if (e instanceof Error) {
            return `TOML Error: ${e.message}`
        }
        return `TOML Error: ${e}`
    }
}

function validate(content: string, type: "json" | "toml" | "none"): string | null {
    if (type === "json") return validateJson(content)
    if (type === "toml") return validateToml(content)
    return null
}

interface UseConfigEditorOptions<T extends string> {
    configDir: string // e.g. ".claude", ".codex", ".config/opencode"
    files: ConfigFileDefinition<T>[]
    onSaved?: (fileId: T) => void
}

function errorText(error: unknown): string {
    return error instanceof Error ? error.message : String(error)
}

/** What a file that doesn't exist yet opens with. */
function emptyContentFor(def: ConfigFileDefinition): string {
    return def.filename.endsWith(".json") ? "{}" : ""
}

/**
 * One agent's config files under the home directory, as tabs of one editor. The files are
 * server data (TanStack Query, `settingsKeys.agentConfigFile`); only the unsaved drafts and
 * the "Saved" flash are component state. A draft is seeded from the file, never the other
 * way round, so a refetch never overwrites what the user is typing.
 */
export function useConfigEditor<T extends string>({ configDir, files, onSaved }: UseConfigEditorOptions<T>) {
    const api = useChatApi()
    const queryClient = useQueryClient()
    const [activeFile, setActiveFile] = useState<T>(files[0].id)
    const [drafts, setDrafts] = useState<Partial<Record<T, string>>>({})
    const [savedFile, setSavedFile] = useState<T | null>(null)

    const home = useHomePath()
    const homePath = home.data ?? ""
    const getFilePath = useCallback((filename: string) => {
        if (!homePath) return ""
        return `${homePath}/${configDir}/${filename}`
    }, [homePath, configDir])
    const fileQueries = useAgentConfigFiles(homePath ? files.map((f) => getFilePath(f.filename)) : [])

    /** The file as it is on disk (empty content for one not created yet); undefined until read. */
    const originalOf = (fileId: T): string | undefined => {
        const index = files.findIndex((f) => f.id === fileId)
        const data = fileQueries[index]?.data
        return data === undefined ? undefined : data ?? emptyContentFor(files[index])
    }

    const save = useMutation({
        mutationFn: async ({ path, content }: { fileId: T; path: string; content: string }) => {
            await api.writeFile(path, content)
        },
        onSuccess: (_result, { fileId, path, content }) => {
            queryClient.setQueryData(settingsKeys.agentConfigFile(path), content)
            setDrafts((prev) => {
                const next = { ...prev }
                delete next[fileId]
                return next
            })
            setSavedFile(fileId)
            onSaved?.(fileId)
        },
    })

    useEffect(() => {
        if (savedFile === null) return
        const timer = setTimeout(() => setSavedFile(null), 2000)
        return () => clearTimeout(timer)
    }, [savedFile])

    const handleContentChange = (fileId: T, content: string) => {
        setSavedFile((prev) => (prev === fileId ? null : prev))
        // Typing back to what is on disk is no draft: the tab follows the file again.
        const original = originalOf(fileId)
        setDrafts((prev) => {
            const next = { ...prev }
            if (content === original) delete next[fileId]
            else next[fileId] = content
            return next
        })
    }

    const handleSave = (fileId: T) => {
        const def = files.find((f) => f.id === fileId)
        const content = drafts[fileId]
        if (!def || !homePath || content === undefined) return
        save.mutate({ fileId, path: getFilePath(def.filename), content })
    }

    const activeIndex = files.findIndex((f) => f.id === activeFile)
    const currentFileDef = files[activeIndex]
    const activeQuery = fileQueries[activeIndex]
    const original = originalOf(activeFile)
    const content = drafts[activeFile] ?? original ?? ""
    const loadError = home.error ?? activeQuery?.error
    const savingThis = save.isPending && save.variables?.fileId === activeFile
    const currentFile: ConfigFileState = {
        content,
        loading: !loadError && original === undefined,
        saving: savingThis,
        error: loadError ? `Failed to load: ${errorText(loadError)}` : null,
        saveError: save.isError && save.variables?.fileId === activeFile ? `Failed to save: ${errorText(save.error)}` : null,
        saved: savedFile === activeFile,
        validationError: currentFileDef ? validate(content, currentFileDef.validation) : null,
    }
    const hasChanges = drafts[activeFile] !== undefined

    return {
        activeFile,
        setActiveFile,
        homePath,
        getFilePath,
        currentFile,
        currentFileDef,
        hasChanges,
        handleContentChange,
        handleSave,
        files,
    }
}
