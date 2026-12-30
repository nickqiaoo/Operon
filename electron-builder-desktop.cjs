// Native Windows/Linux runners use upstream Electron. Reuse the common
// packaging rules without inheriting the Mac framework, signing or CPU filters.
const { readFileSync } = require('node:fs')
const { join } = require('node:path')
const yaml = require('js-yaml')
const base = yaml.load(readFileSync(join(__dirname, 'electron-builder.yml'), 'utf8'))
const icon = 'public/pwa-512x512.png'
module.exports = {
  appId: base.appId,
  productName: base.productName,
  copyright: base.copyright,
  protocols: base.protocols,
  directories: base.directories,
  files: [
    ...base.files.filter((glob) => !glob.includes('prebuilds/')),
    `!**/better-sqlite3/prebuilds/!(${process.platform}-x64.node)`,
    '!**/prebuilds/darwin-*/**',
    '!**/prebuilds/android-*/**',
    '!**/*.pdb',
    // Ship the CPU runtime. CUDA SDKs alone can exceed the NSIS size limit.
    '!node_modules/@node-llama-cpp/*-arm*/**',
    '!node_modules/@node-llama-cpp/*-cuda*/**',
    '!node_modules/@node-llama-cpp/*-vulkan/**',
  ],
  extraResources: base.extraResources,
  asar: true,
  npmRebuild: false,
  asarUnpack: [...base.asarUnpack, 'node_modules/@lydell/node-pty/**', 'node_modules/@node-llama-cpp/**'],
  publish: base.publish,
  win: {
    target: ['nsis'],
    icon,
    artifactName: 'Operon-${version}-windows-${arch}.${ext}',
  },
  linux: {
    target: ['AppImage', 'deb'],
    executableName: 'operon',
    syncDesktopName: true,
    category: 'Development',
    icon,
    maintainer: 'Operon <support@chatcode.top>',
    artifactName: 'Operon-${version}-linux-x64.${ext}',
  },
  extraMetadata: { desktopName: 'operon.desktop', homepage: 'https://operon.chatcode.top' },
}
