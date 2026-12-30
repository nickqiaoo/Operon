import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { UI_GUIDE_EXAMPLES } from '@shared/ui-guide'
import { UiBlock } from './ui-block'

const render = (code: string) => renderToStaticMarkup(<UiBlock code={code} />)
const diagram = UI_GUIDE_EXAMPLES.diagram[0]
const data = UI_GUIDE_EXAMPLES.data.join('\n')

/** The class attribute of the element whose attributes include `marker`. */
const classOf = (html: string, marker: string) => {
  const start = html.indexOf('class="', html.indexOf(marker)) + 7
  return html.slice(start, html.indexOf('"', start))
}

describe('ui block in a reply', () => {
  it('renders only the readable default without a matching program, even for a pasted example', () => {
    const html = render(UI_GUIDE_EXAMPLES.interaction[0])
    expect(html).toContain('24 min')
    expect(html).not.toMatch(/<button|<input|onChange|useState|setRunners|Reset inputs/)
    expect(render('<button onClick="0:onClick">Send</button>')).not.toContain('<button')
  })

  it('draws building blocks, not their source', () => {
    const html = render(diagram)
    expect(html).toContain('data-ui-block')
    expect(html).toContain('data-ui-dropped="0"')
    for (const text of ['Node A', 'Cluster Controller', 'Raft · versioned state', 'Takes over the partitions'])
      expect(html).toContain(text)
    expect(html).not.toMatch(/&lt;(box|title|link)\b/)
  })

  it('marks each linked box so the link layer can find it', () => {
    const html = render(diagram)
    for (const id of ['a', 'b', 'c', 'ctl', 'meta', 'worker']) expect(html).toContain(`data-ui-id="${id}"`)
  })

  it('colors a state with status tokens and a group with its tone', () => {
    const html = render(diagram)
    expect(classOf(html, 'data-ui-id="c"')).toContain('border-status-error/30')
    expect(html).toMatch(/text-status-error[^"]*">Dead</)
    expect(html).toMatch(/text-status-ok[^"]*">Alive</)
    expect(classOf(html, 'data-ui-id="meta"')).toContain('bg-brand/8')
  })

  it('rounds the outermost frame as a card and frames inside it a size down', () => {
    const html = render(diagram)
    expect(classOf(html, 'data-ui-id="ctl"')).toContain('rounded-xl')
    expect(classOf(html, 'data-ui-id="a"')).toContain('rounded-lg')
  })

  it('leaves room for lines between layers and under a row linked within itself', () => {
    const html = render(diagram)
    // Labeled links cross both gaps: 60px minus the two 12px gaps around the spacer.
    expect(html.match(/aria-hidden="true" style="height:36px"/g)).toHaveLength(2)
    // meta ↔ worker runs beneath their row, with a label.
    expect(html).toContain('padding-bottom:46px')
  })

  it('keeps a row of linked boxes in its columns on a phone, but folds a plain one', () => {
    const html = render(diagram)
    expect(html).toContain('--ui-cols:3;--ui-cols-narrow:3')
    expect(html).toContain('--ui-cols:2;--ui-cols-narrow:2')
    expect(render('<row columns="3"><box border><text>A</text></box><box border><text>B</text></box></row>')).toContain(
      '--ui-cols-narrow:1',
    )
  })

  it('draws no empty frame for a box that has just opened', () => {
    expect(render('<box border tone="blue">')).toBe('')
    const html = render('<box border><title>A</title></box>\n<box border tone="green">\n<title>')
    expect(html.match(/rounded-xl/g)).toHaveLength(1)
  })

  it('shows text as it streams in, and pieces only once their tags complete', () => {
    const upTo = (marker: string) => diagram.slice(0, diagram.indexOf(marker) + marker.length)
    expect(render(upTo('<title>Node A</title><text status="ok">Ali'))).toContain('>Ali<')
    const halfway = render(upTo('<box id="b" border tone="bl'))
    expect(halfway).toContain('Node A')
    expect(halfway).not.toContain('data-ui-id="b"')
  })

  it('renders every prefix without throwing or leaking tag source', () => {
    const source = `${diagram}\n${data}`
    for (let end = 0; end <= source.length; end += 3) {
      expect(render(source.slice(0, end))).not.toMatch(/&lt;(box|title|text|link|bar|point|option|step)\b/)
    }
  })

  it('uses no enter animation, which would replay each time the markdown slot re-parents the block', () => {
    const html = render(`${diagram}\n${UI_GUIDE_EXAMPLES.core[0]}`)
    expect(html).not.toMatch(/animate-in|fade-in/)
  })

  it('draws every data block', () => {
    const html = render(data)
    expect(html).toContain('data-ui-dropped="0"')
    for (const text of [
      'Requests',
      '1.2M',
      'Latency by region',
      '>EU<',
      'Traffic',
      'Recommended',
      'Harder to cache',
      'Clean up',
    ]) {
      expect(html).toContain(text)
    }
  })

  it('gives a row its declared columns before the cards arrive', () => {
    expect(render('<row columns="3">\n<metric label="A" value="1"/>\n')).toContain('--ui-cols:3')
  })

  it('fixes each point at its declared slot before later points arrive', () => {
    const upTo = data.slice(0, data.indexOf('<point label="Tue"'))
    expect(render(upTo)).toContain('left:0%')
    expect(render(data)).toContain('left:33.3')
  })

  it('drops a tone the catalog does not know', () => {
    const html = render('<metric label="A" value="1" tone="#ff0000"/>\n```')
    expect(html).toContain('data-ui-dropped="1"')
    expect(html).not.toContain('ff0000')
  })

  it('does not run or echo what the catalog refuses', () => {
    const html = render(
      '<metric label="A" value="1"/>\n<script>alert(1)</script>\n<img src="https://x.test/a.png"/>\n```',
    )
    expect(html).toContain('>A<')
    expect(html).not.toContain('<script')
    expect(html).not.toContain('x.test')
  })

  it('shows the old blocks as source, since nothing in them is drawn any more', () => {
    const html = render('<flow>\n<node id="a" label="A"/>\n</flow>')
    expect(html).toContain('<pre')
    expect(html).not.toContain('data-ui-block')
  })
})
