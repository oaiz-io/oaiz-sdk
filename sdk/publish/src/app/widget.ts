import type { OaizError } from "./response";

/** The MCP Apps protocol revision the widget speaks in `ui/initialize`. */
const MCP_APPS_PROTOCOL_VERSION = "2026-01-26";

const JSONRPC_METHOD_NOT_FOUND = -32601;

const NO_HOST: OaizError = {
  message: "connectWidget runs inside an agent client's frame, and this page has no parent frame.",
  code: "widget-no-host",
  hints: [],
};

/** Resolves to `data` on success, or to `error` with `data` null; it never throws. */
export type OaizWidgetResponse<T> =
  | { data: T; error: null }
  | { data: null; error: OaizError };

/** How the widget names itself to the host in `ui/initialize`. */
export interface OaizWidgetOptions {
  name?: string;
  version?: string;
}

/** What the host tells the widget about where it renders. The host may send other fields too. */
export interface OaizWidgetHostContext {
  [key: string]: unknown;
  theme?: "light" | "dark";
  locale?: string;
  timeZone?: string;
  displayMode?: string;
  platform?: "web" | "desktop" | "mobile";
}

/** A tool's answer: `text` is what the tool returned, and `value` is that text parsed as JSON, or `null` when it is not JSON. */
export interface OaizWidgetToolText {
  text: string;
  value: unknown;
}

/** A tool result the host sends, such as the answer of the call that opened the widget. */
export interface OaizWidgetToolResult extends OaizWidgetToolText {
  isError: boolean;
}

/** A widget connected to the agent client that renders it. */
export interface OaizWidget {
  /** The host's context, with every change the host has sent merged in. */
  readonly hostContext: OaizWidgetHostContext;
  /** The latest tool arguments the host sent, first those of the call that opened the widget. */
  readonly toolInput: Record<string, unknown> | null;
  /** The latest tool result the host sent, first the answer of the call that opened the widget. */
  readonly toolResult: OaizWidgetToolResult | null;
  /** Calls `listener` with each tool input the host sends, and answers the function that removes it. */
  onToolInput(listener: (input: Record<string, unknown>) => void): () => void;
  /** Calls `listener` with each tool result the host sends, and answers the function that removes it. */
  onToolResult(listener: (result: OaizWidgetToolResult) => void): () => void;
  /** Calls `listener` with the merged context after each change, and answers the function that removes it. */
  onHostContextChanged(listener: (context: OaizWidgetHostContext) => void): () => void;
  /**
   * Calls one of the app's MCP tools through the host. A result the tool marks as an error answers
   * `widget-tool-error` with the tool's text, a host refusal answers `widget-host-refused`, and
   * arguments the browser cannot copy into a message answer `widget-request-invalid`. Never throws.
   */
  callTool(name: string, args?: Record<string, unknown>): Promise<OaizWidgetResponse<OaizWidgetToolText>>;
}

type JsonRpcId = string | number;

interface JsonRpcErrorBody {
  code: number;
  message: string;
}

interface WidgetAnswer {
  result?: unknown;
  error?: OaizError;
}

type Listener<T> = (value: T) => void;

/** Shared by every bridge on the page, so two bridges never wait on the same id. */
let nextRequestId = 1;

/**
 * Connects a widget to the agent client (an MCP Apps host) that renders it: performs the
 * `ui/initialize` handshake, follows the tool input, tool result and host context, reports the
 * page's size and applies the host's theme. Resolves once the host answers `ui/initialize`; never
 * throws.
 */
export async function connectWidget(options: OaizWidgetOptions = {}): Promise<OaizWidgetResponse<OaizWidget>> {
  if (typeof window === "undefined" || !window.parent || window.parent === window) {
    return { data: null, error: NO_HOST };
  }
  const bridge = new WidgetBridge(window.parent);
  const answer = await bridge.request("ui/initialize", {
    appInfo: { name: options.name ?? "oaiz-widget", version: options.version ?? "0.0.0" },
    appCapabilities: {},
    protocolVersion: MCP_APPS_PROTOCOL_VERSION,
  });
  if (answer.error) {
    bridge.close();
    return { data: null, error: answer.error };
  }
  const initialized = isObject(answer.result) ? answer.result : {};
  bridge.mergeHostContext(isObject(initialized.hostContext) ? initialized.hostContext : {});
  bridge.notify("ui/notifications/initialized", {});
  bridge.observeSize();
  return { data: bridge, error: null };
}

class WidgetBridge implements OaizWidget {
  hostContext: OaizWidgetHostContext = {};
  toolInput: Record<string, unknown> | null = null;
  toolResult: OaizWidgetToolResult | null = null;

  private readonly pending = new Map<JsonRpcId, (answer: WidgetAnswer) => void>();
  private readonly toolInputListeners = new Set<Listener<Record<string, unknown>>>();
  private readonly toolResultListeners = new Set<Listener<OaizWidgetToolResult>>();
  private readonly contextListeners = new Set<Listener<OaizWidgetHostContext>>();
  private lastSize = { width: -1, height: -1 };
  private readonly onMessage = (event: MessageEvent) => this.receive(event);

  constructor(private readonly host: Window) {
    window.addEventListener("message", this.onMessage);
  }

  onToolInput(listener: Listener<Record<string, unknown>>): () => void {
    return subscribe(this.toolInputListeners, listener);
  }

  onToolResult(listener: Listener<OaizWidgetToolResult>): () => void {
    return subscribe(this.toolResultListeners, listener);
  }

