import { useQuery } from '@tanstack/react-query'
import { appCatalog } from '@/lib/mcp-app-queries'
import { WORKFLOW_PLUGIN_ID, type AppSelection } from '@/lib/mcp-app-navigation'
import { useNavigationStore } from '@/stores/navigation-store'
import { TraceLine } from '@/components/ui/trace'
import { AppEntry } from './AppEntry'
import { AppLoading } from './AppIcon'

export function WorkflowAppPage() {
  const catalog = useQuery(appCatalog())
  const workflowLink = useNavigationStore((s) => s.workflowLink)
  if (catalog.isPending) return <AppLoading title="Workflow" />
  if (catalog.error) return <TraceLine status="error">{catalog.error.message}</TraceLine>
  const app = catalog.data?.find((item) => item.pluginId === WORKFLOW_PLUGIN_ID)
  const entry = app?.entrypoints.find((item) => item.type === 'global')
  if (!app || !entry) return <TraceLine status="error">The Workflow app is unavailable.</TraceLine>
  const selection: AppSelection = {
    ...entry,
    id: app.id,
    title: app.title ?? 'Workflow',
    path: workflowLink.path + '?open=' + workflowLink.seq,
  }
  return <AppEntry selection={selection} location="global" />
}
