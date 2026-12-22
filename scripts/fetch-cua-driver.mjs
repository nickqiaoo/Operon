/**
 * Fetch the pinned `cua-driver` for each desktop target. Windows also
 * needs the UI Automation helper. Only macOS needs the thinning step below.
 *
 * cua-driver is the Computer Use engine (trycua/cua, MIT). Unlike the Swift
 * engine it was never built from this repo — upstream publishes signed release
 * binaries — so this downloads one rather than compiling ~13 Rust crates on
 * every machine.
 *
 * **Upstream's per-arch assets are a red herring.** `darwin-arm64.tar.gz` and
 * `darwin-x86_64.tar.gz` both carry the *same universal* `cua-driver`, byte for
 * byte identical to the one in `darwin-universal-binary.tar.gz` (61,867,824
 * bytes, `lipo -archs` reports both slices). Downloading the "matching" asset
 * would save nothing, so we take the universal archive and run `lipo -thin`
 * ourselves: 61.9 MB becomes 29.9 MB on arm64 and 32.0 MB on x86_64, off both
 * the dmg the user downloads and the zip the notarize step uploads to Apple.
 * Each slice of a universal binary carries its own signature, so the thinned
 * file is still validly signed (electron-builder re-signs it as ours anyway).
 *
 * Arch-specific, so it must run once per arch, like `build:native-addons`.
 * `build-all-mac.sh` runs each arch in its own build directory.
 *
 * Idempotent via the stamp file next to the binary: the arch is read with
 * `lipo`, never by executing the binary, because a cross-compiled build has a
 * driver it cannot run. The verified universal archive is cached outside
 * `dist-operon-runtime` so both builds and the host restore can share it.
 *
 *   node scripts/fetch-cua-driver.mjs [--force]      # TARGET_ARCH=arm64|x64
 */
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** Pinned deliberately: an engine that drives the desktop is not something to
 *  float on "latest". Update the version, asset ID and checksum together. */
const VERSION = "0.81.1";
const platform = process.platform;
const requestedArch = process.env.TARGET_ARCH ?? process.env.npm_config_arch ?? process.arch;
const arch = ({ arm64: "arm64", aarch64: "arm64", x64: "x86_64", x86_64: "x86_64" })[requestedArch];
const slice = platform === "darwin" ? "darwin-universal" : (platform === "win32" ? "windows" : platform) + "-" + arch;
const ARCHIVE_SHA256 = {
  "darwin-universal": "34c931d2bc803cdc64ecc989844c1ee2775ab1591d4636aa69697b39211ffe67",
  "linux-x86_64": "8df5b60b3f552e0f9800d606a029deb08e33cd2ac6d5e05b39f6cc791fd38707",
  "linux-arm64": "b0b95ecdee17120b6446a167ac2c54f236549cc8b799bb617f5e7ab545b1a039",
  "windows-x86_64": "32e385fdd8c4ec0af95bb87bf5f1a4552f5d0d98214fb6f6663124b466641471",
  "windows-arm64": "9bcce0b0d2c47970b09934621e175b5301c7f159be47d26074f6957a4d77031e",
}[slice];
if (!arch || !ARCHIVE_SHA256) throw new Error(`cua-driver: unsupported ${platform}-${requestedArch}`);
const windows = platform === "win32";
const ASSET = `cua-driver-rs-${VERSION}-${slice}-binary.${windows ? "zip" : "tar.gz"}`;
const URL = `https://github.com/trycua/cua/releases/download/cua-driver-rs-v${VERSION}/${ASSET}`;
const ASSET_API_URL = platform === "darwin" ? "https://api.github.com/repos/trycua/cua/releases/assets/912161531" : URL;
const binaries = windows ? ["cua-driver.exe", "cua-driver-uia.exe"] : ["cua-driver"];

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const cacheDir = path.join(root, ".build", "cua-driver");
const cachedArchive = path.join(cacheDir, ASSET);
const outdir = path.join(root, "dist-operon-runtime");
const target = path.join(outdir, binaries[0]);
const stampPath = path.join(outdir, ".cua-driver.json");
const force = process.argv.includes("--force");

/** Architectures present in a Mach-O file, without running it. */
function archsOf(file) {
  try {
    return execFileSync("lipo", ["-archs", file], { encoding: "utf8" }).trim().split(/\s+/);
  } catch {
    return [];
  }
}

function readStamp() {
  try {
    return JSON.parse(readFileSync(stampPath, "utf8"));
  } catch {
    return undefined;
  }
}

