import type { FileUIPart } from 'ai'
import { annotationsForWorkspace, useAnnotationsStore } from '@/stores/annotations-store'
import { lineCommentsForWorkspace, lineCommentToFile, useLineCommentsStore } from '@/stores/line-comments-store'
import { selectedTextForChat, selectedTextToFile, useSelectedTextStore } from '@/stores/selected-text-store'
import { annotationToFiles } from '../AnnotationTray'
import type { ChatIdentity } from './useChatIdentity'

/**
 * What is waiting to go out with this chat's next message: browser annotations
 * (context markdown + screenshot), inline line comments from diffs and file
 * previews, and text picked out of a reply or a file. Read when the message
 * leaves; the caller consumes it once it has, which also drops the annotations'
 * on-page pins (they follow the store).
 */
export function collectPendingContext(
  { composerScope, nodeId, dbChatId }: ChatIdentity,
  {
    runsElsewhere,
    skipPreviewComments = false,
  }: {
    /** The agent works on another host's files: nothing picked here means anything there. */
    runsElsewhere: boolean
    /** Leave out notes made on this chat's previews: only an explicit composer send takes those. */
    skipPreviewComments?: boolean
  },
) {
  const annotations = runsElsewhere
    ? []
    : annotationsForWorkspace(
        useAnnotationsStore.getState().items,
        composerScope,
        nodeId,
        skipPreviewComments ? undefined : dbChatId,
      )
  const lineComments = runsElsewhere
    ? []
    : lineCommentsForWorkspace(useLineCommentsStore.getState().items, composerScope, nodeId)
  const quotes = runsElsewhere
    ? []
    : selectedTextForChat(useSelectedTextStore.getState().items, composerScope, dbChatId, nodeId)
  const files: FileUIPart[] = [
    ...annotations.flatMap(annotationToFiles),
    ...lineComments.map(lineCommentToFile),
    ...quotes.map(selectedTextToFile),
  ]
  return { annotations, lineComments, quotes, files }
}
