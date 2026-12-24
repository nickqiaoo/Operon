import fs from "node:fs/promises";
import net from "node:net";
import { backendSocketDir, backendSocketListing, encodeFrame, decodeFrames } from "./wire.ts";

/** A backend closes a handful of tabs; one that takes longer is not going to answer. */
const ANSWER_LIMIT_MS = 5_000;

export interface BrowserTurn {
  /** The conversation, as the browser SDK names it. */
  sessionId: string;
  /** The `turn_id` its browser calls carried. */
  turnId: string;
}

/**
 * Tell every browser that a turn is over, so that each closes the tabs the agent
 * opened in it and did not mark.
 *
 * Sent by the host and not by the model's own session, which may still be stuck
 * in the call the user just stopped. Every backend is told, because the host does
 * not know which ones were used; one that was not used in this turn ignores it.
 * Never throws: a browser that has quit has no tabs to close.
 */
export async function endBrowserTurn(turn: BrowserTurn, socketDir: string = backendSocketDir()): Promise<void> {
  const { root, paths } = backendSocketListing(socketDir);
  const names = await fs.readdir(root).catch((): string[] => []);
  await Promise.all(paths(names).map((path) => tell(path, turn)));
}

function tell(path: string, { sessionId, turnId }: BrowserTurn): Promise<void> {
  return new Promise((resolve) => {
    let received: Buffer<ArrayBufferLike> = Buffer.alloc(0);
    const socket = net.createConnection(path);
    const timer = setTimeout(() => socket.destroy(), ANSWER_LIMIT_MS);
    socket.on("connect", () => {
      const params = { session_id: sessionId, turn_id: turnId, session_context: "live" };
      socket.write(encodeFrame(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "turnEnded", params })));
    });
    socket.on("data", (chunk) => {
      const { messages, remainingData } = decodeFrames(Buffer.concat([received, chunk]));
      received = remainingData;
      if (messages.length > 0) socket.end();
    });
    socket.on("error", () => {});
    socket.on("close", () => {
      clearTimeout(timer);
      resolve();
    });
  });
}
