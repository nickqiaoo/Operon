import { useQuery } from '@tanstack/react-query'
import { VIEWPORT_HEIGHT_UNIT, VISUALIZE_MAX_BYTES } from '@shared/html-render'
import { HtmlPageFrame } from '@/components/editor/components/HtmlRenderFrame'
import { onNode, useChatApi, useChatNodeId } from '@/lib/chat-api-context'
import { useFileOpenHandler, useMarkdownRoot } from '@/lib/file-open-context'
import { parseVisualizationRef } from '@/lib/visualize'
import styles from './visualize.css?raw'
import { FormattedMessage } from 'react-intl'

export default function VisualizeBlock({ source }: { source: string }) {
  const root = useMarkdownRoot()
  const openFile = useFileOpenHandler()
  const ref = openFile && parseVisualizationRef(source, root)
  if (!root || !ref)
    return (
      <p className="text-xs text-muted-foreground">
        <FormattedMessage id="editor.visualization.unavailable" defaultMessage="Visualization unavailable" />
      </p>
    )
  return <WorkspaceVisualization {...ref} root={root} />
}

function WorkspaceVisualization({ path, title, root }: { path: string; title: string; root: string }) {
  const api = useChatApi()
  const nodeId = useChatNodeId()
  const id = `visualize:${nodeId ?? ''}:${path}`
  const { data, isError } = useQuery({
    queryKey: onNode(['fs', 'visualize', root, path], nodeId),
    queryFn: async ({ signal }) => {
      // Older hosts serve ordinary file previews. Bound the read there too.
      const stat = await api.stat(path)
      if (!stat.isFile || !stat.size || stat.size > VISUALIZE_MAX_BYTES) return null
      const html = await api.readVisualization(path, root, signal)
      if (!html.trim() || VIEWPORT_HEIGHT_UNIT.test(html)) return null
      return `<style>${styles}</style>${html}`
    },
    staleTime: 30_000,
    refetchOnWindowFocus: false,
    retry: false,
  })
  return (
    <HtmlPageFrame key={id} id={id} title={title} height={240} page={data ?? null} failed={isError || data === null} />
  )
}
