import { cdp } from "./internals.ts";

export interface WebMcpTools {
  call(name: string, input?: unknown, options?: { timeoutMs?: number }): Promise<unknown>;
  description(): string;
}

interface RawWebMcpTool {
  name: string;
  title?: string;
  description: string;
  input_schema: Record<string, unknown>;
  read_only: boolean;
  registration_id: string;
}

interface RawWebMcpList {
  documentId: string;
  tools: RawWebMcpTool[];
}

interface EvaluateResult {
  result?: { value?: unknown };
  exceptionDetails?: {
    text?: string;
    exception?: { description?: string };
  };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isRawWebMcpTool(value: unknown): value is RawWebMcpTool {
  if (!isPlainObject(value)) return false;
  return (
    typeof value.name === "string"
    && (value.title === undefined || typeof value.title === "string")
    && typeof value.description === "string"
    && isPlainObject(value.input_schema)
    && typeof value.read_only === "boolean"
    && typeof value.registration_id === "string"
  );
}

function isRawWebMcpList(value: unknown): value is RawWebMcpList {
  if (!isPlainObject(value)) return false;
  return (
    typeof value.documentId === "string"
    && Array.isArray(value.tools)
    && value.tools.every(isRawWebMcpTool)
  );
}

function formatToolsDescription(tools: readonly RawWebMcpTool[]): string {
  if (tools.length === 0) return "No WebMCP tools are registered in this tab.";
  return tools
    .map((tool) => {
      const titlePart = tool.title ? ` (${tool.title})` : "";
      const readOnlyPart = tool.read_only ? " [read-only]" : "";
      return `${tool.name}${titlePart}${readOnlyPart}: ${tool.description}\n  input: ${JSON.stringify(tool.input_schema)}`;
    })
    .join("\n\n");
}

function clampTimeoutMs(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return 30_000;
  return Math.min(120_000, Math.max(1, Math.round(value)));
}

function buildToolset(tab: object, tools: readonly RawWebMcpTool[]): WebMcpTools {
  const byName = new Map(tools.map((tool) => [tool.name, tool.registration_id]));
  const formatted = formatToolsDescription(tools);

  const description = (): string => formatted;

  const call = async (
    name: string,
    input: unknown = {},
    options?: { timeoutMs?: number },
  ): Promise<unknown> => {
    const trimmed = name.trim();
    const regId = byName.get(trimmed);
    if (regId == null) {
      throw new Error(
        `WebMCP tool "${name}" is not available in this snapshot. Call fetchTools() again.`,
      );
    }
    const timeoutMs = clampTimeoutMs(options?.timeoutMs);
    const inputJson = JSON.stringify(input);
    const expression = `globalThis[Symbol.for('operon.webmcp')].invoke(${JSON.stringify(regId)}, ${JSON.stringify(inputJson)}, ${timeoutMs})`;
    const evaluated = await cdp<EvaluateResult>(tab, "Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (evaluated?.exceptionDetails != null) {
      const message =
        evaluated.exceptionDetails.exception?.description
        ?? evaluated.exceptionDetails.text
        ?? "unknown error";
      if (message.includes("OPERON_WEBMCP_STALE")) {
        throw new Error(
          `WebMCP tool "${trimmed}" registration is stale. Call fetchTools() again.`,
        );
      }
      const firstLine = message.split(/\r?\n/u)[0] ?? message;
      throw new Error(`WebMCP tool "${trimmed}" failed: ${firstLine}`);
    }
    const raw = evaluated?.result?.value;
    if (typeof raw !== "string") return raw;
    return JSON.parse(raw);
  };

  return Object.freeze({ description, call });
}

export function createWebMcpCapability(tab: object): {
  fetchTools(): Promise<WebMcpTools>;
} {
  return {
    async fetchTools(): Promise<WebMcpTools> {
      const evaluated = await cdp<EvaluateResult>(tab, "Runtime.evaluate", {
        expression: "globalThis[Symbol.for('operon.webmcp')]?.list() ?? null",
        returnByValue: true,
      });
      if (evaluated?.exceptionDetails != null || !isRawWebMcpList(evaluated?.result?.value)) {
        return buildToolset(tab, []);
      }
      return buildToolset(tab, evaluated.result.value.tools);
    },
  };
}
