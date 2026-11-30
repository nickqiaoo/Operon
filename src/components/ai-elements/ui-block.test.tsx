import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { UiBlock } from './ui-block'

const reply = [
  '<bar-chart title="Latency" max="100" unit="ms">',
  '<bar label="US" value="42"/>',
  '<bar label="EU" value="58"/>',
  '</bar-chart>',
  '<flow>',
  '<node id="a" label="Client"/>',
  '<node id="b" label="Gateway" after="a"/>',
  '</flow>',
].join('\n')

const render = (code: string) => renderToStaticMarkup(<UiBlock code={code} />)

describe('ui block in a reply', () => {
  it('draws the components, not the source', () => {
    const html = render(reply)
    expect(html).toContain('data-ui-block')
    expect(html).toContain('Gateway')
    expect(html).not.toContain('bar-chart')
  })

  it('shows pieces only as their tags complete', () => {
    const upTo = (marker: string) => reply.slice(0, reply.indexOf(marker) + marker.length)
    const halfway = render(upTo('<bar label="EU" val'))
    expect(halfway).toContain('data-ui-block')
    expect(halfway).toContain('>US<')
    expect(halfway).not.toContain('>EU<')
    expect(render(upTo('<bar label="EU" value="58"/>'))).toContain('>EU<')
  })

  it('renders every prefix without throwing or leaking tag source', () => {
    for (let end = 0; end <= reply.length; end += 3) {
      expect(render(reply.slice(0, end))).not.toContain('&lt;bar label')
    }
  })

  it('gives a row its declared columns before the cards arrive', () => {
    const html = render('<row columns="3">\n<metric label="A" value="1"/>\n')
    expect(html).toContain('--ui-cols:3')
  })

  it('splits a flow node label into a bold name and a plain description', () => {
    const html = render(String.raw`<flow><node id="task" icon="file" label="新建任务\n写问题，可附图"/></flow>`)
    expect(html).toMatch(/font-semibold[^"]*">新建任务<\/span>/)
    expect(html).toMatch(/text-muted-foreground">写问题，可附图<\/span>/)
    expect(html).not.toContain(String.raw`\n`)
  })

  it('fills untoned tiles instead of drawing them white, and left-aligns item lists', () => {
    const html = render([
      '<stages>',
      '<group title="Before">',
      '<stage title="Partition A" desc="PK = USER#001" items="CONV#001,CONV#002"/>',
      '</group>',
      '<group title="After" columns="2">',
      '<stage title="Partition B" items="CONV#003" tone="green"/>',
      '<stage title="Leaf"/>',
      '</group>',
      '</stages>',
    ].join('\n'))
    expect(html).not.toContain('bg-popover')
    expect(html).toContain('bg-muted/70')
    expect(html).toContain('text-left')
    expect(html).toMatch(/bg-chart-3\/8[^"]*">CONV#003</)
  })

  const allBlocks = [
    '<stages title="Arch">',
    '<stage icon="user" title="Browser" desc="Sends it" tags="HTTP/2,TLS"/>',
    '<group title="Backend" columns="2" note="Shared">',
    '<stage icon="server" title="API"/>',
    '<stage icon="database" title="Store"/>',
    '</group>',
    '</stages>',
    '<compare columns="2">',
    '<option title="REST" badge="Recommended">',
    '<pro text="Cacheable"/>',
    '<con text="Over-fetches"/>',
    '</option>',
    '</compare>',
    '<timeline>',
    '<step title="Migrate" time="Mon" status="done"/>',
    '<step title="Release"/>',
    '</timeline>',
    '<line-chart title="Traffic" max="100" points="3" unit="%">',
    '<point label="Mon" value="50"/>',
    '<point label="Tue" value="80"/>',
    '</line-chart>',
  ].join('\n')

  it('draws every block type', () => {
    const html = render(allBlocks)
    expect(html).toContain('data-ui-dropped="0"')
    for (const text of ['Browser', 'HTTP/2', 'Backend', 'Shared', 'Store', 'Recommended', 'Cacheable', 'Over-fetches', 'Migrate', 'Release', 'Traffic', '>Tue<', '80%']) {
      expect(html).toContain(text)
    }
  })

  it('fixes each point at its declared slot before later points arrive', () => {
    const upTo = allBlocks.slice(0, allBlocks.indexOf('<point label="Tue"'))
    const html = render(upTo)
    expect(html).toContain('left:0%')
    expect(html).not.toContain('>Tue<')
    expect(render(allBlocks)).toContain('left:50%')
  })

  it('renders every prefix of every block without leaking tag source', () => {
    for (let end = 0; end <= allBlocks.length; end += 2) {
      expect(render(allBlocks.slice(0, end))).not.toMatch(/&lt;(stage|option|step|point)\b/)
    }
  })

  it('draws labelled arrows, item lists and tones from theme tokens', () => {
    const html = render([
      '<stages note="Either server runs the loop">',
      '<stage icon="user" title="Client"/>',
      '<arrow label="HTTP / SSE" dir="both"/>',
      '<group title="LB" columns="2">',
      '<stage title="Server A" items="Scheduler,Agent loop" tone="blue"/>',
      '</group>',
      '<stage title="Postgres" tone="green"/>',
      '</stages>',
      '<flow>',
      '<node id="a" icon="code" label="metadata.externalAgent written on the child chat" tone="purple"/>',
      '</flow>',
      '<bar-chart max="10"><bar label="x" value="3" tone="amber"/></bar-chart>',
    ].join('\n'))
    expect(html).toContain('data-ui-dropped="0"')
    for (const text of ['HTTP / SSE', '>Scheduler<', '>Agent loop<', 'Either server runs the loop', 'bg-chart-1/8', 'bg-chart-3/8', 'bg-brand/8', 'bg-chart-4']) {
      expect(html).toContain(text)
    }
    // Long labels wrap to two lines instead of being cut to one.
    expect(html).toContain('line-clamp-2')
    // The labelled arrow replaces the implied one: one arrow before the group, one after.
    expect(html.match(/lucide-arrow-(down|up-down)/g)).toHaveLength(2)
  })

  it('lets the author choose alignment, nearest setting winning', () => {
    const html = render([
      '<stages align="start">',
      '<stage title="Leaf left"/>',
      '<group title="G" align="center">',
      '<stage title="List centered" items="a,b"/>',
      '<stage title="Own choice" align="start"/>',
      '</group>',
      '</stages>',
    ].join('\n'))
    expect(html).toContain('data-ui-dropped="0"')
    const classOf = (title: string) => {
      const at = html.indexOf(`>${title}<`)
      const start = html.lastIndexOf('rounded-lg border', at)
      return html.slice(start, html.indexOf('"', start))
    }
    expect(classOf('Leaf left')).toContain('text-left')
    expect(classOf('List centered')).toContain('text-center')
    expect(classOf('Own choice')).toContain('text-left')
  })

  it('drops an alignment the catalog does not know', () => {
    expect(render('<stages><stage title="A" align="right"/></stages>')).toContain('data-ui-dropped="1"')
  })

  it('drops a tone the catalog does not know', () => {
    const html = render('<metric label="A" value="1" tone="#ff0000"/>\n```')
    expect(html).toContain('data-ui-dropped="1"')
    expect(html).not.toContain('ff0000')
  })

  it('does not run or echo what the catalog refuses', () => {
    const html = render('<metric label="A" value="1"/>\n<script>alert(1)</script>\n<img src="https://x.test/a.png"/>\n```')
    expect(html).toContain('>A<')
    expect(html).toContain('data-ui-dropped="2"')
    expect(html).not.toContain('<script')
    expect(html).not.toContain('x.test')
  })
})
