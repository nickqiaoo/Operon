import type { LogicalProject } from '@shared/coordinators'
import { CoordinatorError } from '../../storage/coordinators.js'
import { getMachinePeerLabel } from '../machine-peers.js'
import { fetchRemoteCatalog, type RemoteCatalog } from './remote.js'

export function remoteRepositoryNodes(project: LogicalProject | undefined, local: string) {
  return new Set(project?.links.flatMap(({ target }) =>
    target.kind === 'repository' && target.nodeId !== local ? [target.nodeId] : []))
}

// Catalogs cover the entire machine. Narrow them before exposing any metadata to
// an agent or a confirmation form. Numeric workspace and bot IDs are machine-local.
export async function projectCatalog(project: LogicalProject | undefined, nodeId: string): Promise<RemoteCatalog> {
  const targets = project?.links.map(link => link.target).filter(target => target.nodeId === nodeId)
  if (!targets?.some(target => target.kind === 'repository')) throw new CoordinatorError('repository_not_linked', 403)
  const catalog = await fetchRemoteCatalog(nodeId)
  const workspaces = catalog.workspaces.filter(w => targets.some(t => t.kind === 'repository' && t.id === w.projectId))
  const bots = catalog.bots.filter(b => targets.some(t => t.kind === 'bot' && t.id === b.botId))
  return { ...catalog, label: getMachinePeerLabel(nodeId) || catalog.label || nodeId.slice(0, 8), bots, workspaces }
}
