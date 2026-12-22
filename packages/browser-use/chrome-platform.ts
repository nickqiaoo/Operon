import os from "node:os";
import path from "node:path";

const mac: Record<string, string> = {
  chrome: "Google/Chrome", chromium: "Chromium", edge: "Microsoft Edge", brave: "BraveSoftware/Brave-Browser",
};
const linux: Record<string, string> = {
  ...mac, chrome: "google-chrome", chromium: "chromium", edge: "microsoft-edge",
};
const windows: Record<string, string> = { ...mac, edge: "Microsoft/Edge" };

export const browserNames = Object.keys(mac);

export function chromeProfileDir(browser: string, home = os.homedir(), platform = process.platform): string {
  if (!Object.hasOwn(mac, browser)) throw new Error(`Unknown browser "${browser}"`);
  if (platform === "win32") {
    const base = (home === os.homedir() && process.env.LOCALAPPDATA) || path.win32.join(home, "AppData", "Local");
    return path.win32.join(base, windows[browser], "User Data");
  }
  if (platform === "linux") {
    const base = (home === os.homedir() && process.env.XDG_CONFIG_HOME) || path.posix.join(home, ".config");
    return path.posix.join(base, linux[browser]);
  }
  return path.posix.join(home, "Library", "Application Support", mac[browser]);
}

export function hostRegistryKey(browser: string, name: string): string {
  if (!Object.hasOwn(windows, browser)) throw new Error(`Unknown browser "${browser}"`);
  return path.win32.join("HKCU", "Software", windows[browser], "NativeMessagingHosts", name);
}
