// Checks src/ against the ⚙ rules in DESIGN.md.
//
//   npm run check:design                 fail on violations that are not in the baseline
//   npm run check:design -- <file|dir>…  list every violation there, old ones included
//   npm run check:design -- --update     accept the current state as the new baseline
//
// A spot that breaks a rule on purpose says so on its line or the line above:
//   // design-ok C4: the shape of an app icon at any size
//
// The baseline holds a count per file and rule, so old code passes until it is
// touched and nothing new gets in. After cleaning a file up, run --update.
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const baselineFile = resolve(root, 'scripts/design-baseline.json')

const PROPER_NOUNS = new Set(
  (
    'Operon GitHub Linear Codex Claude Code OpenCode Copilot Antigravity Grok Kimi Qoder Cursor Slack Telegram Tailscale ' +
    'Cloudflare Chrome Finder Google Apple OpenAI ChatGPT BotFather JavaScript Markdown Mermaid Word Figma Docker ' +
    'Computer Browser Use App Creator Apps Plugins Canvas Workflows Artifacts Review Mac Windows Linux Safari Broker Network Spec'
  ).split(' '),
)
const SMALL_WORDS = new Set([
  'a',
  'an',
  'the',
  'to',
  'of',
  'in',
  'on',
  'for',
  'and',
  'or',
  'with',
  'from',
  'by',
  'at',
  'as',
  'is',
])

/** "Create Task" is title case; "Create task", "Install GitHub App" and "API key" are not. */
export function isTitleCase(message) {
  if (/[.!?{}]/.test(message)) return false
  const words = message.split(/\s+/).filter((word) => /^[A-Za-z]/.test(word))
  if (words.length < 2 || words.length > 5) return false
  const rest = words
    .slice(1)
    .map((word) => word.replace(/[^A-Za-z]/g, ''))
    .filter(
      (word) => word && !SMALL_WORDS.has(word.toLowerCase()) && !PROPER_NOUNS.has(word) && word !== word.toUpperCase(),
    )
  return rest.length > 0 && rest.every((word) => /^[A-Z][a-z]+$/.test(word))
}