  onHostContextChanged(listener: Listener<OaizWidgetHostContext>): () => void {
    return subscribe(this.contextListeners, listener);
  }

  async callTool(name: string, args: Record<string, unknown> = {}): Promise<OaizWidgetResponse<OaizWidgetToolText>> {
    const answer = await this.request("tools/call", { name, arguments: args });
    if (answer.error) return { data: null, error: answer.error };
    const result = toolResultFrom(answer.result);
    if (result.isError) {
      return { data: null, error: { message: result.text, code: "widget-tool-error", hints: [] } };
    }
    return { data: { text: result.text, value: result.value }, error: null };
  }

  request(method: string, params: Record<string, unknown>): Promise<WidgetAnswer> {
    const id = nextRequestId++;
    return new Promise((resolve) => {
      this.pending.set(id, resolve);
      try {
        this.post({ jsonrpc: "2.0", id, method, params });
      } catch (cause) {
        this.pending.delete(id);
        const message = cause instanceof Error ? cause.message : String(cause);
        resolve({ error: { message, code: "widget-request-invalid", hints: [] } });
      }
    });
  }

  notify(method: string, params: Record<string, unknown>): void {
    this.post({ jsonrpc: "2.0", method, params });
  }

  close(): void {
    window.removeEventListener("message", this.onMessage);
  }

  mergeHostContext(change: Record<string, unknown>): void {
    this.hostContext = { ...this.hostContext, ...change };
    const theme = this.hostContext.theme;
    if (theme === "light" || theme === "dark") {
      const html = document.documentElement;
      html.classList.toggle("dark", theme === "dark");
      html.style.colorScheme = theme;
    }
  }

  /** Reports the page's size whenever it changes, so the host can fit its frame to the content. */
  observeSize(): void {
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => this.reportSize());
    observer.observe(document.documentElement);
    // A page whose <html> is as tall as the frame (`height: 100%`) grows only in <body>.
    if (document.body) observer.observe(document.body);
  }

  private reportSize(): void {
    const html = document.documentElement;
    // Measuring at max-content gives the content's height rather than the frame's.
    const height = html.style.height;
    html.style.height = "max-content";
    const size = { width: Math.ceil(window.innerWidth), height: Math.ceil(html.getBoundingClientRect().height) };
    html.style.height = height;
    if (size.width === this.lastSize.width && size.height === this.lastSize.height) return;
    this.lastSize = size;
    this.notify("ui/notifications/size-changed", size);
  }

  private post(message: Record<string, unknown>): void {
    // The widget cannot know the origin of the host's sandbox frame, so it posts to its parent frame whatever that origin is.
    this.host.postMessage(message, "*");
  }

  private receive(event: MessageEvent): void {
    if (event.source !== this.host) return;
    const message: unknown = event.data;
    if (!isObject(message) || message.jsonrpc !== "2.0") return;
    const id = message.id;
    const hasId = typeof id === "string" || typeof id === "number";
    if (typeof message.method === "string") {
      if (hasId) this.answerRequest(id, message.method);
      else this.handleNotification(message.method, isObject(message.params) ? message.params : {});
      return;
    }
    if (!hasId) return;
    const resolve = this.pending.get(id);
    if (!resolve) return;
    if (isJsonRpcError(message.error)) {
      this.pending.delete(id);
      resolve({ error: hostRefused(message.error) });
    } else if ("result" in message) {
      this.pending.delete(id);
      resolve({ result: message.result });
    }
  }

  private answerRequest(id: JsonRpcId, method: string): void {
    if (method === "ui/resource-teardown" || method === "ping") {
      this.post({ jsonrpc: "2.0", id, result: {} });
      return;
    }
    this.post({ jsonrpc: "2.0", id, error: { code: JSONRPC_METHOD_NOT_FOUND, message: `Method not found: ${method}` } });
  }

  private handleNotification(method: string, params: Record<string, unknown>): void {
    switch (method) {
      case "ui/notifications/tool-input": {
        const input = isObject(params.arguments) ? params.arguments : {};
        this.toolInput = input;
        emit(this.toolInputListeners, input);
        return;
      }
      case "ui/notifications/tool-result": {
        const result = toolResultFrom(params);
        this.toolResult = result;
        emit(this.toolResultListeners, result);
        return;
      }
      case "ui/notifications/host-context-changed":
        this.mergeHostContext(params);
        emit(this.contextListeners, this.hostContext);
        return;
    }
  }
}

function subscribe<T>(listeners: Set<Listener<T>>, listener: Listener<T>): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function emit<T>(listeners: Set<Listener<T>>, value: T): void {
  for (const listener of [...listeners]) listener(value);
}

/** Joins a `CallToolResult`'s text content, and parses it as JSON when it is JSON. */
function toolResultFrom(result: unknown): OaizWidgetToolResult {
  const body = isObject(result) ? result : {};
  const content = Array.isArray(body.content) ? body.content : [];
  const text = content
    .filter((item): item is { type: "text"; text: string } => isObject(item) && item.type === "text" && typeof item.text === "string")
    .map((item) => item.text)
    .join("\n");
  return { text, value: parseJson(text), isError: body.isError === true };
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function hostRefused(error: JsonRpcErrorBody): OaizError {
  return { message: error.message, code: "widget-host-refused", hints: [] };
}

function isJsonRpcError(value: unknown): value is JsonRpcErrorBody {
  return isObject(value) && typeof value.code === "number" && typeof value.message === "string";
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
