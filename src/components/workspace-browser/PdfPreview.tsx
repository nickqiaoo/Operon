import { memo, useEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, Search } from 'lucide-react'
import { Document, Page, pdfjs } from 'react-pdf'
import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'
import 'react-pdf/dist/Page/TextLayer.css'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Button } from '@/components/ui/button'
import { NativeSelect } from '@/components/ui/native-select'
import { Input } from '@/components/ui/input'
import { FormattedMessage, useIntl } from 'react-intl'

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl

const assetBase = new URL(import.meta.env.BASE_URL + 'pdf-assets/', document.baseURI).href
const options = {
  cMapUrl: assetBase + 'cmaps/',
  standardFontDataUrl: assetBase + 'standard_fonts/',
  wasmUrl: assetBase + 'wasm/',
  iccUrl: assetBase + 'iccs/',
}

type OutlineItems = NonNullable<Awaited<ReturnType<PDFDocumentProxy['getOutline']>>>
type Destination = OutlineItems[number]['dest']

function ContentsList({ items, navigate }: { items: OutlineItems; navigate: (dest: Destination) => void }) {
  return (
    <ul className="space-y-0.5">
      {items.map((item, index) => (
        <li key={index}>
          {item.dest ? (
            <button
              className="w-full rounded-md px-2 py-1.5 text-left hover:bg-muted"
              onClick={() => navigate(item.dest)}
            >
              {item.title}
            </button>
          ) : (
            <span className="block px-2 py-1.5 text-muted-foreground">{item.title}</span>
          )}
          {item.items.length > 0 && (
            <div className="ml-3 border-l border-border/50 pl-1">
              <ContentsList items={item.items} navigate={navigate} />
            </div>
          )}
        </li>
      ))}
    </ul>
  )
}

const PdfSheet = memo(function PdfSheet({
  number,
  width,
  visible,
  onError,
}: {
  number: number
  width: number
  visible: boolean
  onError: (failed: boolean) => void
}) {
  const [ratio, setRatio] = useState(1 / Math.SQRT2)
  return (
    <div className="mb-2 bg-white shadow-card" style={{ width, aspectRatio: ratio }}>
      {visible && (
        <Page
          pageNumber={number}
          width={width}
          renderAnnotationLayer={false}
          onLoadSuccess={(page) => {
            const size = page.getViewport({ scale: 1 })
            setRatio(size.width / size.height)
          }}
          onLoadError={() => onError(true)}
          onRenderError={() => onError(true)}
        />
      )}
    </div>
  )
})

/** The page a table-of-contents entry points at. */
async function pageOf(pdf: PDFDocumentProxy, dest: NonNullable<Destination>): Promise<number | undefined> {
  const resolved = typeof dest === 'string' ? await pdf.getDestination(dest) : dest
  if (!resolved) return
  const ref = resolved[0]
  const index = typeof ref === 'number' ? ref : await pdf.getPageIndex(ref)
  return index >= 0 && index < pdf.numPages ? index + 1 : undefined
}

/** The first page after `from`, wrapping around, that has `query` in its text. */
async function findTextPage(
  pdf: PDFDocumentProxy,
  from: number,
  query: string,
  isCurrent: () => boolean,
): Promise<number | undefined> {
  const needle = query.toLocaleLowerCase()
  for (let step = 1; step <= pdf.numPages; step++) {
    const number = ((from - 1 + step) % pdf.numPages) + 1
    const { items } = await (await pdf.getPage(number)).getTextContent()
    if (!isCurrent()) return
    const text = items
      .map((item) => ('str' in item ? item.str : ''))
      .join(' ')
      .toLocaleLowerCase()
    if (text.includes(needle)) return number
  }
}

