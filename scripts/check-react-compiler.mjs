/**
 * What React Compiler does not say while building:
 *
 * - Which components and hooks it leaves alone. It skips what it cannot prove safe,
 *   and those still need memo / useMemo / useCallback by hand. Known ones are in
 *   react-compiler-baseline.json; a new one fails.
 * - A dependency the function never uses: `useMemo(() => createStore(), [chatId])`
 *   to start over for each chat. The compiler goes by what the function reads, so
 *   it would never start over. Use the value inside, or a `key`. Always fails.
 *
 *   npm run check:compiler              what is new
 *   npm run check:compiler -- --all     every skipped one, by reason
 *   npm run check:compiler -- --update  accept the list as it is now
 */
import { parseAsync, transformFromAstAsync, traverse } from '@babel/core'
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const baselinePath = join(root, 'scripts/react-compiler-baseline.json')

const files = readdirSync(join(root, 'src'), { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile() && /\.tsx?$/.test(entry.name) && !/\.(test|d)\.tsx?$/.test(entry.name))
  .map((entry) => join(entry.parentPath, entry.name))
  .sort()

let compiled = 0
/** Dependencies listed and never read, in functions that are compiled. */
const unread = []
/** One per function: the first reason is the one to fix. */
const skipped = new Map()

/** The dependencies of each useMemo / useCallback that its function does not mention. */
function unreadDependencies(ast, code) {
  const found = []
  traverse(ast, {
    CallExpression(path) {
      const callee = path.node.callee
      if (!/^use(Memo|Callback)$/.test(callee.name ?? callee.property?.name ?? '')) return
      const [fn, deps] = path.get('arguments')
      if (!deps?.isArrayExpression() || !fn.isFunction()) return
      const read = new Set()
      fn.traverse({
        Identifier: ({ node }) => void read.add(node.name),
        JSXIdentifier: ({ node }) => void read.add(node.name),
      })
      for (const dep of deps.node.elements) {
        const names = code.slice(dep.start, dep.end).match(/[A-Za-z_$][\w$]*/g) ?? []
        if (!names.some((name) => read.has(name)))
          found.push({ line: path.node.loc.start.line, name: code.slice(dep.start, dep.end) })
      }
    },
  })
  return found
}

for (const file of files) {
  const code = readFileSync(file, 'utf8')
  const options = {
    filename: file,
    babelrc: false,
    configFile: false,
    code: false,
    parserOpts: { plugins: file.endsWith('x') ? ['typescript', 'jsx'] : ['typescript'] },
  }
  const ast = await parseAsync(code, options)
  const suspects = unreadDependencies(ast, code)
  const ranges = []
  const lines = code.split('\n')
  const logger = {
    logEvent(_, event) {
      if (event.kind === 'CompileSuccess') {
        compiled++
        ranges.push(event.fnLoc)
      }
      if (event.kind !== 'CompileError') return
      const detail = event.detail.options ?? event.detail
      const line = event.fnLoc?.start.line ?? 1
      // The name survives edits above it; a line number would not.
      const name =
        lines[line - 1].match(/(?:function|const|let)\s+([A-Za-z_$][\w$]*)/)?.[1] ?? lines[line - 1].trim().slice(0, 60)
      const key = `${relative(root, file)}#${name}`
      const at = (detail.loc ?? detail.details?.find((part) => part.loc)?.loc)?.start?.line ?? line
      if (!skipped.has(key)) skipped.set(key, { file: relative(root, file), at, name, reason: detail.reason })
    },
  }
  await transformFromAstAsync(ast, code, { ...options, plugins: [['babel-plugin-react-compiler', { logger }]] })
  for (const { line, name } of suspects) {
    if (ranges.some((range) => range && range.start.line <= line && line <= range.end.line)) {
      unread.push({ file: relative(root, file), at: line, name, reason: 'is a dependency the function never reads' })
    }
  }
}

const print = ({ file, at, name, reason }) => console.log(`  ${file}:${at}  ${name}  ${reason}`)
const args = process.argv.slice(2)
console.log(`${compiled} compiled, ${skipped.size} skipped.`)
if (unread.length) {
  console.log('The compiler drops these, and the value is never made again:')
  unread.forEach(print)
  process.exitCode = 1
}

if (args.includes('--update')) {
  writeFileSync(baselinePath, JSON.stringify([...skipped.keys()].sort(), null, 2) + '\n')
} else if (args.includes('--all')) {
  for (const entry of [...skipped.values()].sort((a, b) => a.reason.localeCompare(b.reason))) print(entry)
} else {
  const known = new Set(JSON.parse(readFileSync(baselinePath, 'utf8')))
  const added = [...skipped].filter(([key]) => !known.has(key)).map(([, entry]) => entry)
  if (added.length) {
    console.log(`${added.length} new. Rewrite so it compiles, or memoize by hand and run with --update:`)
    added.forEach(print)
    process.exitCode = 1
  } else console.log('Nothing new is skipped.')
}
