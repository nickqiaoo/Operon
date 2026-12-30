import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from 'react'
import type { FileUIPart, UIMessage } from 'ai'
import { Dialog } from '@/components/ui/dialog'
import { ImageSetContext, type OpenInImageSet } from '@/components/ai-elements/image-set-context'
import { useFileOpenHandler } from '@/lib/file-open-context'
import { useMissingFiles } from '@/lib/fs-queries'
import { ImageSetViewer } from './ReadImages'
import { conversationImageId, conversationImages, type ConversationImage } from './conversation-images'
import { useLatest } from '@/hooks/useLatest'

type OpenConversationImage = (messageId: string, key: string, opener: HTMLElement) => boolean

const OpenConversationImageContext = createContext<OpenConversationImage | null>(null)

type ConversationImagesProps = {
  messages: readonly UIMessage[]
  steerAttachments: ReadonlyMap<string, readonly FileUIPart[]>
  /** Replies that show the local images their text mentions. */
  galleryMessageIds: ReadonlySet<string>
  children: ReactNode
}

/**
 * One image viewer for the whole conversation: clicking any of its images opens
 * there, and the arrows step through the rest. It lives here, not in the
 * thumbnail clicked, because thumbnails come and go while the agent works (steps
 * fold into groups, a finished turn folds away) and would close it with them.
 *
 * The list is taken when the viewer opens, so it does no work while streaming and
 * doesn't shift under the person; an image made meanwhile is there next time.
 */
export function ConversationImages({ children, ...source }: ConversationImagesProps) {
  const latestRef = useLatest(source)
  const canReadFiles = !!useFileOpenHandler()
  const opener = useRef<HTMLElement | null>(null)
  const [shown, setShown] = useState<{ images: ConversationImage[]; id: string } | null>(null)

  const open = useCallback<OpenConversationImage>(
    (messageId, key, element) => {
      const { messages, steerAttachments, galleryMessageIds } = latestRef.current
      const images = conversationImages(messages, steerAttachments, galleryMessageIds).filter(
        (image) => canReadFiles || image.src !== undefined,
      )
      const id = conversationImageId(messageId, key)
      if (!images.some((image) => image.id === id)) return false
      opener.current = element
      setShown({ images, id })
      return true
    },
    [canReadFiles, latestRef],
  )

  return (
    <OpenConversationImageContext.Provider value={open}>
      {children}
      <Dialog
        open={shown !== null}
        onOpenChange={(next) => {
          if (!next) setShown(null)
        }}
      >
        {shown && (
          <ShownImages
            images={shown.images}
            id={shown.id}
            onStep={(id) => setShown({ images: shown.images, id })}
            onCloseAutoFocus={(event) => {
              // No trigger for the dialog to return the focus to.
              event.preventDefault()
              opener.current?.focus({ preventScroll: true })
            }}
          />
        )}
      </Dialog>
    </OpenConversationImageContext.Provider>
  )
}

function ShownImages({
  images: all,
  id,
  onStep,
  onCloseAutoFocus,
}: {
  images: ConversationImage[]
  id: string
  onStep: (id: string) => void
  onCloseAutoFocus: (event: Event) => void
}) {
  // A file deleted since has no thumbnail in the thread either: don't step onto it.
  const paths = useMemo(() => [...new Set(all.flatMap((image) => image.path ?? []))], [all])
  const missing = useMissingFiles(paths)
  const images = all.filter((image) => image.id === id || !image.path || !missing.has(image.path))
  return (
    <ImageSetViewer
      images={images}
      index={images.findIndex((image) => image.id === id)}
      onIndexChange={(index) => onStep(images[index].id)}
      onCloseAutoFocus={onCloseAutoFocus}
    />
  )
}

/** Inside a message: its thumbnails open in the conversation's viewer. */
export function MessageImages({ messageId, children }: { messageId: string; children: ReactNode }) {
  const open = useContext(OpenConversationImageContext)
  const openInSet = useMemo<OpenInImageSet | null>(
    () => open && ((key, opener) => open(messageId, key, opener)),
    [open, messageId],
  )
  return <ImageSetContext.Provider value={openInSet}>{children}</ImageSetContext.Provider>
}