const MESSAGE = /defaultMessage\s*[=:]\s*\{?\s*(["'`])((?:\\.|(?!\1).)*)\1/g
const messages = (test) => (text) =>
  [...text.matchAll(MESSAGE)].filter((match) => test(match[2])).map((match) => [match.index, match[2]])
const classes = (pattern) => (text) => [...text.matchAll(pattern)].map((match) => [match.index, match[0]])

// A class starts after whitespace, a quote, or one of its variants (`hover:`).
const VARIANTS = String.raw`(?<=[\s"'\x60])(?:[a-z0-9@&_*>\[\]=():./-]+:)*!?`

const RULES = [
  [
    'T2',
    'font size outside the scale',
    (text) =>
      classes(new RegExp(VARIANTS + String.raw`text-\[(?!(?:10|11|13)px\])[0-9.]+px\]`, 'g'))(text).filter(
        ([, value]) => !value.startsWith('phone:'),
      ),
  ],
  [
    'T3',
    'text too faint to read (≤ /60)',
    classes(new RegExp(VARIANTS + String.raw`text-muted-foreground\/(?:[1-5]?[0-9]|60)(?![0-9])`, 'g')),
  ],
  [
    'C1',
    'gray palette instead of a token',
    classes(
      new RegExp(
        VARIANTS + String.raw`(?:bg|text|border|ring|fill|stroke)-(?:gray|zinc|slate|neutral|stone)-[0-9]+`,
        'g',
      ),
    ),
  ],
  [
    'C1',
    'scrim written by hand, use bg-scrim',
    classes(new RegExp(VARIANTS + String.raw`bg-black\/(?:[2-9][0-9])`, 'g')),
  ],
  [
    'C2',
    'border outside the three steps',
    (text) =>
      classes(
        new RegExp(
          VARIANTS + String.raw`border(?:-[trblxy])?-(?:input|sidebar-border|border(?:\/[0-9]+)?)(?![\w/-])`,
          'g',
        ),
      )(text).filter(([, value]) => {
        if (/(?:input|sidebar-border)$/.test(value)) return true
        const step = value.match(/\/([0-9]+)$/)?.[1]
        if (/hover|focus|active|data-\[/.test(value)) return false
        return step === undefined || !['35', '40', '50', '60'].includes(step)
      }),
  ],
  [
    'C3',
    'shadow that is not a token',
    classes(new RegExp(VARIANTS + String.raw`shadow-(?:sm|md|lg|xl|2xl)(?![\w-])`, 'g')),
  ],
  ['C3', 'literal shadow', classes(new RegExp(VARIANTS + String.raw`shadow-\[(?!inset|color)`, 'g'))],
  [
    'C4',
    'radius outside the scale',
    classes(
      new RegExp(VARIANTS + String.raw`rounded(?:-[a-z]{1,2})?-(?:sm|2xl|3xl|\[(?!inherit)[^\]]+\])(?![\w-])`, 'g'),
    ),
  ],
  [
    'C5',
    'hover that fades the fill',
    classes(
      new RegExp(
        VARIANTS + String.raw`(?<=(?:hover|active):)bg-(?:secondary|accent|muted|background|popover)\/[0-9]+`,
        'g',
      ),
    ),
  ],
  ['K5', 'native dialog', classes(/\bwindow\.(?:confirm|alert|prompt)\(|(?<=[\s{(;])alert\(/g)],
  [
    'X1',
    'click handler on a plain element',
    (text) =>
      [...text.matchAll(/<(div|span|li|tr|td|p)\b(?:[^<>]|=>|<(?![a-zA-Z/]))*?\bonClick=/g)]
        .filter((match) => {
          const tag = text.slice(match.index, match.index + 1200).split(/\n\s*>/)[0]
          return !/\brole=|onKeyDown=|stopPropagation|\.\.\.(?:attributes|listeners)/.test(tag)
        })
        .map((match) => [match.index, `<${match[1]} onClick>`]),
  ],
  ['X7', 'transition-all', classes(new RegExp(VARIANTS + String.raw`transition-all(?![\w-])`, 'g'))],
  ['W1', 'title case label', messages(isTitleCase)],
  ['W2', 'three dots instead of …', messages((message) => message.includes('...'))],
]

// Drawn to another rule on purpose: see the exceptions in CLAUDE.md.
const EXCEPTIONS = [
  // The phone has its own type scale (15 / 17px, as iOS).
  ['T2', /^src\/components\/(?:mobile|web)\//],
  ['C1', /^src\/components\/terminal\//],
  ['C4', /^src\/components\/mobile\/DetentSheet\.tsx$/],
]

function sourceFiles(paths) {
  const out = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '--', ...paths], {
    cwd: root,
    encoding: 'utf8',
  })
  return [...new Set(out.split('\n'))].filter(
    (file) => /^src\/.*\.tsx?$/.test(file) && !/\.(?:test|spec|d)\.tsx?$/.test(file) && existsSync(resolve(root, file)),
  )
}

export function check(file, text) {
  // Blank comments out, keeping offsets, so an example in a comment is not a violation.
  const code = text
    .replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, ' '))
    .replace(/^[ \t]*\/\/.*$/gm, (comment) => ' '.repeat(comment.length))
  const lines = text.split('\n')
  const allowed = ({ rule, line }) =>
    [lines[line - 1], lines[line - 2]].some((near) => near?.match(/design-ok ([A-Z][0-9]+): \S/)?.[1] === rule)
  return RULES.flatMap(([rule, title, find]) =>
    EXCEPTIONS.some(([id, path]) => id === rule && path.test(file))
      ? []
      : find(code).map(([index, value]) => ({
          file,
          rule,
          title,
          value,
          line: code.slice(0, index).split('\n').length,
        })),
  ).filter((item) => !allowed(item))
}

function main() {
  const args = process.argv.slice(2)
  const update = args.includes('--update')
  const paths = args.filter((arg) => !arg.startsWith('--')).map((path) => relative(root, resolve(path)))
  const found = sourceFiles(paths.length > 0 ? paths : ['src']).flatMap((file) =>
    check(file, readFileSync(resolve(root, file), 'utf8')),
  )
  const print = (item) => console.log(`${item.file}:${item.line}  ${item.rule}  ${item.title}: ${item.value.trim()}`)

  const counts = {}
  for (const { file, rule } of found) {
    counts[file] ??= {}
    counts[file][rule] = (counts[file][rule] ?? 0) + 1
  }

  if (update) {
    if (paths.length > 0) throw new Error('--update always covers all of src; run it without paths')
    writeFileSync(baselineFile, JSON.stringify(counts, null, 1) + '\n')
    console.log(`Baseline updated: ${found.length} known violations in ${Object.keys(counts).length} files.`)
    return
  }
  if (paths.length > 0) {
    found.forEach(print)
    console.log(`${found.length} violations.`)
    return
  }

  const baseline = existsSync(baselineFile) ? JSON.parse(readFileSync(baselineFile, 'utf8')) : {}
  const fresh = found.filter(({ file, rule }) => counts[file][rule] > (baseline[file]?.[rule] ?? 0))
  const byRule = {}
  for (const { rule } of found) byRule[rule] = (byRule[rule] ?? 0) + 1
  console.log(
    `Known and new, by rule: ${Object.entries(byRule)
      .map(([rule, count]) => `${rule} ${count}`)
      .join(', ')}`,
  )
  if (fresh.length === 0) {
    console.log('No new violations of DESIGN.md.')
    return
  }
  console.log('\nThese files break a rule more often than before (every match of that rule is listed):')
  fresh.forEach(print)
  process.exitCode = 1
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main()
