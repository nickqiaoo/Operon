// Included only in a Creator preview, before the app's own scripts. The desktop
// owns the editor and the conversation. This frame only handles DOM locations.
;(() => {
  const channel = 'operon:preview-comments'
  const emit = (event) => parent.postMessage({ channel, ...event }, '*')
  const bounds = (el) => {
    const { x, y, width, height } = el.getBoundingClientRect()
    return { x, y, width, height }
  }
  const region = (r) => ({ ...r, x: r.x + scrollX, y: r.y + scrollY })
  const selector = (el) => {
    const path = []
    for (let node = el; node && path.length < 10; node = node.parentElement) {
      if (node.id) {
        path.unshift('#' + CSS.escape(node.id))
        break
      }
      let part = CSS.escape(node.localName)
      const siblings = [...(node.parentElement?.children || [])].filter((child) => child.localName === node.localName)
      if (siblings.length > 1) part += ':nth-of-type(' + (siblings.indexOf(node) + 1) + ')'
      path.unshift(part)
    }
    return path.join(' > ')
  }
  const text = (el) => (el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 160)
  const describe = (el) => {
    // Include a small source hint without values, URLs, handlers or form contents.
    const tag = el.cloneNode(false)
    for (const name of tag.getAttributeNames()) {
      if (!['id', 'class', 'role', 'aria-label', 'type', 'placeholder', 'data-testid'].includes(name))
        tag.removeAttribute(name)
    }
    return {
      selector: selector(el),
      tagName: el.localName,
      name: (
        el.getAttribute('aria-label') ||
        el.getAttribute('placeholder') ||
        el.getAttribute('title') ||
        text(el)
      ).slice(0, 160),
      text: text(el),
      role: el.getAttribute('role')?.slice(0, 80) || null,
      html: tag.outerHTML.slice(0, 400),
    }
  }
  let mode = false
  let pending = false
  let drag
  let pins = []
  let missing = ''
  let frame = 0
  const overlay = document.createElement('div')
  overlay.style.cssText = 'all:initial;position:fixed;inset:0;pointer-events:none;z-index:2147483647'
  const root = overlay.attachShadow({ mode: 'closed' })
  const cursor = document.createElement('style')
  cursor.textContent = 'html, body, body * {cursor:crosshair !important}'
  const style = document.createElement('style')
  style.textContent = `
    * { box-sizing:border-box; position:absolute }
    .mark { pointer-events:none; border-radius:6px; outline:2px solid var(--accent,#6358dc); outline-offset:2px;
      background:color-mix(in srgb,var(--accent,#6358dc) 12%,transparent) }
    button { cursor:pointer; pointer-events:auto; min-width:21px; height:21px; transform:translate(-50%,-50%);
      border-radius:99px; padding:0 5px; border:2px solid var(--background,white); color:var(--accent-foreground,white);
      background:var(--accent,#6358dc); font:600 11px/1 system-ui; box-shadow:0 1px 5px #0002 }
    button:hover { transform:translate(-50%,-50%) scale(1.12) }
    [hidden] { display:none }
  `
  const highlight = document.createElement('div')
  highlight.className = 'mark'
  highlight.hidden = true
  root.append(style, highlight)
  const mount = () => {
    if (!overlay.isConnected) document.documentElement.append(overlay)
  }
  const mark = ({ x, y, width, height }, node = highlight) => {
    node.hidden = false
    Object.assign(node.style, { left: x + 'px', top: y + 'px', width: width + 'px', height: height + 'px' })
  }
  const resolve = (pin) => {
    if (!pin.selector) {
      if (pin.older) return null
      return { ...pin.rect, x: pin.rect.x - scrollX, y: pin.rect.y - scrollY }
    }
    const el = document.querySelector(pin.selector)
    // A shifted nth-of-type can match an unrelated row after a revision.
    if (!el || !el.getClientRects().length || el.localName !== pin.tagName) return null
    if (pin.older && pin.selector.includes(':nth-of-type') && text(el) !== pin.text) return null
    return bounds(el)
  }
  const select = (rect, data) => {
    if (pending) return
    pending = true
    mark(rect)
    requestAnimationFrame(() => {
      if (pending) emit({ type: 'select', rect, documentRect: region(rect), ...data })
    })
  }
  const position = () => {
    frame = 0
    const lost = []
    for (const pin of pins) {
      const r = resolve(pin)
      if (!r) lost.push(pin.id)
      pin.button.hidden = !mode || !r
      if (!r || !mode) continue
      pin.button.style.left = Math.min(innerWidth - 12, r.x + r.width) + 'px'
      pin.button.style.top = (r.y >= 0 ? Math.max(r.y, 12) : r.y) + 'px'
    }
    if (missing !== lost.join(',')) {
      missing = lost.join(',')
      emit({ type: 'missing', ids: lost })
    }
  }
  const schedule = () => {
    if (!frame) frame = requestAnimationFrame(position)
  }
  const observer = new MutationObserver(schedule)
  const clear = () => {
    pending = false
    drag = null
    highlight.hidden = true
  }
  window.addEventListener('message', ({ source, data }) => {
    if (source !== parent || data?.channel !== channel) return
    if (data.type === 'done') return clear()
    if (data.type !== 'sync') return
    mode = data.mode
    if (!mode) {
      clear()
      cursor.remove()
    } else if (!cursor.isConnected) document.head.append(cursor)
    if (mode || data.flash?.length) mount()
    observer.disconnect()
    for (const pin of pins) pin.button.remove()
    pins = data.pins.map((pin) => {
      const button = document.createElement('button')
      button.textContent = String(pin.number)
      button.ariaLabel = 'Edit comment ' + pin.number
      button.onpointerenter = () => {
        const rect = resolve(pin)
        if (rect && !pending) mark(rect)
      }
      button.onpointerleave = () => {
        if (!pending) highlight.hidden = true
      }
      button.onclick = (event) => {
        if (!mode || !event.isTrusted) return
        const rect = resolve(pin)
        if (rect) select(rect, { editId: pin.id })
      }
      root.append(button)
      return { ...pin, button }
    })
    if (pins.length)
      observer.observe(document.documentElement, {
        subtree: true,
        childList: true,
        attributes: true,
        characterData: true,
      })
    missing = null
    position()
    for (const pin of data.flash || []) {
      const r = resolve(pin)
      if (!r) continue
      const box = document.createElement('div')
      box.className = 'mark'
      root.append(box)
      mark(r, box)
      box.animate([{ opacity: 1 }, { opacity: 1, offset: 0.4 }, { opacity: 0 }], { duration: 1400 }).onfinish = () =>
        box.remove()
    }
  })
  const targetAt = (e) => {
    const el = document.elementFromPoint(e.clientX, e.clientY)
    if (!el || el === overlay || el === document.documentElement || el === document.body) return
    return el.closest('button,a,[role="button"]') || el
  }
  const box = (e) => ({
    x: Math.min(drag.x, e.clientX),
    y: Math.min(drag.y, e.clientY),
    width: Math.abs(drag.x - e.clientX),
    height: Math.abs(drag.y - e.clientY),
  })
  const listen = (type, fn) =>
    window.addEventListener(
      type,
      (event) => {
        if (!mode || !event.isTrusted || event.composedPath().includes(overlay)) return
        event.preventDefault()
        event.stopImmediatePropagation()
        if (!pending) fn?.(event)
      },
      true,
    )
  listen('pointerdown', (e) => {
    if (e.button !== 0) return
    drag = { x: e.clientX, y: e.clientY }
    document.documentElement.setPointerCapture(e.pointerId)
  })
  listen('pointermove', (e) => {
    if (drag) return mark(box(e))
    const el = targetAt(e)
    if (el) mark(bounds(el))
    else highlight.hidden = true
  })
  listen('pointerup', (e) => {
    if (!drag) return
    const r = box(e)
    drag = null
    if (Math.max(r.width, r.height) >= 6) return select(r, {})
    const el = targetAt(e)
    if (el) select(bounds(el), { element: describe(el), xPercent: (100 * e.clientX) / innerWidth })
  })
  listen('pointercancel', clear)
  for (const type of ['click', 'dblclick', 'auxclick', 'contextmenu', 'mousedown', 'mouseup', 'dragstart']) listen(type)
  window.addEventListener(
    'keydown',
    (e) => {
      if (!mode || !e.isTrusted || e.key !== 'Escape') return
      e.preventDefault()
      e.stopImmediatePropagation()
      clear()
      emit({ type: 'exit' })
    },
    true,
  )
  const changed = () => {
    if (!pending) highlight.hidden = true
    if (pins.length) schedule()
  }
  window.addEventListener('scroll', changed, true)
  window.addEventListener('resize', changed)
})()
