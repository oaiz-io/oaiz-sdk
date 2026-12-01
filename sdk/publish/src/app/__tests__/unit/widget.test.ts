import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";

import { connectWidget, type OaizWidget } from "../../index";

type MessageListener = (event: { data: unknown; source: unknown }) => void;

interface FakeHtml {
  classes: Set<string>;
  classList: { toggle(name: string, force: boolean): void };
  style: { height: string; colorScheme?: string };
  height: number;
  getBoundingClientRect(): { height: number };
}

let parent: { postMessage: Mock };
let listeners: Set<MessageListener>;
let html: FakeHtml;
let body: object;
let resize: (() => void) | null;
let observed: unknown[];

beforeEach(() => {
  parent = { postMessage: vi.fn() };
  listeners = new Set();
  resize = null;
  observed = [];
  const classes = new Set<string>();
  html = {
    classes,
    classList: {
      toggle: (name, force) => {
        if (force) classes.add(name);
        else classes.delete(name);
      },
    },
    style: { height: "" },
    height: 300,
    getBoundingClientRect() {
      return { height: this.style.height === "max-content" ? this.height : 600 };
    },
  };
  vi.stubGlobal("window", {
    parent,
    innerWidth: 480,
    addEventListener: (type: string, listener: MessageListener) => {
      if (type === "message") listeners.add(listener);
    },
    removeEventListener: (type: string, listener: MessageListener) => {
      if (type === "message") listeners.delete(listener);
    },
  });
  body = {};
  vi.stubGlobal("document", { documentElement: html, body });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: () => void) {
        resize = callback;
      }
      observe(target: unknown): void {
        observed.push(target);
      }
    },
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function sent(): Array<Record<string, unknown>> {
  return parent.postMessage.mock.calls.map(([message]) => message as Record<string, unknown>);
}

function last(): Record<string, unknown> {
  const messages = sent();
  return messages[messages.length - 1]!;
}

function deliver(data: unknown, source: unknown = parent): void {
  for (const listener of [...listeners]) listener({ data, source });
}

async function connected(hostContext: Record<string, unknown> = { theme: "dark", locale: "sv-SE" }): Promise<OaizWidget> {
  const pending = connectWidget({ name: "pipeline", version: "1.0.0" });
  deliver({
    jsonrpc: "2.0",
    id: last().id,
    result: {
      protocolVersion: "2026-01-26",
      hostInfo: { name: "host", version: "1" },
      hostCapabilities: { serverTools: {} },
      hostContext,
    },
  });
  const { data, error } = await pending;
  expect(error).toBeNull();
  return data!;
}

