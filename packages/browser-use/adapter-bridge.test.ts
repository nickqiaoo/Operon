// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import { Browser } from "./sdk/index.ts";
import {
  installSiteAdapterBridge,
  SITE_ADAPTER_BRIDGE_KEY,
  type SiteAdapterBridge,
} from "./sdk/adapter-bridge.ts";

afterEach(() => vi.unstubAllGlobals());

it.each(["iab", "extension"])("binds %s SDK proxies to the Operon session and tab", async (type) => {
  const metadata = { session_id: "provider", operon_session_id: "chat-1", turn_id: "first" };
  vi.stubGlobal("nodeRepl", { requestMeta: { "x-codex-turn-metadata": metadata } });
  const sendSessionRequest = vi.fn(async (method: string) => {
    if (method === "createTab") return { id: 57 };
    return { result: { value: "value" } };
  });
  const browser = new Browser({
    conn: { sendSessionRequest, onCdpEvent: () => () => {} },
    info: { id: type, name: type, type, capabilities: {} },
    socketPath: "/tmp/test",
  } as never);
  installSiteAdapterBridge();
  const bridge: SiteAdapterBridge = Reflect.get(globalThis, SITE_ADAPTER_BRIDGE_KEY);
  const binding = bridge.bind(browser);
  expect(binding.owner).toBe("chat-1");
  const tab = await binding.open();
  expect(await bridge.evaluate(tab, "location.href")).toBe("value");
  expect(sendSessionRequest).toHaveBeenCalledWith(
    "executeCdp",
    expect.objectContaining({
      method: "Runtime.evaluate",
      target: { tabId: 57 },
    }),
  );
  await bridge.mark(tab, "handoff");
  expect(sendSessionRequest).toHaveBeenCalledWith("markTab", { tabId: 57, status: "handoff" });
  metadata.turn_id = "second";
  expect(bridge.bind(browser).owner).toBe("chat-1");
  expect(() => bridge.bind({ ...browser })).toThrow("different session");
  metadata.operon_session_id = "chat-2";
  expect(() => bridge.bind(browser)).toThrow("different session");
  Object.assign(metadata, { operon_session_id: "chat-1", thread_source: "subagent", thread_id: "sub-1" });
  expect(() => bridge.bind(browser)).toThrow("different session");
});

it("buffers an early download only for the correct session and job", async () => {
  const job = "23c0704d-c925-48e0-9097-79f781745a24";
  const url = "https://www.midjourney.com/jobs/" + job + "?index=0";
  const metadata = { session_id: "provider", operon_session_id: "chat-1", turn_id: "first" };
  vi.stubGlobal("nodeRepl", { requestMeta: { "x-codex-turn-metadata": metadata } });
  const off = vi.fn();
  const sendSessionRequest = vi.fn(async (method: string) => {
    if (method === "createTab") return { id: 58 };
    return { result: { value: url } };
  });
  const onDownloadChange = vi.fn((cb: (change: Record<string, string>) => void) => {
    cb({ session_id: "chat-2", url, filename: "wrong", status: "complete" });
    cb({ session_id: "chat-1", url: "https://example.com/", filename: "other", status: "complete" });
    cb({ session_id: "chat-1", url, filename: "right", status: "complete" });
    return off;
  });
  const browser = new Browser({
    conn: { sendSessionRequest, onDownloadChange, onCdpEvent: () => () => {} },
    info: { id: "iab", name: "iab", type: "iab", capabilities: {} },
    socketPath: "/tmp/test",
  } as never);
  installSiteAdapterBridge();
  const bridge: SiteAdapterBridge = Reflect.get(globalThis, SITE_ADAPTER_BRIDGE_KEY);
  const tab = await bridge.bind(browser).open();
  await expect(bridge.trackDownload(tab, "other")).rejects.toThrow("Unexpected");
  const tracker = await bridge.trackDownload(tab, job);
  expect(sendSessionRequest).toHaveBeenCalledWith("allowDownload", { url, tabId: 58, fromPage: true });
  await expect(tracker.wait(500)).resolves.toBe("right");
  expect(off).toHaveBeenCalledOnce();
  await expect(bridge.input(tab, "Runtime.evaluate", {})).rejects.toThrow("Unsupported");
});
