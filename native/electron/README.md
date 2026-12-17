# Operon macOS Electron

The macOS client uses Electron 45.6.1 (Chromium 156.0.8078.129). Keep
`package.json`, the lockfile, and the source pins in `runtime.mjs` in sync.
Upgrading npm Electron alone does not isolate webview input.

## Build from source

Install the project dependencies with Node 24. Use a Mac with Xcode, its
Metal compiler (`xcrun metal --version`; install missing components with
`xcodebuild -downloadComponent MetalToolchain`), the
Chromium build prerequisites, and space for a Chromium checkout and release
output. A fresh build uses a sibling directory named
`.<project-name>-electron-focus-45`. Set `OPERON_ELECTRON_BUILD_DIR` to
choose another directory outside the project. Chromium's TypeScript checks
can pick up unrelated type definitions in ancestor node_modules. Run one
architecture at a time. The default parallelism is three jobs, adjustable with
`OPERON_ELECTRON_JOBS`.

```sh
npm run electron:runtime -- arm64
npm run electron:runtime -- x64
```

If a verified runtime already exists, the command exits before downloading
sources or running the compiler. The default cache survives npm ci and
clean:build. To share the installed runtime between trusted worktrees, set
`OPERON_ELECTRON_CACHE_DIR` to the same absolute directory for both
installation and use. Use a separate cache when explicitly rebuilding the
same revision with different toolchain settings.

On a cache miss the build syncs the pinned sources, runs Electron's hooks, applies
`chromium-focus.patch` after Electron's patches, and builds a release dist zip.
The command prints a SHA-256 and leaves
`operon-electron-45.6.1-darwin-<arch>.zip` in the build workspace. It then
runs the installer. Running an Intel acceptance test on Apple Silicon requires
Rosetta. If unavailable, the zip remains available for verification on another
Mac. Use a fresh checkout when changing the patch or source revision.

## Install and release

### Restore a private macOS build

The private R2 bucket `operon-runtime` stores builds under
`electron/<version>/`. Use the repository's `native/electron/manifest.json`
as the trusted pin. Run these commands from the repository root with an
authenticated Wrangler CLI and read access to the bucket. Choose `arm64`
for Apple Silicon or `x64` for Intel.

```sh
(
  set -eu
  arch=arm64
  version=$(node -p "require('./native/electron/manifest.json').version")
  file=$(node -p "require('./native/electron/manifest.json').artifacts['darwin-' + process.argv[1]].file" "$arch")
  sha=$(node -p "require('./native/electron/manifest.json').artifacts['darwin-' + process.argv[1]].sha256" "$arch")
  archive=$(mktemp)
  trap 'rm -f "$archive"' EXIT
  wrangler r2 object get "operon-runtime/electron/$version/$file" --remote --file "$archive"
  npm run electron:install -- "$arch" "$archive" "$sha"
)
```

Keep published ZIP keys immutable. For each new build, verify the downloaded
archives against the local originals before updating the R2 copies of
`manifest.json` and `SHA256SUMS`. The release workflow downloads the pinned ZIP through the
[read-only Worker](../../cloudflare/electron-runtime/worker.mjs). The bucket
stays private. Only the download step has access to the GitHub production
secret `OPERON_ELECTRON_TOKEN`. Use a random 32-byte value encoded as lowercase
hex and store the SHA-256 of that exact string (without a newline) as the
Worker secret `TOKEN_SHA256`. Rotate both together. Deploy Worker changes with
`wrangler deploy -c cloudflare/electron-runtime/wrangler.jsonc`.

### Install a local archive

To reuse a trusted build, obtain its checksum independently of the archive.

```sh
npm run electron:install -- arm64 /path/to/dist.zip "$SHA256"
```

The installer checks the archive, source revision, patch hash, architecture
and version. Before activating a new build it runs the hidden local probe with
the real IAB handler and Electron driver. Only a passing build is promoted to
`.build/electron/<version>-<arch>-<patch hash>` by default.
Restart the dev server to pick up the new runtime. Development
without a cached build warns and uses upstream Electron, which can mix input.
An invalid cache fails verification. The installed Operon app is unaffected.

Both Mac packagers require a verified runtime. They verify the framework
copied into the app before signing and check for the SQLite Node-API binding
of the target architecture. A missing or mismatched runtime blocks release.

Never promote an experimental binary. The release workflow verifies each
download and runs the acceptance probe before invoking the Mac build script.

## Input behavior and verification

The driver enables focus emulation before each input. The Chromium patch
isolates emulated inner pages, leaves regular top-level pages alone, and
keeps Tab traversal inside the guest while the host owns keyboard focus.
Physical clicks can still transfer focus. The patch applies to other emulated
inner pages too. The IAB backend only allows mouse, key and insertText
commands. Synthetic touch and gestures are rejected at this boundary.

```sh
ELECTRON=$(node --input-type=module -e "import executable from './native/electron/dev.mjs'; console.log(executable)")
"$ELECTRON" native/electron/probe.cjs --iab --edges
"$ELECTRON" native/electron/probe.cjs --iab --manual
```

The automatic test uses a temporary profile, local pages and synthetic host
input. It checks both input directions, focus loss, composition, Tab order,
a same-origin iframe, denied touch, handoff, navigation and debugger
reattachment. For the manual check, type
test characters and compose Chinese in the chat box during the click loop.
Confirm the draft stays intact, the page receives only A and the blur count
stays zero. Repeat in Operon with a disposable local page. Hardware IME
behavior and cross-process iframes need separate verification.
