import type { LogicalProject } from '@shared/coordinators'
import type { Task } from '../../types/task.js'
import type { CoordinatorStore } from '../../storage/coordinators.js'
import { selfNodeId } from '../local-identity.js'
import { readRules } from './rules.js'
import { coordinatorDirectory } from './runtime.js'

/**
 * The projects a Board card belongs to, archived ones left out. A sub-task
 * without a link of its own follows its parent's.
 */
export function taskProjects(store: CoordinatorStore, task: Pick<Task, 'id' | 'parentTaskId'>): LogicalProject[] {
  const node = selfNodeId()
  const own = store.linkedProjects(node, 'task', task.id)
  const links = own.length || task.parentTaskId == null ? own : store.linkedProjects(node, 'task', task.parentTaskId)
  return links.map(({ logicalProjectId }) => store.get(node, logicalProjectId)).filter((project) => !project.archived)
}

/** The rules a Board card's work follows, from the projects it belongs to. */
export function taskProjectRules(
  store: CoordinatorStore,
  task: Pick<Task, 'id' | 'parentTaskId'>,
): { project: string; text: string }[] {
  return taskProjects(store, task).flatMap(({ logicalProjectId, name }) => {
    const text = readRules(coordinatorDirectory({ kind: 'project', logicalProjectId }))
    return text ? [{ project: name, text }] : []
  })
}
