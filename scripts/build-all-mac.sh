#!/bin/bash
# Both architectures replace native modules and clear dist directories. Give
# each an independent copy of the same source and lockfile installation.
set -eo pipefail
cd "$(dirname "$0")/.."
root=$(pwd -P)
mkdir -p .build
work=$(mktemp -d "$root/.build/mac-all.XXXXXXXX")
trap 'wait; rm -rf "$work"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# Include edits and new source files, skipping tracked files deleted locally.
git ls-files --cached --others --exclude-standard -z |
  while IFS= read -r -d '' file; do
    if [[ -f "$file" || -L "$file" ]]; then printf '%s\0' "$file"; fi
  done > "$work/inputs"
mkdir "$work/arm64"
rsync -a --from0 --files-from="$work/inputs" ./ "$work/arm64/"

# Never pick up a locally linked SDK or an architecture-specific dev binary.
(
  cd "$work/arm64"
  # Both Mac configurations exclude Qoder's bundled worker.
  QODER_SKIP_DOWNLOAD=1 SKIP_ELECTRON_REBUILD=1 npm ci --prefer-offline --no-audit --no-fund
  ./node_modules/.bin/tsc
)
# macOS uses copy-on-write on APFS. No hard links to mutable native files.
if [[ "$OSTYPE" == darwin* ]]; then
  cp -cR "$work/arm64" "$work/x64"
else
  cp -R "$work/arm64" "$work/x64"
fi

export OPERON_ELECTRON_CACHE_DIR="${OPERON_ELECTRON_CACHE_DIR:-$root/.build/electron}"
export OPERON_SKIP_DEV_RESTORE=1
# Detect the machine, even when the calling shell is translated by Rosetta.
host_arch=x64
if [[ "$(sysctl -n hw.optional.arm64 2>/dev/null)" == 1 ]]; then host_arch=arm64; fi
build_arch() {
  local arch=$1 app=$2 file
  cd "$work/$arch"
  for file in .env .env.local .env.production .env.production.local; do
    if [[ -f "$root/$file" && ! -e "$file" ]]; then ln -s "$root/$file" "$file"; fi
  done
  if [[ -d "$root/.build/cua-driver" ]]; then
    mkdir -p .build
    cp -R "$root/.build/cua-driver" .build/
  fi
  bash scripts/build-mac-arch.sh "$arch"
  # afterPack checks both bundles. Never launch a cross-built app via Rosetta.
  if [[ "$arch" == "$host_arch" ]]; then
    OPERON_PACKAGED_EXECUTABLE="$PWD/release/$app/Operon.app/Contents/MacOS/Operon" \
      npm exec -- vitest run server/src/services/operon-runtime/plugin-launch.test.ts
  fi
  for file in release/Operon-*.dmg release/Operon-*.zip; do
    [[ -s "$file" && -s "$file.blockmap" ]] || { echo "Missing $arch artifact or blockmap: $file" >&2; return 1; }
  done
}

build_arch arm64 mac-arm64 & arm=$!
build_arch x64 mac & intel=$!
failed=0
wait "$arm" || failed=1
wait "$intel" || failed=1
if ((failed)); then echo "macOS build failed. Release output unchanged." >&2; exit 1; fi

# Merge in staging so a failed build can never pair with a stale manifest.
mv "$work/arm64/release/latest-mac-arm64.yml" "$work/x64/release/"
(cd "$work/x64" && node scripts/merge-latest-mac.mjs)
mkdir -p release
for arch in arm64 x64; do
  app=mac
  if [[ "$arch" == arm64 ]]; then app=mac-arm64; fi
  if [[ -d "release/$app" ]]; then mv "release/$app" "$work/previous-$app"; fi
  mv "$work/$arch/release/$app" "$work/$arch/release"/Operon-*.{dmg,zip,blockmap} release/
done
mv "$work/x64/release"/latest-mac*.yml release/
echo "=== Both macOS builds are in release/ ==="