const stamp = readStamp();
if (
  !force
  && stamp?.platform === platform
  && binaries.every((bin) => existsSync(path.join(outdir, bin)) && stamp.hashes?.[bin] === sha256(readFileSync(path.join(outdir, bin))))
  && stamp?.version === VERSION
  && stamp?.arch === arch
  && (platform !== "darwin" || archsOf(target).join() === arch)
) {
  console.log(`cua-driver ${VERSION} (${arch}) already present`);
  process.exit(0);
}

/** Alternate official GitHub endpoints when one fails through the proxy. */
async function downloadArchive() {
  const attempts = 5;
  for (let i = 1; ; i++) {
    const url = i % 2 === 1 ? URL : ASSET_API_URL;
    try {
      const res = await fetch(url, { headers: { Accept: "application/octet-stream" } });
      if (!res.ok || res.headers.get("content-type")?.includes("json")) {
        await res.body?.cancel();
        throw new Error(`${url} returned ${res.status} ${res.headers.get("content-type") ?? ""}`.trimEnd());
      }
      return Buffer.from(await res.arrayBuffer());
    } catch (err) {
      if (i >= attempts) throw err;
      const delay = 1000 * 2 ** (i - 1);
      console.warn(`cua-driver: ${err.cause?.code ?? err.message}, retrying in ${delay / 1000}s (${i}/${attempts - 1})`);
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
}

function sha256(archive) {
  return createHash("sha256").update(archive).digest("hex");
}

function readCachedArchive() {
  try {
    return readFileSync(cachedArchive);
  } catch (err) {
    if (err.code !== "ENOENT") throw err;
    return undefined;
  }
}

mkdirSync(cacheDir, { recursive: true });
const staging = mkdtempSync(path.join(cacheDir, ".staging-"));
try {
  let archive = force ? undefined : readCachedArchive();
  const cacheHit = archive !== undefined && sha256(archive) === ARCHIVE_SHA256;
  if (cacheHit) {
    console.log(`cua-driver: using cached ${VERSION} archive`);
  } else {
    console.log(`cua-driver: downloading ${VERSION}…`);
    archive = await downloadArchive();
    const actual = sha256(archive);
    if (actual !== ARCHIVE_SHA256) {
      throw new Error(`cua-driver: checksum mismatch\n  expected ${ARCHIVE_SHA256}\n  actual   ${actual}`);
    }
  }
  // Windows ships a second executable for UI Automation. The system tar
  // (bsdtar on Windows) can read both the ZIP and tar.gz formats.
  if (!cacheHit) {
    const temp = path.join(staging, ASSET);
    writeFileSync(temp, archive);
    renameSync(temp, cachedArchive);
  }
  const tar = windows ? path.join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe") : "tar";
  execFileSync(tar, ["-xf", cachedArchive, "-C", staging, ...binaries]);
  mkdirSync(outdir, { recursive: true });
  for (const bin of binaries) {
    const extracted = path.join(staging, bin);
    const destination = path.join(outdir, bin);
    rmSync(destination, { force: true });
    if (platform === "darwin") {
      const present = archsOf(extracted);
      if (!present.includes(arch)) throw new Error(`cua-driver: ${ASSET} has no ${arch} slice`);
      if (present.length > 1) execFileSync("lipo", ["-thin", arch, extracted, "-output", destination]);
      else renameSync(extracted, destination);
    } else {
      renameSync(extracted, destination);
    }
    if (!windows) chmodSync(destination, 0o755);
  }
} finally {
  rmSync(staging, { recursive: true, force: true });
}

if (platform === "darwin" && archsOf(target).join() !== arch) {
  throw new Error(`cua-driver: thinning produced ${archsOf(target).join(", ") || "nothing"}, expected ${arch}`);
}
// Only runnable when it was built for this machine; a cross-arch build has to
// trust the checksum and the slice check above.
if (requestedArch === process.arch) {
  const reported = execFileSync(target, ["--version"], { encoding: "utf8" }).trim().split(/\s+/).pop();
  if (reported !== VERSION) {
    throw new Error(`cua-driver: installed binary reports ${reported ?? "nothing"}, expected ${VERSION}`);
  }
}

const hashes = Object.fromEntries(binaries.map((bin) => [bin, sha256(readFileSync(path.join(outdir, bin)))]));
writeFileSync(stampPath, `${JSON.stringify({ version: VERSION, platform, arch, hashes }, null, 2)}\n`);
const mb = (readFileSync(target).byteLength / 1024 / 1024).toFixed(1);
console.log(`cua-driver ${VERSION} (${arch}, ${mb} MB) → ${path.relative(root, target)}`);
