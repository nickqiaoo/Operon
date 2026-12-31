// @vitest-environment node
import fs from 'node:fs'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { CHROME, openRealChrome, type RealChrome } from './real-chrome.ts'

/**
 * `tab.ax` against a real Chrome: whether a number leads to its element, and
 * whether what was done there arrived. Neither can be told from the frames sent.
 */

const FORM = `<!doctype html><title>Form</title>
<label>Email <input id=email type=email value="old@x.com"></label>
<label>Notes <textarea id=notes></textarea></label>
<label>Password <input type=password value=hunter2></label>
<select id=color aria-label=Color><option value=r>Red<option value=b>Blue</select>
<input id=vol type=range aria-label=Volume min=0 max=10 value=5>
<label><input id=agree type=checkbox style="position:absolute;opacity:0;width:0;height:0"> I agree</label>
<div id=editor contenteditable role=textbox aria-label=Editor><p>one two</p><p>three two</p></div>
<button disabled>Send</button>
<div id=list style="height:60px;overflow:auto" tabindex=0><button>First</button><div style="height:900px"></div><button onclick="document.title='last'">Last</button></div>`

const PAGES: Record<string, string> = {
  '/form': FORM,
  '/pointer': `<!doctype html><title>Pointer</title>
<button id=under onclick="document.title='under'">Under</button>
<div id=cover role=dialog aria-label=Cookies style="position:fixed;inset:0;background:#fff8"><button onclick="document.getElementById('cover').remove()">Accept</button></div>
<div id=host></div><div id=menu onmouseenter="this.textContent='Menu open'" style="width:100px">Menu</div>
<div id=box style="position:absolute;left:300px;top:300px;width:200px;height:100px;background:#ccc"></div>
<script>
const root=document.getElementById('host').attachShadow({mode:'closed'});
root.innerHTML='<button>In shadow</button>';root.firstChild.onclick=(e)=>{document.title='shadow '+e.shiftKey+' '+e.detail};
const box=document.getElementById('box');window.drag=[];for(const t of ['mousedown','mouseup'])box.addEventListener(t,(e)=>drag.push(t+' '+e.clientX+','+e.clientY));
</script>`,
  '/dialogs': `<!doctype html><title>Dialogs</title><button onclick="document.title=String(confirm('Sure?'))">Ask</button>`,
  '/links': `<!doctype html><title>Links</title><a href="/form">To the form</a>`,
}

const outer = (inner: string) => `<!doctype html><title>Frames</title><p style="height:1500px">Above</p>
<iframe title=outer src="${inner}" width=500 height=300></iframe>`
const nested = (inner: string) =>
  `<!doctype html><p>Middle</p><iframe title=inner src="${inner}" width=300 height=120></iframe>`
const INNER = `<!doctype html><button onclick="this.textContent='Pressed'">Deep</button><input aria-label=Field>`

