/**
 * Page-side WebMCP polyfill injected into webview-sandboxed MCP Apps (panels,
 * fullscreen, and global entrypoints). Provides `navigator.modelContext` and
 * `document.modelContext` when the runtime does not implement native WebMCP,
 * plus an internal host symbol (`Symbol.for('operon.webmcp')`) that the
 * browser-use SDK queries and invokes over CDP.
 */
export const WEBMCP_SHIM_SCRIPT = `(function () {
  if ('modelContext' in navigator) return;

  const NAME_RE = /^[A-Za-z0-9_.-]{1,64}$/;
  const MAX_TOOLS = 100;
  const documentId = crypto.randomUUID();
  let seq = 0;

  const entries = new Map();
  const byRegId = new Map();

  function isPlainObject(value) {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
    const proto = Object.getPrototypeOf(value);
    return proto === Object.prototype || proto === null;
  }

  function validateTool(tool) {
    if (typeof tool !== 'object' || tool === null) {
      throw new TypeError('Invalid WebMCP tool: tool must be an object');
    }
    if (typeof tool.name !== 'string' || !NAME_RE.test(tool.name)) {
      throw new TypeError('Invalid WebMCP tool: name must match /^[A-Za-z0-9_.-]{1,64}$/');
    }
    if (typeof tool.description !== 'string' || tool.description.trim().length === 0) {
      throw new TypeError('Invalid WebMCP tool: description must be a non-empty string');
    }
    if (typeof tool.execute !== 'function') {
      throw new TypeError('Invalid WebMCP tool: execute must be a function');
    }
    if (tool.inputSchema !== undefined && !isPlainObject(tool.inputSchema)) {
      throw new TypeError('Invalid WebMCP tool: inputSchema must be a plain object');
    }
    if (tool.title !== undefined && typeof tool.title !== 'string') {
      throw new TypeError('Invalid WebMCP tool: title must be a string');
    }
    if (
      tool.annotations !== undefined &&
      (typeof tool.annotations !== 'object' || tool.annotations === null || Array.isArray(tool.annotations))
    ) {
      throw new TypeError('Invalid WebMCP tool: annotations must be an object');
    }
  }

  function addEntry(tool) {
    validateTool(tool);
    if (entries.has(tool.name)) {
      throw new Error('WebMCP tool "' + tool.name + '" is already registered');
    }
    if (entries.size >= MAX_TOOLS) {
      throw new Error('WebMCP tool limit (100) reached');
    }
    const registrationId = documentId + ':' + (++seq);
    const readOnly = tool.annotations?.readOnlyHint === true;
    const record = { tool, registrationId, readOnly };
    entries.set(tool.name, record);
    byRegId.set(registrationId, record);
    return record;
  }

  class ModelContext extends EventTarget {
    registerTool(tool) {
      addEntry(tool);
      const name = tool.name;
      this.dispatchEvent(new Event('toolchange'));
      return { unregister: () => ctx.unregisterTool(name) };
    }

    unregisterTool(name) {
      const record = entries.get(name);
      if (!record) return;
      entries.delete(name);
      byRegId.delete(record.registrationId);
      this.dispatchEvent(new Event('toolchange'));
    }

    provideContext(options) {
      entries.clear();
      byRegId.clear();
      if (!options || typeof options !== 'object' || !Array.isArray(options.tools)) {
        throw new TypeError('Invalid WebMCP tool: provideContext expects { tools: [...] }');
      }
      try {
        for (const tool of options.tools) {
          addEntry(tool);
        }
      } catch (err) {
        entries.clear();
        byRegId.clear();
        throw err;
      }
      this.dispatchEvent(new Event('toolchange'));
    }

    clearContext() {
      if (entries.size === 0) return;
      entries.clear();
      byRegId.clear();
      this.dispatchEvent(new Event('toolchange'));
    }
  }

  const ctx = new ModelContext();

  function list() {
    const tools = [];
    for (const record of entries.values()) {
      const item = {
        name: record.tool.name,
        description: record.tool.description,
        input_schema: record.tool.inputSchema ?? { type: 'object', properties: {} },
        read_only: record.readOnly,
        registration_id: record.registrationId,
      };
      if (record.tool.title !== undefined) item.title = record.tool.title;
      tools.push(item);
    }
    return { documentId, tools };
  }

  async function invoke(registrationId, inputJson, timeoutMs) {
    const record = byRegId.get(registrationId);
    if (!record) throw new Error('OPERON_WEBMCP_STALE');
    const input = JSON.parse(inputJson);
    const client = { requestUserInteraction: async (cb) => cb() };
    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => {
        reject(new Error('WebMCP tool "' + record.tool.name + '" timed out after ' + timeoutMs + 'ms'));
      }, timeoutMs);
    });
    let result;
    try {
      result = await Promise.race([
        Promise.resolve().then(() => record.tool.execute(input, client)),
        timeout,
      ]);
    } finally {
      clearTimeout(timer);
    }
    const normalized = result === undefined ? null : result;
    let serialized;
    try {
      serialized = JSON.stringify(normalized);
    } catch {
      throw new Error('WebMCP tool "' + record.tool.name + '" returned a value that is not JSON-serializable');
    }
    if (typeof serialized !== 'string') {
      throw new Error('WebMCP tool "' + record.tool.name + '" returned a value that is not JSON-serializable');
    }
    return serialized;
  }

  Object.defineProperty(Navigator.prototype, 'modelContext', {
    get: () => ctx,
    configurable: true,
  });
  Object.defineProperty(Document.prototype, 'modelContext', {
    get: () => ctx,
    configurable: true,
  });
  Object.defineProperty(globalThis, Symbol.for('operon.webmcp'), {
    value: Object.freeze({ list, invoke }),
    enumerable: false,
    configurable: true,
  });
})();`
