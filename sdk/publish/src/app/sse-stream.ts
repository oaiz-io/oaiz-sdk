import type { RawRequest } from "./raw-request";
import { failure, failureFrom, failureFromBody, type OaizResponse } from "./response";

/** Opens one SSE request with this client's credential. */
export type OpenStream = (request: RawRequest, body?: unknown, signal?: AbortSignal) => Promise<Response>;

/** One named frame's JSON payload and its `id`. */
export interface SseFrame<T> {
  name: string;
  data: T;
  id?: string;
}

/** Splits an SSE byte stream into the selected named frames. A frame cut off at the end is dropped. */
export class SseFrames<T> {
  private readonly decoder = new TextDecoder();
  private readonly names: ReadonlySet<string>;
  private buffer = "";

  constructor(eventNames: string | readonly string[]) {
    this.names = new Set(typeof eventNames === "string" ? [eventNames] : eventNames);
  }

  *push(bytes?: Uint8Array): Generator<SseFrame<T>> {
    this.buffer += this.decoder.decode(bytes, { stream: bytes !== undefined });
    // A read that ends in `\r` may be the first half of `\r\n`; keep it raw for the next read.
    const held = bytes !== undefined && this.buffer.endsWith("\r") ? "\r" : "";
    const text = held ? this.buffer.slice(0, -1) : this.buffer;
    const blocks = text.replace(/\r\n?/g, "\n").split("\n\n");
    this.buffer = (blocks.pop() ?? "") + held;
    for (const block of blocks) {
      let name = "";
      let id: string | undefined;
      const data: string[] = [];
      for (const line of block.split("\n")) {
        const colon = line.indexOf(":");
        if (colon === 0) continue;
        const field = colon < 0 ? line : line.slice(0, colon);
        const raw = colon < 0 ? "" : line.slice(colon + 1);
        const value = raw.startsWith(" ") ? raw.slice(1) : raw;
        if (field === "event") name = value;
        if (field === "id") id = value;
        if (field === "data") data.push(value);
      }
      if (this.names.has(name) && data.length > 0) {
        yield { name, data: JSON.parse(data.join("\n")) as T, id };
      }
    }
  }
}

/**
 * Opens one SSE request and yields its `eventName` frames until `isLast` holds for one or the
 * stream ends. A refusal yields one failure with its `error.code`. Other failures have status 0.
 * Callers that reopen a stream can handle a read-side disconnect as a close. Stopping early cancels the stream.
 */
export async function* readSseStream<T>(
  open: OpenStream,
  request: RawRequest,
  body: unknown,
  signal: AbortSignal | undefined,
  eventName: string | readonly string[],
  isLast?: (data: T) => boolean,
  options?: { closeOnReadError?: boolean; requireFrame?: boolean },
): AsyncGenerator<OaizResponse<SseFrame<T>>> {
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  try {
    signal?.throwIfAborted();
    const response = await open(request, body, signal);
    if (!response.ok) {
      const refusal = await response.json().catch(() => ({}));
      yield failureFromBody(response.status, response.statusText, refusal);
      return;
    }
    if (response.body === null) {
      if (options?.requireFrame) yield emptyStreamFailure();
      return;
    }
    reader = response.body.getReader();
    let receivedFrame = false;
    const frames = new SseFrames<T>(eventName);
    while (true) {
      const chunk = await reader.read().catch((error: unknown) => {
        if (options?.closeOnReadError) return undefined;
        throw error;
      });
      if (chunk === undefined) return;
      const { done, value } = chunk;
      for (const frame of frames.push(done ? undefined : value)) {
        receivedFrame = true;
        yield { data: frame, error: null, count: null, status: 200 };
        if (isLast?.(frame.data)) return;
      }
      if (done) {
        if (options?.requireFrame && !receivedFrame && !signal?.aborted) yield emptyStreamFailure();
        return;
      }
    }
  } catch (error) {
    yield failureFrom(error);
  } finally {
    if (reader) {
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  }
}

function emptyStreamFailure(): OaizResponse<never> {
  return failure(0, { code: "empty-sse-stream", message: "The server closed the event stream before sending a frame.", hints: [] });
}
