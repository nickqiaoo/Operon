import { linux } from "./linux.ts";
import { macos } from "./macos.ts";
import type { CuaPlatform } from "./platform.ts";
import { windows } from "./windows.ts";

export function cuaPlatform(name: NodeJS.Platform): CuaPlatform {
  if (name === "darwin") return macos;
  return name === "win32" ? windows : linux;
}
