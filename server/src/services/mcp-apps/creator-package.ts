import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { lstat, mkdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import { previewFiles } from '../../../../shared/app-creator.js'
import { creatorAssets } from '../operon-runtime/builtin-creator.js'
import { readAppFile } from './files.js'

export const appId = z.string().regex(/^[a-z][a-z0-9-]{0,27}$/, 'Use a lowercase app id up to 28 characters.')
const title = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .regex(/^[^<>\p{Cc}]+$/u)
const createArgs = z.object({ id: appId, name: title, description: z.string().max(400).default('') })
export const draftArgs = createArgs.partial({ name: true })
const tool = z
  .object({
    name: z
      .string()
      .regex(/^[a-z][a-z0-9_]{0,19}$/)
      .refine((name) => name !== 'open_app'),
    description: z.string().min(1).max(600),
    inputSchema: z.object({ type: z.literal('object') }).passthrough(),
    visibility: z
      .array(z.enum(['app', 'model']))
      .min(1)
      .default(['app']),
  })
  .strict()
const manifestSchema = createArgs
  .extend({
    kind: z.literal('mcp-app'),
    version: z.string().regex(/^\d+\.\d+\.\d+$/),
    tools: z.array(tool).max(32).default([]),
  })
  .strict()
type Files = Partial<Record<(typeof previewFiles)[number], string>>
export type Source = Awaited<ReturnType<typeof readSource>>
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')

export async function template(input: z.infer<typeof createArgs>) {
  const files: Files = { 'manifest.json': JSON.stringify({ ...input, version: '1.0.0', kind: 'mcp-app' }, null, 2) }
  for (const file of ['ui/index.html', 'ui/style.css', 'ui/app.js'] as const)
    files[file] = await readFile(join(creatorAssets(), 'template', file), 'utf8')
  return files
}

export async function writeSource(root: string, files: Files) {
  await mkdir(root)
  await mkdir(join(root, 'ui'))
  for (const [file, content] of Object.entries(files)) await writeFile(join(root, file), content, { flag: 'wx' })
}

/** Copy only known source files. Never execute a workspace manifest, hook, symlink or launch command. */
export async function readSource(root: string, id: string) {
  const files: Files = {}
  for (const file of previewFiles) {
    const path = join(root, file)
    try {
      if ((await lstat(path)).isSymbolicLink() || (await realpath(path)) !== path)
        throw Error('App source cannot contain symbolic links.')
      const data = await readAppFile(root, path, 'text')
      if (!('text' in data)) throw Error('Expected text.')
      files[file] = data.text
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT' && (file === 'server.mjs' || file === 'SKILL.md')) continue
      throw Error(file + ': ' + (error instanceof Error ? error.message : 'Could not read source.'))
    }
  }
  const manifest = manifestSchema.parse(JSON.parse(files['manifest.json']!))
  if (manifest.id !== id) throw Error('Keep the original app id in manifest.json.')
  if (!!manifest.tools.length !== (files['server.mjs'] !== undefined))
    throw Error('Provide both server.mjs and manifest tools, or omit both for a UI-only app.')
  if (new Set(manifest.tools.map((t) => t.name)).size !== manifest.tools.length) throw Error('Duplicate tool name.')
  return {
    files,
    manifest,
    hash: digest(files),
    backend: manifest.tools.length ? digest([files['server.mjs'], manifest.tools]) : undefined,
  }
}

const literal = (text: string) => JSON.stringify(text).replaceAll('<', '\\u003c')
let sdk: Promise<string> | undefined
export async function appPage(name: string, html: string, style: string, source: string, preview = false) {
  // Ship the SDK in the document. No registry, bundler or network access in generated apps.
  sdk ??= readFile(createRequire(import.meta.url).resolve('@modelcontextprotocol/ext-apps/app-with-deps'), 'utf8')
  const bridge = await readFile(join(creatorAssets(), 'browser.js'), 'utf8')
  const picker = preview ? await readFile(join(creatorAssets(), 'preview-comments.js'), 'utf8') : ''
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${name.replaceAll('&', '&amp;')}</title>
${picker && '<script>' + picker + '</script>'}
<style>${style.replace(/<\/style/gi, '<\\/style')}</style></head><body>${html}
<script type="module">
const url = URL.createObjectURL(new Blob([${literal(await sdk)}], {type:'text/javascript'}))
const {App} = await import(url)
URL.revokeObjectURL(url)
const source = ${literal(source)}
${bridge}
</script></body></html>`
}

export async function packApp(
  root: string,
  source: Source,
  { previous, preview }: { previous?: string; preview?: boolean },
) {
  const { files, manifest } = source
  const id = 'local-' + manifest.id
  const info = { ...manifest, id, ...(files['SKILL.md'] && { skills: 'skills' }) }
  const write = async (file: string, value: string | object) => {
    const dest = join(root, file)
    await mkdir(dirname(dest), { recursive: true })
    await writeFile(dest, typeof value === 'string' ? value : JSON.stringify(value), { flag: 'wx' })
  }
  await write('runtime.mjs', await readFile(join(creatorAssets(), 'runtime.mjs'), 'utf8'))
  await write(
    'index.html',
    await appPage(info.name, files['ui/index.html']!, files['ui/style.css']!, files['ui/app.js']!, preview),
  )
  await write('manifest.json', info)
  if (source.backend) await write('server.mjs', files['server.mjs']!)
  if (files['SKILL.md']) {
    await write(
      'skills/' + id + '/SKILL.md',
      [
        '---',
        'name: ' + id,
        'description: ' + JSON.stringify(info.description || info.name),
        '---',
        files['SKILL.md'],
      ].join('\n'),
    )
  }
  await write('.mcp.json', { mcpServers: { [id]: { command: 'node', cwd: '.', args: ['runtime.mjs'] } } })
  await write('agents.plugin.json', {
    name: id,
    version: info.version,
    description: info.description,
    interface: { displayName: info.name },
    mcpServers: './.mcp.json',
    ...(info.skills && { skills: './skills/' }),
  })
  await write('creator.json', { hash: source.hash, previous })
  await writeSource(join(root, 'source'), files)
}
