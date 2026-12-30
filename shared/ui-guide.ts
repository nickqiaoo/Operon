/**
 * The model's manual for ```ui blocks, served by the `ui_guide` tool
 * (server/src/routes/visual-mcp.ts) instead of sitting in every prompt: the
 * standing prompt only says the block exists and to read this first.
 *
 * The catalog that enforces it is src/lib/ui-block/catalog.ts; every example
 * here is checked against it in src/lib/ui-block/ui-guide.test.ts.
 */

export const UI_GUIDE_TOOL_NAME = 'ui_guide'

export const UI_GUIDE_TOPICS = ['core', 'diagram', 'data', 'interaction'] as const
export type UiGuideTopic = (typeof UI_GUIDE_TOPICS)[number]

/** Keep in step with UI_ICONS in src/lib/ui-block/catalog.ts. */
const ICON_NAMES =
  'alert, bell, box, check, clock, cloud, code, cpu, database, file, folder, git, globe, key, layers, layout, lock, mail, message, network, package, play, refresh, search, server, settings, shield, smartphone, terminal, user, users, workflow, x, zap'

const FENCE = '```'

export const UI_GUIDE_EXAMPLES: Record<UiGuideTopic, string[]> = {
  core: [
    `<box border padding="4" gap="2">
  <title size="md"><icon name="server"/>Gateway</title>
  <text>Routes every request to a worker</text>
  <row columns="3" gap="2">
    <box tone="blue" padding="2"><text size="sm">Auth</text></box>
    <box tone="blue" padding="2"><text size="sm">Rate limit</text></box>
    <box status="error" padding="2"><text size="sm" status="error">Cache down</text></box>
  </row>
  <row fit><badge tone="green">HTTP/2</badge><badge>TLS 1.3</badge></row>
</box>`,
  ],
  diagram: [
    `<box border tone="blue" padding="3">
  <row columns="3" gap="3">
    <box id="a" border tone="blue" align="center"><title>Node A</title><text status="ok">Alive</text></box>
    <box id="b" border tone="blue" align="center"><title>Node B</title><text status="ok">Alive</text></box>
    <box id="c" border status="error" align="center"><title>Node C</title><text status="error">Dead</text></box>
  </row>
</box>
<box id="ctl" border tone="blue" padding="4" align="center">
  <title size="md">Cluster Controller</title>
  <text>Detects the failure and computes a new placement</text>
  <text size="sm" muted>Scheduler / Reconciliation</text>
</box>
<row columns="2" gap="4">
  <box id="meta" border tone="purple" padding="4" align="center"><title>Metadata Server</title><text size="sm" muted>Raft · versioned state</text></box>
  <box id="worker" border tone="green" padding="4" align="center"><title>Node B</title><text size="sm" muted>Takes over the partitions</text></box>
</row>
<link from="a" to="ctl" dashed label="① health"/>
<link from="b" to="ctl" dashed/>
<link from="c" to="ctl" dashed/>
<link from="ctl" to="meta" tone="purple" label="② CAS"/>
<link from="ctl" to="worker" tone="green" label="③ RPC"/>
<link from="meta" to="worker" dashed dir="none" label="④ version check"/>`,
  ],
  data: [
    `<row columns="3">
  <metric label="Requests" value="1.2M" hint="last 7 days"/>
  <metric label="Errors" value="0.4%" tone="orange"/>
  <metric label="p95" value="182ms"/>
</row>
<bar-chart title="Latency by region" max="100" unit="ms">
  <bar label="US" value="42"/>
  <bar label="EU" value="58"/>
</bar-chart>
<line-chart title="Traffic" min="0" max="100" points="4" unit="%">
  <point label="Mon" value="42"/>
  <point label="Tue" value="55"/>
  <point label="Wed" value="61"/>
  <point label="Thu" value="48"/>
</line-chart>`,
    `<compare title="Options" columns="2">
  <option title="REST" summary="Plain resources" badge="Recommended">
    <pro text="Easy to cache"/>
    <con text="Over-fetches"/>
  </option>
  <option title="GraphQL" summary="One endpoint, typed queries">
    <pro text="Clients pick fields"/>
    <con text="Harder to cache"/>
  </option>
</compare>
<timeline title="Rollout">
  <step title="Migrate" desc="Add the new column" time="Mon" status="done"/>
  <step title="Release" time="Tue" status="active"/>
  <step title="Clean up" time="Fri"/>
</timeline>`,
  ],
  interaction: [
    `<metric label="Build time" value="24 min" hint="24 tasks, 3 runners, cold cache"/>
---
const [runners, setRunners] = useState(3)
const [warm, setWarm] = useState(false)
const minutes = Math.ceil(24 / runners) * (warm ? 2 : 3)
---
<box border gap="2">
  <slider label="Runners" min={1} max={12} value={runners} onChange={setRunners}/>
  <checkbox label="Use warm cache" checked={warm} onChange={setWarm}/>
  <metric label="Build time" value={minutes + " min"}/>
  <button onClick={() => { setRunners(3); setWarm(false) }}>Reset inputs</button>
</box>`,
  ],
}