describe("connectWidget", () => {
  it("sends ui/initialize, then initialized only after the host answers", async () => {
    const pending = connectWidget({ name: "pipeline", version: "1.0.0" });
    const id = sent()[0]!.id;

    expect(sent()).toEqual([
      {
        jsonrpc: "2.0",
        id,
        method: "ui/initialize",
        params: {
          appInfo: { name: "pipeline", version: "1.0.0" },
          appCapabilities: {},
          protocolVersion: "2026-01-26",
        },
      },
    ]);
    expect(parent.postMessage.mock.calls[0]![1]).toBe("*");
    expect(observed).toEqual([]);

    deliver({ jsonrpc: "2.0", id, result: { hostContext: { theme: "dark", locale: "sv-SE" } } });
    const { data, error } = await pending;

    expect(error).toBeNull();
    expect(sent()[1]).toEqual({ jsonrpc: "2.0", method: "ui/notifications/initialized", params: {} });
    expect(data!.hostContext).toEqual({ theme: "dark", locale: "sv-SE" });
    expect(html.classes.has("dark")).toBe(true);
    expect(html.style.colorScheme).toBe("dark");
  });

  it("answers widget-no-host without a parent frame", async () => {
    const self: Record<string, unknown> = { addEventListener: vi.fn() };
    self.parent = self;
    vi.stubGlobal("window", self);

    const { data, error } = await connectWidget();

    expect(data).toBeNull();
    expect(error?.code).toBe("widget-no-host");
  });

  it("answers widget-host-refused when the host refuses ui/initialize", async () => {
    const pending = connectWidget();
    deliver({ jsonrpc: "2.0", id: sent()[0]!.id, error: { code: -32603, message: "no apps here" } });

    const { data, error } = await pending;

    expect(data).toBeNull();
    expect(error).toEqual({ message: "no apps here", code: "widget-host-refused", hints: [] });
    expect(sent()).toHaveLength(1);
    expect(listeners.size).toBe(0);
  });

  it("keeps the latest tool input and tool result and tells listeners", async () => {
    const widget = await connected();
    const inputs: unknown[] = [];
    const results: unknown[] = [];
    widget.onToolInput((input) => inputs.push(input));
    const stop = widget.onToolResult((result) => results.push(result));

    deliver({ jsonrpc: "2.0", method: "ui/notifications/tool-input", params: { arguments: { stage: "won" } } });
    deliver({
      jsonrpc: "2.0",
      method: "ui/notifications/tool-result",
      params: { content: [{ type: "text", text: '[{"id":1}]' }], isError: false },
    });
    stop();
    deliver({
      jsonrpc: "2.0",
      method: "ui/notifications/tool-result",
      params: { content: [{ type: "text", text: "no deals" }] },
    });

    expect(inputs).toEqual([{ stage: "won" }]);
    expect(widget.toolInput).toEqual({ stage: "won" });
    expect(results).toEqual([{ text: '[{"id":1}]', value: [{ id: 1 }], isError: false }]);
    expect(widget.toolResult).toEqual({ text: "no deals", value: null, isError: false });
  });

  it("merges host context changes and applies the theme", async () => {
    const widget = await connected();
    const contexts: unknown[] = [];
    widget.onHostContextChanged((context) => contexts.push(context));

    deliver({ jsonrpc: "2.0", method: "ui/notifications/host-context-changed", params: { theme: "light" } });

    expect(contexts).toEqual([{ theme: "light", locale: "sv-SE" }]);
    expect(widget.hostContext).toEqual({ theme: "light", locale: "sv-SE" });
    expect(html.classes.has("dark")).toBe(false);
    expect(html.style.colorScheme).toBe("light");
  });

  it("keeps a host context's __proto__ key as data and applies only a light or dark theme", async () => {
    const widget = await connected({ theme: "light" });

    deliver({
      jsonrpc: "2.0",
      method: "ui/notifications/host-context-changed",
      params: JSON.parse('{"__proto__": {"polluted": true}, "theme": "dark; color: red"}'),
    });

    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.getPrototypeOf(widget.hostContext)).toBe(Object.prototype);
    expect(widget.hostContext.theme).toBe("dark; color: red");
    expect(html.classes.has("dark")).toBe(false);
    expect(html.style.colorScheme).toBe("light");
  });

  describe("callTool", () => {
    it("sends tools/call and matches each answer to its request by id", async () => {
      const widget = await connected();

      const first = widget.callTool("show_pipeline", { stage: "open" });
      const firstId = last().id;
      const second = widget.callTool("count_deals");
      const secondId = last().id;
      expect(sent().slice(-2)).toEqual([
        { jsonrpc: "2.0", id: firstId, method: "tools/call", params: { name: "show_pipeline", arguments: { stage: "open" } } },
        { jsonrpc: "2.0", id: secondId, method: "tools/call", params: { name: "count_deals", arguments: {} } },
      ]);
      expect(firstId).not.toBe(secondId);

      deliver({ jsonrpc: "2.0", id: secondId, result: { content: [{ type: "text", text: "3" }], isError: false } });
      deliver({ jsonrpc: "2.0", id: firstId, result: { content: [{ type: "text", text: '{"deals":[]}' }], isError: false } });

      expect(await first).toEqual({ data: { text: '{"deals":[]}', value: { deals: [] } }, error: null });
      expect(await second).toEqual({ data: { text: "3", value: 3 }, error: null });
    });

    it("answers the text with a null value when the text is not JSON", async () => {
      const widget = await connected();

      const pending = widget.callTool("show_pipeline");
      deliver({ jsonrpc: "2.0", id: last().id, result: { content: [{ type: "text", text: "No deals yet." }] } });

      expect(await pending).toEqual({ data: { text: "No deals yet.", value: null }, error: null });
    });

    it("answers widget-tool-error with the tool's text for a result marked isError", async () => {
      const widget = await connected();

      const pending = widget.callTool("move_deal", { id: 9 });
      deliver({ jsonrpc: "2.0", id: last().id, result: { content: [{ type: "text", text: "deal 9 not found" }], isError: true } });

      expect(await pending).toEqual({
        data: null,
        error: { message: "deal 9 not found", code: "widget-tool-error", hints: [] },
      });
    });

    it("answers widget-host-refused for a JSON-RPC error", async () => {
      const widget = await connected();

      const pending = widget.callTool("move_deal");
      deliver({ jsonrpc: "2.0", id: last().id, error: { code: -32602, message: "Unknown tool" } });

      expect(await pending).toEqual({
        data: null,
        error: { message: "Unknown tool", code: "widget-host-refused", hints: [] },
      });
    });

    it("answers widget-request-invalid for arguments the browser cannot copy", async () => {
      const widget = await connected();
      parent.postMessage.mockImplementationOnce(() => {
        throw new Error("could not be cloned");
      });

      expect(await widget.callTool("move_deal", { then: () => undefined })).toEqual({
        data: null,
        error: { message: "could not be cloned", code: "widget-request-invalid", hints: [] },
      });
    });

    it("keeps the answers of two widgets on one page apart", async () => {
      const first = await connected();
      const second = await connected();

      const fromFirst = first.callTool("count_deals");
      const firstId = last().id;
      const fromSecond = second.callTool("count_deals");
      const secondId = last().id;
      expect(firstId).not.toBe(secondId);

      deliver({ jsonrpc: "2.0", id: secondId, result: { content: [{ type: "text", text: "2" }] } });
      deliver({ jsonrpc: "2.0", id: firstId, result: { content: [{ type: "text", text: "1" }] } });

      expect(await fromFirst).toEqual({ data: { text: "1", value: 1 }, error: null });
      expect(await fromSecond).toEqual({ data: { text: "2", value: 2 }, error: null });
    });
  });

  it("ignores messages from any source other than the parent, and data that is not JSON-RPC 2.0", async () => {
    const widget = await connected();
    const pending = widget.callTool("show_pipeline");
    const id = last().id;
    const before = sent().length;

    deliver({ jsonrpc: "2.0", method: "ui/notifications/tool-input", params: { arguments: { x: 1 } } }, { postMessage: vi.fn() });
    deliver({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: "forged" }] } }, {});
    deliver({ method: "ui/notifications/tool-input", params: { arguments: { x: 2 } } });
    deliver({ jsonrpc: "1.0", id, result: { content: [{ type: "text", text: "old" }] } });
    deliver("not an object");
    deliver({ jsonrpc: "2.0", id: 999, result: {} });

    expect(widget.toolInput).toBeNull();
    expect(sent()).toHaveLength(before);

    deliver({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: "real" }] } });
    expect(await pending).toEqual({ data: { text: "real", value: null }, error: null });
  });

  it("reports the content size from a ResizeObserver on <html> and <body>, once per change", async () => {
    await connected();
    expect(observed).toEqual([html, body]);
    const before = sent().length;

    resize!();
    resize!();
    html.height = 420;
    resize!();

    expect(sent().slice(before)).toEqual([
      { jsonrpc: "2.0", method: "ui/notifications/size-changed", params: { width: 480, height: 300 } },
      { jsonrpc: "2.0", method: "ui/notifications/size-changed", params: { width: 480, height: 420 } },
    ]);
    expect(html.style.height).toBe("");
  });

  it("answers ui/resource-teardown and ping, and refuses other requests", async () => {
    await connected();

    deliver({ jsonrpc: "2.0", id: "t1", method: "ui/resource-teardown", params: {} });
    expect(last()).toEqual({ jsonrpc: "2.0", id: "t1", result: {} });

    deliver({ jsonrpc: "2.0", id: 7, method: "ping" });
    expect(last()).toEqual({ jsonrpc: "2.0", id: 7, result: {} });

    deliver({ jsonrpc: "2.0", id: 8, method: "tools/list", params: {} });
    expect(last()).toEqual({ jsonrpc: "2.0", id: 8, error: { code: -32601, message: "Method not found: tools/list" } });
  });

  it("makes no network call", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const widget = await connected();

    const pending = widget.callTool("show_pipeline");
    deliver({ jsonrpc: "2.0", id: last().id, result: { content: [] } });
    await pending;

    expect(fetchMock).not.toHaveBeenCalled();
  });
});