describe.runIf(fs.existsSync(CHROME))('tab.ax in a real Chrome', () => {
  let chrome: RealChrome
  let state = ''

  const read = async () => (state = await chrome.tab.ax.get('state', { disableDiffing: true }))
  const open = async (path: string) => {
    await chrome.tab.goto(chrome.origin + path)
    await read()
  }
  /** The number of the row matching this, in the latest whole reading. */
  const row = (pattern: RegExp): number => {
    const line = state
      .split('\n')
      .slice(1)
      .find((candidate) => pattern.test(candidate))
    if (line == null) throw new Error(`no row ${pattern} in\n${state}`)
    return Number(/\d+/u.exec(line)![0])
  }

  beforeAll(async () => {
    chrome = await openRealChrome((path, { origin, otherOrigin }) => {
      if (path === '/frames') return outer(`${otherOrigin}/middle`)
      if (path === '/middle') return nested(`${origin}/inner`)
      if (path === '/inner') return INNER
      return PAGES[path] ?? ''
    })
  }, 60_000)
  afterAll(async () => await chrome?.close())

  describe('a form', () => {
    beforeEach(async () => await open('/form'))

    it('takes values, and shows only what became of them', async () => {
      await chrome.tab.ax.setValue(row(/Email/), 'new@x.com')
      await chrome.tab.ax.setValue(row(/Color/), 'Blue')
      await chrome.tab.ax.setValue(row(/Volume/), '8')
      expect(await chrome.evaluate('[email.value, color.value, vol.value]')).toEqual(['new@x.com', 'b', '8'])
      expect(await chrome.tab.ax.get()).toMatch(/new@x\.com/)
    })

    it('types at the cursor, and presses Return only when told to', async () => {
      await chrome.tab.ax.typeText(row(/Notes/), 'a\nb é你')
      await chrome.tab.ax.pressKey(null, 'super+a')
      await chrome.tab.ax.pressKey(null, 'super+c')
      await chrome.tab.ax.pressKey(null, 'End')
      await chrome.tab.ax.pressKey(null, 'super+v')
      expect(await chrome.evaluate('notes.value')).toBe('a\nb é你a\nb é你')
    })

    it('never shows a password', () => {
      expect(state).toContain('<redacted>')
      expect(state).not.toContain('hunter2')
    })

    it('reaches a checkbox that is hidden behind its label', async () => {
      await chrome.tab.ax.click(row(/checkbox/))
      expect(await chrome.evaluate('agree.checked')).toBe(true)
    })

    it('selects one of two equal words, and pastes formatted text over it', async () => {
      const editor = row(/Editor/)
      await expect(chrome.tab.ax.selectText(editor, 'two')).rejects.toThrow(/2 times/)
      await chrome.tab.ax.selectText(editor, 'two', { prefix: 'three ' })
      await chrome.tab.ax.paste(null, '<b>four</b>', { format: 'html' })
      expect(await chrome.evaluate('editor.innerText')).toMatch(/one\stwo\s+three\sfour/)
      expect(await chrome.evaluate("editor.querySelector('b').textContent")).toBe('four')
    })

    it('scrolls an area to reach what is in it', async () => {
      await chrome.tab.ax.scroll(row(/First/), 'down', 1)
      expect(await chrome.evaluate('list.scrollTop')).toBeGreaterThan(0)
      await chrome.tab.ax.click(row(/Last/))
      expect(await chrome.evaluate('document.title')).toBe('last')
    })

    it('refuses a disabled button', async () => {
      await expect(chrome.tab.ax.click(row(/Send/))).rejects.toThrow(/disabled/)
    })
  })

  it('says what covers a button, and clicks it once that is gone', async () => {
    await open('/pointer')
    await expect(chrome.tab.ax.click(row(/Under/))).rejects.toThrow(/cover/i)
    expect(await chrome.evaluate('document.title')).toBe('Pointer')
    await chrome.tab.ax.click(row(/Accept/))
    await chrome.tab.ax.click(row(/Under/))
    expect(await chrome.evaluate('document.title')).toBe('under')
  })

  it('reaches into a closed shadow root, holds a key, hovers and drags', async () => {
    await open('/pointer')
    await chrome.tab.ax.click(row(/Accept/))
    await chrome.tab.ax.click(row(/In shadow/), { key: 'shift', clickCount: 2 })
    expect(await chrome.evaluate('document.title')).toBe('shadow true 2')
    await chrome.tab.ax.move(row(/Menu/))
    expect(await chrome.evaluate('menu.textContent')).toBe('Menu open')
    await chrome.tab.ax.drag([320, 320], [450, 380])
    expect(await chrome.evaluate('drag')).toEqual(['mousedown 320,320', 'mouseup 450,380'])
  })

  it('works in a frame of another site inside a frame of another site, below the fold', async () => {
    await chrome.tab.goto(chrome.origin + '/frames')
    // Each frame starts a process of its own, which takes seconds on a busy CI machine.
    // Not `expect.poll`: past its timeout it goes on reading, into the tests after this one.
    await vi.waitFor(async () => expect(await read()).toContain('button Deep'), { timeout: 20_000 })
    await chrome.tab.ax.click(row(/Deep/))
    await chrome.tab.ax.typeText(row(/Field/), 'hello')
    const after = await read()
    expect(after).toMatch(/button Pressed/)
    expect(after).toMatch(/Field, Value: hello/)
  }, 30_000)

  it('answers a dialog, which is all there is until then', async () => {
    await open('/dialogs')
    await chrome.tab.ax.click(row(/Ask/))
    await read()
    expect(state).toContain('Sure?')
    await chrome.tab.ax.click(row(/OK/))
    await read()
    expect(await chrome.evaluate('document.title')).toBe('true')
  })

  it('shows the next page after a link, and drops the numbers of the last', async () => {
    await open('/links')
    const link = row(/To the form/)
    await chrome.tab.ax.click(link)
    expect(await chrome.tab.ax.get()).toMatch(/Email/)
    await open('/links')
    await open('/form')
    await expect(chrome.tab.ax.click(9_999)).rejects.toThrow(/not in the latest/)
  })
})
