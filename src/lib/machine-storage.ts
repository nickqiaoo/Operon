import { LOCAL_NODE } from './chat-ref'
import { getSelectedNodeId } from './web-auth'

/** On Web, the tab's primary transport can be a different host after a reload. */
export function machineStorageKey(nodeId?: string) {
  return nodeId ?? (__APP_TARGET__ === 'web' ? (getSelectedNodeId() ?? LOCAL_NODE) : LOCAL_NODE)
}
