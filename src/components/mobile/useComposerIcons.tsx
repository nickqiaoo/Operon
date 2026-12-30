import { useEffect, useRef, useState, type ReactElement } from 'react'

/** WKWebView already has the actual file glyphs, plugin logos and Bot artwork.
 * Rasterize at the largest display size (20 pt, 3x), including transparency. */
async function iconPNG(element: Element): Promise<string | undefined> {
  const image = new Image()
  if (element instanceof SVGSVGElement) {
    const svg = element.cloneNode(true) as SVGSVGElement
    svg.setAttribute('width', '60')
    svg.setAttribute('height', '60')
    svg.setAttribute('color', getComputedStyle(element).color)
    image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(new XMLSerializer().serializeToString(svg))
  } else if (element instanceof HTMLImageElement && element.src.startsWith('data:image/')) {
    image.src = element.src
  } else return
  await image.decode()
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 60
  const context = canvas.getContext('2d')
  if (!context) return
  context.drawImage(image, 0, 0, 60, 60)
  return canvas.toDataURL('image/png')
}

export function useComposerIcons(art?: Record<string, ReactElement>) {
  const holder = useRef<HTMLDivElement>(null)
  const [images, setImages] = useState<Record<string, string>>({})
  const cache = useRef(new Map<string, { source: string; png: Promise<string | undefined> }>())
  const names = Object.keys(art ?? {})
  useEffect(() => {
    const previous = cache.current
    const next: typeof previous = new Map()
    // A glyph can contain nested SVGs or render nothing. Look inside each
    // wrapper separately so one missing icon can never shift the following ones.
    for (const item of holder.current?.children ?? []) {
      const name = item.getAttribute('data-icon')
      const element = item.querySelector('svg, img')
      if (!name || !element) continue
      // Different workspaces can have the same plugin path with different logos.
      const source = element instanceof HTMLImageElement ? element.src : name
      const cached = previous.get(name)
      next.set(
        name,
        cached?.source === source
          ? cached
          : {
              source,
              png: iconPNG(element).catch(() => undefined),
            },
      )
    }
    if (previous.size === next.size && Array.from(next).every(([name, item]) => previous.get(name) === item)) return
    cache.current = next
    const jobs = Array.from(next, async ([name, item]) => [name, await item.png] as const)
    void Promise.all(jobs).then((entries) => {
      if (cache.current !== next) return
      const result: Record<string, string> = {}
      for (const [name, png] of entries) if (png) result[name] = png
      setImages(result)
    })
  }, [art])
  return {
    images: names.length ? images : {},
    holder: art && names.length > 0 && (
      <div hidden ref={holder} className="text-muted-foreground">
        {names.map((name) => (
          <span key={name} data-icon={name} className="contents">
            {art[name]}
          </span>
        ))}
      </div>
    ),
  }
}
