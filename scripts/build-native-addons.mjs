/**
 * Build the Node native addons that ship in `dist-operon-runtime`.
 *
 * `peer-auth` is the codesign peer verification behind the Node-hosted
 * browser-use sockets. `user-input` tells the user's clicks and keys from an
 * agent's, so that Computer Use can make way for them.
 *
 * This script used to also `swift build` the in-tree `operon-computer-use`
 * engine and the `computer-use-host` addon that composited its capture into the
 * PiP preview window. Computer Use runs on the cua-driver daemon now, which is
 * fetched as an upstream release binary by `scripts/fetch-cua-driver.mjs`, so
 * neither is built or shipped. The Swift package is still in `native/computer-use`.
 */
import { execFileSync, spawn } from "node:child_process";
import { copyFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

if (process.platform !== "darwin") process.exit(0);

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const destinationDir = path.join(root, "dist-operon-runtime");
/** native/<name> -> dist-operon-runtime/operon-<name>.node */
const addons = ["peer-auth", "user-input"];
const requestedArch = process.env.TARGET_ARCH ?? process.env.npm_config_arch ?? process.arch;

await mkdir(destinationDir, { recursive: true });

// Pin the SDK to the selected Xcode's own. Without SDKROOT, xcrun's default SDK
// on a newer macOS is the Command Line Tools one (MacOSX27.0.sdk on macOS 27),
// while clang/ld come from xcode-select — and an older ld can't read a newer
// SDK's .tbd stubs ("unknown architecture arm64e.x1-macos"), so linking fails.
const env = { ...process.env };
if (!env.SDKROOT) {
  try {
    env.SDKROOT = execFileSync("xcrun", ["--sdk", "macosx", "--show-sdk-path"], { encoding: "utf8" }).trim();
  } catch {
    // Leave it to node-gyp's default lookup.
  }
}

const nodeGyp = path.join(root, "node_modules", "node-gyp", "bin", "node-gyp.js");
for (const name of addons) {
  const addonDir = path.join(root, "native", name);
  await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [nodeGyp, "rebuild", "--arch", requestedArch], {
      cwd: addonDir,
      env,
      stdio: "inherit",
    });
    child.once("error", reject);
    child.once("exit", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${name} node-gyp exited with code ${String(code)}`));
    });
  });
  await copyFile(
    path.join(addonDir, "build", "Release", `operon_${name.replaceAll("-", "_")}.node`),
    path.join(destinationDir, `operon-${name}.node`),
  );
}
