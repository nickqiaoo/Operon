// @vitest-environment node
import { describe, expect, it } from "vitest";
import { bindTab } from "../computer-use/cua/browsers.ts";
import { CuaOutput } from "../computer-use/cua/output.ts";
import { Browser } from "./sdk/index.ts";

/**
 * `cua` adds its reading methods to the tabs this SDK makes. Those are proxies
 * over classes with private fields, so what is worth checking is that a tab goes
 * on working as one afterwards.
 */
function realTab() {
  const requests: Array<{ method: string; params: unknown }> = [];
  const conn = {
    sendSessionRequest: async (method: string, params: unknown) => {
      requests.push({ method, params });
      if (method === "createTab") return { id: 7 };
      if (method === "getTabs") return [{ id: 7, title: "T", url: "https://a.example/" }];
      return {};
    },
    onCdpEvent: () => () => {},
    onDownloadChange: () => () => {},
    close: () => {},
  } as never;
  const browser = new Browser({
    conn,
    info: {
      id: "iab",
      name: "Operon",
      type: "iab",
      capabilities: {},
      apiSupportOverrides: { "BrowserUser.claimTab": true, "Tabs.finalize": true },
    },
    socketPath: "/tmp/x",
  } as never);
  return { browser, requests };
}

describe("a tab bound by cua", () => {
  it("keeps the SDK's members, private state included", async () => {
    const { browser, requests } = realTab();
    const tab = bindTab((await browser.tabs.new()) as never, new CuaOutput({ core: "" })) as unknown as {
      id: string;
      playwright: object;
      title(): Promise<string | undefined>;
      close(): Promise<void>;
      getAXState(): Promise<string>;
    };
    expect(tab.id).toBe("7");
    expect(typeof tab.playwright).toBe("object");
    expect(typeof tab.getAXState).toBe("function");
    await tab.close();
    expect(requests.map(({ method }) => method)).toContain("closeTab");
  });

  it("can be handed back to the browser to keep", async () => {
    const { browser, requests } = realTab();
    const tab = bindTab((await browser.tabs.new()) as never, new CuaOutput({ core: "" }));
    await browser.tabs.finalize({ keep: [{ tab: tab as never, status: "deliverable" }] });
    expect(requests.find(({ method }) => method === "finalizeTabs")?.params)
      .toEqual({ keep: [{ tabId: 7, status: "deliverable" }] });
  });
});
