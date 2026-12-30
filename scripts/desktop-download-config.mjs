import { basename } from 'node:path'

// Local Mac-only builds must never advertise artifacts they didn't produce.
const [version, ...files] = process.argv.slice(2)
const assets = new Set(files.map((file) => basename(file)))
const config = {
  version,
  github: { owner: 'Nickqiaoo', repo: 'Operon', tagPrefix: 'v' },
  files: {},
  fallbacks: {},
}
for (const [target, name] of [
  ['mac-arm64', `Operon-${version}-arm64.dmg`],
  ['mac-x64', `Operon-${version}.dmg`],
  ['windows-x64', `Operon-${version}-windows-x64.exe`],
  ['linux-x64', `Operon-${version}-linux-x64.AppImage`],
]) {
  if (!assets.has(name)) continue
  config.files[target] = name
  config.fallbacks[target.split('-')[0]] ??= target
  config.defaultTarget ??= target
}
if (!config.defaultTarget) throw new Error('No desktop installers to publish')
console.log(JSON.stringify(config, null, 2))
