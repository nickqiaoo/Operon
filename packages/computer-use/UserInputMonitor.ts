// What the person at the machine is doing in an app an agent is working in.
//
// A click or key press of theirs and one of the agent's look the same to the app,
// but not to macOS: an event names the process that made it, and the driver's name
// the driver. `native/user-input` listens for the others and remembers when each
// app last got one. It never sees what was typed, only that something was.
//
// macOS only. Anywhere else, or without the addon or the permission, `query` finds
// nothing and Computer Use works as if nobody was there.

import { createRequire } from "node:module";
import { existsSync } from "node:fs";
import type { UserInput } from "./ipc.ts";

interface UserInputAddon {
  /** Start listening, or change which process to ignore. False if macOS refused. */
  start(ignoredPid: number): boolean;
  stop(): void;
  /** When the app with this pid last got input, in `Date.now()` terms. */
  lastInput(pid: number): number | undefined;
  /** When Escape was last pressed in each app, as [pid, time]. */
  escapes(): Array<[number, number]>;
}

export class UserInputMonitor {
  private readonly addonPath: string | undefined;
  private readonly driverPid: () => number | undefined;
  private readonly onError: (message: string) => void;
  /** null: not loaded yet. */
  private addon: UserInputAddon | undefined | null = null;
  private refused = false;

  constructor(options: {
    addonPath: string | undefined;
    /** The process whose input is the agent's. */
    driverPid: () => number | undefined;
    onError?: (message: string) => void;
  }) {
    this.addonPath = options.addonPath;
    this.driverPid = options.driverPid;
    this.onError = options.onError ?? (() => {});
  }

  private load(): UserInputAddon | undefined {
    if (process.platform !== "darwin" || !this.addonPath || !existsSync(this.addonPath)) return undefined;
    try {
      return createRequire(this.addonPath)(this.addonPath) as UserInputAddon;
    } catch (error) {
      this.onError(`could not load ${this.addonPath}: ${String(error)}`);
      return undefined;
    }
  }

  /** What the user did lately. The first call starts listening, so it knows of
   *  nothing that came before. */
  query(pid: number): UserInput {
    if (this.addon === null) this.addon = this.load();
    const driverPid = this.driverPid();
    if (!this.addon || driverPid == null) return {};
    // Every time: the driver may have been restarted, and the permission granted.
    if (!this.addon.start(driverPid)) {
      if (!this.refused) this.onError("macOS did not allow listening for input");
      this.refused = true;
      return {};
    }
    this.refused = false;
    const lastInputAt = this.addon.lastInput(pid);
    return {
      ...(lastInputAt != null ? { lastInputAt } : {}),
      escapes: this.addon.escapes().map(([app, at]) => ({ pid: app, at })),
    };
  }

  /** Stop listening until the next `query`. */
  stop(): void {
    if (this.addon) this.addon.stop();
  }
}
