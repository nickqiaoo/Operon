import { createContext, useContext, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { useCopy } from '../lib/i18n'

const COPY = {
  en: { view: 'Enlarge screenshot', close: 'Close', actual: 'Actual size', fit: 'Fit to screen' },
  zh: { view: '放大截图', close: '关闭', actual: '查看原图', fit: '适应屏幕' },
}

type Shot = { src: string; alt: string }
const ImageZoomContext = createContext<((shot: Shot) => void) | null>(null)

export function ImageZoomProvider({ children }: { children: ReactNode }) {
  const [shot, setShot] = useState<Shot | null>(null)
  return (
    <ImageZoomContext.Provider value={setShot}>
      {children}
      {shot && <ImageViewer shot={shot} close={() => setShot(null)} />}
    </ImageZoomContext.Provider>
  )
}

function ImageViewer({ shot, close }: { shot: Shot; close: () => void }) {
  const t = useCopy(COPY)
  const ref = useRef<HTMLDialogElement>(null)
  const [actual, setActual] = useState(false)
  useLayoutEffect(() => {
    const dialog = ref.current!
    const overflow = document.documentElement.style.overflow
    dialog.showModal()
    document.documentElement.style.overflow = 'hidden'
    return () => {
      dialog.close()
      document.documentElement.style.overflow = overflow
    }
  }, [])
  return (
    <dialog
      ref={ref}
      aria-label={t.view}
      onCancel={close}
      className="fixed inset-0 m-0 h-dvh max-h-none w-full max-w-none bg-transparent text-white backdrop:bg-black/90"
    >
      <div className="flex h-full flex-col">
        <div className="flex justify-end gap-2 p-2">
          <button type="button" className="rounded-lg bg-white/15 px-4 py-2" onClick={() => setActual(!actual)}>
            {actual ? t.fit : t.actual}
          </button>
          <button type="button" className="rounded-lg bg-white/15 px-4 py-2" onClick={close}>
            {t.close}
          </button>
        </div>
        <div
          className="min-h-0 flex-1 overflow-auto"
          onClick={(e) => {
            if (e.target === e.currentTarget) close()
          }}
        >
          <div className="pointer-events-none flex h-full min-w-full">
            <img
              src={shot.src}
              alt={shot.alt}
              onClick={() => setActual(!actual)}
              className={
                actual
                  ? 'pointer-events-auto m-auto max-h-none max-w-none shrink-0 cursor-zoom-out'
                  : 'pointer-events-auto m-auto max-h-full max-w-full cursor-zoom-in object-contain'
              }
            />
          </div>
        </div>
      </div>
    </dialog>
  )
}

export function ZoomablePicture({ children, className }: { children: ReactNode; className?: string }) {
  const open = useContext(ImageZoomContext)
  return (
    <button
      type="button"
      aria-haspopup="dialog"
      className={'block cursor-zoom-in ' + (className ?? 'w-full')}
      onClick={(e) => {
        const img = e.currentTarget.querySelector('img')
        if (img) open?.({ src: img.currentSrc || img.src, alt: img.alt })
      }}
    >
      <picture>{children}</picture>
    </button>
  )
}