const example = (source: string) => `${FENCE}ui\n${source}\n${FENCE}`

const CORE = `# ui blocks: building blocks

A fenced code block with the language \`ui\` is drawn in the reply piece by piece as you write it. You lay it out from building blocks; there is no CSS, and anything not listed here is dropped.

Markup: one tag per line for containers, attributes quoted, text between tags (\`<title>Gateway</title>\`). A bare attribute is true (\`<box border>\`). Write the visible text in the language of your reply; tag and attribute names and their fixed values stay as written.

## Building blocks

- \`col gap align\`: children top to bottom. The block itself is a col (gap 3).
- \`row columns gap align\`: children side by side in equal columns. State \`columns\` (1-4) first, so the first child already has its final width. On a phone a row folds into a column, unless it holds a box with a link.
- \`row fit\`: children at their own width, wrapping. For badges and short tags.
- \`box id padding gap border tone status align\`: a container; children stack (gap 1). Unframed by default: \`border\` draws an outline, \`tone\` or \`status\` tints it (with \`border\`, the outline takes that color too). \`id\` lets a \`link\` reach it. Framed boxes get padding 3 unless you set one.
- \`title size\`: a bold line, \`size\` sm (default, 14px), md (16px) or lg (18px). An \`icon\` inside it sits before the text.
- \`text size weight muted mono\`: a line of text, \`size\` md (default, 14px) or sm (12px), \`weight\` normal or medium, \`muted\` for secondary detail.
- \`badge\`: a small pill for a short status or category.
- \`icon name\`: one of ${ICON_NAMES}.
- \`divider\`: a thin horizontal rule.
- \`link from to label tone dashed dir\`: a line between two boxes by \`id\`. See the \`diagram\` guide before using it.

\`title\`, \`text\`, \`badge\`, \`icon\` and \`link\` take \`tone\` and \`status\` too.

## Values

- \`gap\` and \`padding\`: steps 0-6 = 0, 4, 8, 12, 16, 24, 32px.
- \`align\`: start, center or end, for the children and their text.
- \`tone\` is a category: blue, green, amber, orange, pink, purple, gray. Give every part of one kind the same tone (all services blue, all stores green), use two or three per block, and leave the rest plain.
- \`status\` is a state: ok, warn, error, info. Use it only for something's state (alive, failed, pending), never to decorate.

## Layout

- Start from the reader's question and draw only what answers it; the explanation stays in your reply, not in the block.
- Frame a box only when it is a thing or a group; plain text needs no box. At most three framed boxes deep.
- In a node, the first line names it (\`title\`), the second says what it does (\`text\`), an optional third gives the technical detail (\`text size="sm" muted\`).
- Keep labels short: a node title under about 24 characters, a text line under about 60.
- No heading that repeats your reply. At most one \`title size="lg"\` per block.

${example(UI_GUIDE_EXAMPLES.core[0])}

Read the \`interaction\` guide for local controls (slider, checkbox, button) and calculations. Read the \`data\` guide for charts, key numbers, comparisons and timelines. For architecture, flows and lines between parts, read the \`diagram\` guide.`