export default function PdfPreview({ url, onError }: { url: string; onError: (failed: boolean) => void }) {
  const intl = useIntl()
  const viewport = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  const [page, setPage] = useState(1)
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null)
  const count = pdf?.numPages ?? 0
  const sheets = useRef<HTMLDivElement>(null)
  const [range, setRange] = useState([1, 3])
  const [contentsOpen, setContentsOpen] = useState(false)
  const [outline, setOutline] = useState<OutlineItems | null>(null)
  const [outlineError, setOutlineError] = useState('')
  useEffect(() => {
    if (!pdf) return
    let current = true
    pdf
      .getOutline()
      .then((items) => {
        if (current) setOutline(items ?? [])
      })
      .catch(() => {
        if (current) setOutlineError('Contents unavailable')
      })
    return () => {
      current = false
    }
  }, [pdf])

  function goToPage(number: number) {
    const sheet = sheets.current?.children[number - 1]
    const root = viewport.current
    if (sheet && root) root.scrollTop += sheet.getBoundingClientRect().top - root.getBoundingClientRect().top - 8
  }

  async function openDestination(dest: Destination) {
    if (!pdf || !dest) return
    const target = await pageOf(pdf, dest).catch(() => undefined)
    if (target === undefined) return setOutlineError('Section unavailable')
    goToPage(target)
    setOutlineError('')
    setContentsOpen(false)
  }

  const [query, setQuery] = useState('')
  const [searchStatus, setSearchStatus] = useState('')
  const searchId = useRef(0)
  useEffect(
    () => () => {
      searchId.current++
    },
    [],
  )

  function findPage() {
    if (!pdf || !query.trim()) return
    const id = ++searchId.current
    setSearchStatus('Searching…')
    findTextPage(pdf, page, query.trim(), () => id === searchId.current)
      .then((found) => {
        if (id !== searchId.current) return
        if (found !== undefined) goToPage(found)
        setSearchStatus(found === undefined ? 'No matching pages' : `Found on page ${found}`)
      })
      .catch(() => {
        if (id === searchId.current) setSearchStatus('Search unavailable')
      })
  }
  const [scale, setScale] = useState(1)
  const [bytes, setBytes] = useState<ArrayBuffer | null>(null)
  useEffect(() => {
    if (__APP_TARGET__ !== 'web') return
    const controller = new AbortController()
    void fetch(url, { signal: controller.signal })
      .then(async (res) => {
        if (!res.ok) throw new Error()
        const data = await res.arrayBuffer()
        if (!controller.signal.aborted) setBytes(data)
      })
      .catch(() => {
        if (!controller.signal.aborted) onError(true)
      })
    return () => controller.abort()
  }, [url, onError])
  useEffect(() => {
    const el = viewport.current
    if (!el) return
    const observer = new ResizeObserver(() => setWidth(Math.max(1, el.clientWidth - 16)))
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  useEffect(() => {
    const root = viewport.current
    const list = sheets.current
    if (!root || !list || !count) return
    const update = () => {
      const top = root.getBoundingClientRect().top
      const height = root.clientHeight
      const pageAt = (y: number) => {
        let lo = 0
        let hi = count - 1
        while (lo < hi) {
          const mid = (lo + hi) >>> 1
          if (list.children[mid].getBoundingClientRect().bottom <= y) lo = mid + 1
          else hi = mid
        }
        return lo + 1
      }
      const first = pageAt(top - height)
      const last = pageAt(top + 2 * height)
      setRange((prev) => (prev[0] === first && prev[1] === last ? prev : [first, last]))
      setPage(root.scrollTop > 0 && root.scrollTop + height >= root.scrollHeight - 1 ? count : pageAt(top + 9))
    }
    const observer = new ResizeObserver(update)
    observer.observe(list)
    observer.observe(root)
    root.addEventListener('scroll', update, { passive: true })
    update()
    return () => {
      observer.disconnect()
      root.removeEventListener('scroll', update)
    }
  }, [count, width])
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex flex-wrap items-center justify-center gap-1 py-1 text-xs">
        <Popover open={contentsOpen} onOpenChange={setContentsOpen}>
          <PopoverTrigger asChild>
            <Button variant="ghost" size="sm" disabled={!pdf}>
              <FormattedMessage id="document.contents" defaultMessage="Contents" />
            </Button>
          </PopoverTrigger>
          <PopoverContent
            align="start"
            className="max-h-[min(60vh,28rem)] max-w-[90vw] overflow-auto p-2 text-sm"
            aria-label={intl.formatMessage({ id: 'document.contents', defaultMessage: 'Contents' })}
          >
            {outline?.length ? <ContentsList items={outline} navigate={openDestination} /> : null}
            {(outlineError || !outline?.length) && (
              <p className="p-2 text-muted-foreground">
                {outlineError ||
                  (outline
                    ? intl.formatMessage({ id: 'document.noContents', defaultMessage: 'No table of contents' })
                    : intl.formatMessage({ id: 'document.loadingContents', defaultMessage: 'Loading contents…' }))}
              </p>
            )}
          </PopoverContent>
        </Popover>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={intl.formatMessage({ id: 'document.previousPage', defaultMessage: 'Previous page' })}
          title={intl.formatMessage({ id: 'document.previousPage', defaultMessage: 'Previous page' })}
          disabled={page <= 1}
          onClick={() => goToPage(page - 1)}
        >
          <ChevronLeft />
        </Button>
        <span>
          {page} / {count || '…'}
        </span>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={intl.formatMessage({ id: 'document.nextPage', defaultMessage: 'Next page' })}
          title={intl.formatMessage({ id: 'document.nextPage', defaultMessage: 'Next page' })}
          disabled={page >= count}
          onClick={() => goToPage(page + 1)}
        >
          <ChevronRight />
        </Button>
        <NativeSelect
          aria-label={intl.formatMessage({ id: 'document.pdfZoom', defaultMessage: 'PDF zoom' })}
          className="h-8 text-xs"
          value={scale}
          onChange={(event) => setScale(Number(event.target.value))}
        >
          <option value={1}>{intl.formatMessage({ id: 'document.fitWidth', defaultMessage: 'Fit width' })}</option>
          <option value={1.5}>150%</option>
          <option value={2}>200%</option>
        </NativeSelect>
        <Popover
          onOpenChange={(open) => {
            if (!open) {
              searchId.current++
              setSearchStatus('')
            }
          }}
        >
          <PopoverTrigger asChild>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={intl.formatMessage({ id: 'document.findInPdf', defaultMessage: 'Find in PDF' })}
              title={intl.formatMessage({ id: 'document.findInPdf', defaultMessage: 'Find in PDF' })}
              disabled={!pdf}
              className="focus-visible:ring-1 focus-visible:ring-muted-foreground/50"
            >
              <Search />
            </Button>
          </PopoverTrigger>
          <PopoverContent
            align="end"
            aria-label={intl.formatMessage({ id: 'document.findInPdf', defaultMessage: 'Find in PDF' })}
            className="max-w-[90vw] p-2 text-xs"
          >
            <form
              className="flex items-center gap-1"
              onSubmit={(event) => {
                event.preventDefault()
                findPage()
              }}
            >
              <Input
                aria-label={intl.formatMessage({ id: 'document.findInPdf', defaultMessage: 'Find in PDF' })}
                type="search"
                placeholder={intl.formatMessage({ id: 'document.findInPdf', defaultMessage: 'Find in PDF' })}
                className="h-8 flex-1 px-2.5"
                value={query}
                onChange={(event) => {
                  searchId.current++
                  setQuery(event.target.value)
                  setSearchStatus('')
                }}
              />
              <Button type="submit" size="sm" variant="ghost" disabled={!query.trim()}>
                <FormattedMessage id="document.findNext" defaultMessage="Find next" />
              </Button>
            </form>
            {searchStatus && (
              <p className="px-2 pt-1 text-muted-foreground" role="status">
                {searchStatus}
              </p>
            )}
          </PopoverContent>
        </Popover>
      </div>
      <div ref={viewport} className="min-h-0 flex-1 overflow-auto bg-muted/20 p-2">
        <Document
          suspense={false}
          options={options}
          file={__APP_TARGET__ === 'web' ? bytes : url}
          loading="Loading PDF…"
          noData="Loading PDF…"
          onLoadSuccess={setPdf}
          onLoadError={() => onError(true)}
          onPassword={() => onError(true)}
        >
          {width > 0 && pdf && (
            <div ref={sheets}>
              {Array.from({ length: count }, (_, i) => (
                <PdfSheet
                  key={i}
                  number={i + 1}
                  width={width * scale}
                  visible={i + 1 >= range[0] && i + 1 <= range[1]}
                  onError={onError}
                />
              ))}
            </div>
          )}
        </Document>
      </div>
    </div>
  )
}