const DIAGRAM = `# ui blocks: diagrams

Lay the parts out with building blocks first, then add \`link\`s between boxes that have an \`id\`. Links never move a box: the layout decides where things sit, and the lines are drawn over it.

## Layout for lines

- Put each layer of the system in its own child of the block (a box, or a row of boxes), top to bottom in the order things happen. The space between two layers grows by itself when a link crosses it.
- Link only boxes in adjacent layers, or two boxes in the same row. A line to a layer further down is drawn straight through the layer in between.
- A group is a framed, toned box around a row of boxes; give the boxes in it the group's tone.
- Up to four boxes in a row. More than that, split them into groups.

## How a link is drawn

- One box above the other: a vertical line, straight where they overlap, otherwise with one bend in the gap.
- Several links into one box merge into a bus above it; put the shared label on the first of them only.
- Two boxes in the same row: a U under both, with its label below it.
- \`label\`: up to about 16 characters, a numbered step reads well ("① health", "② CAS"). \`dashed\` for a weaker or periodic relation, \`tone\` when the line belongs to a category, \`dir\` forward (default), back, both or none.
- Write each link after both of its boxes; until both have appeared it is not drawn.

${example(UI_GUIDE_EXAMPLES.diagram[0])}`

const DATA = `# ui blocks: data

Ready-made blocks for common shapes. They sit anywhere a building block can, e.g. metrics inside a row.

- \`metric label value hint tone\`: one key number. Put two to four in a \`row columns="N"\`.
- \`bar-chart title max unit tone\` with \`bar label value tone\`: values across categories. Always give \`max\`, at least the largest value.
- \`line-chart title min max points unit tone\` with \`point label value\`: values over time. Always give \`max\` and \`points\` (2-60, how many it will hold), so each point lands in its final slot.
- \`compare title columns\` with \`option title summary badge\` holding \`pro text\` and \`con text\`: options the reader must choose between.
- \`timeline title\` with \`step title desc time status\`: ordered steps; \`status\` done, active, pending or failed.

These take their text in attributes, not between tags.

${example(UI_GUIDE_EXAMPLES.data[0])}

${example(UI_GUIDE_EXAMPLES.data[1])}`

const INTERACTION = `# ui blocks with local controls

Use one top-level \`ui\` fence for a small calculator, filter or checklist. A reader can use the first control while you finish writing. Keep ordinary diagrams and static values as plain components.

1. Start with a short, useful default result in plain components. It stays readable while the controls load or if they cannot run.
2. Write \`---\` alone on a line. Declare all state once at the top with \`const [value, setValue] = useState(initial)\`. Use numbers, booleans or short strings. Compute derived values here on each render.
3. Write \`---\` alone again. Write the complete interactive view as JSX using only the catalog. Start with the controls. Use braces for expressions and callbacks. Use quoted strings for literal attributes. Omit imports, exports, a surrounding function and return.

- \`slider label min max step value onChange\` sends a number. Keep value in range. The default step is 1.
- \`checkbox label checked onChange\` sends a boolean.
- \`button onClick\` takes a local callback and a short text label between its tags. All controls accept \`disabled\`.

Inputs stay on the reader's device. No action, submission, tools, network, storage, timers, HTML, CSS or DOM. Never suggest a click can change external data or tell you the answer. Use an actual question when you need a reply.

${example(UI_GUIDE_EXAMPLES.interaction[0])}`

export const UI_GUIDES: Record<UiGuideTopic, string> = {
  core: CORE,
  diagram: DIAGRAM,
  data: DATA,
  interaction: INTERACTION,
}
