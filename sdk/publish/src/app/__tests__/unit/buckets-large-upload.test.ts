import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BUCKET_DOWNLOAD_RANGE_BYTES } from "../../bucket-transfer";
import { createClient } from "../../index";

const API_URL = "https://api.oaiz.test";
const KEY = "oai_server_key";
const BUCKET_ID = "7e570000-0000-4000-8000-0000000000b1";
const OBJECT_ID = "7e570000-0000-4000-8000-0000000000f1";
const MiB = 1024 * 1024;
const PART = 16 * MiB;

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
}

function object(size: number) {
  return {
    objectId: OBJECT_ID,
    bucketId: BUCKET_ID,
    path: "rooms/scan.pdf",
    size,
    sha256: "a".repeat(64),
    md5: "b".repeat(32),
    crc32c: 1,
    etag: `"${"b".repeat(32)}"`,
    contentType: "application/pdf",
    textStatus: "pending",
    unitCount: null,
    createdAt: "2026-12-05T00:00:00Z",
    createdBy: "7e570000-0000-4000-8000-0000000000e1",
  };
}

interface Call {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: unknown;
}

function headersOf(init?: RequestInit): Record<string, string> {
  return Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>));
}

/**
 * A scripted upload server: it stores parts in order, answers status queries with the stored
 * offset, and lets a test fail chosen requests.
 */
function scriptedServer(size: number) {
  const calls: Call[] = [];
  let stored = 0;
  let starts = 0;
  const failures: Array<(call: Call) => Response | Error | undefined> = [];
  const handler = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    const headers = headersOf(init);
    const body = init?.body instanceof Blob ? init.body : typeof init?.body === "string" ? JSON.parse(init.body) : init?.body;
    const call: Call = { method: init?.method ?? "GET", url, headers, body };
    calls.push(call);
    for (let i = 0; i < failures.length; i++) {
      const outcome = failures[i](call);
      if (outcome !== undefined) {
        failures.splice(i, 1);
        if (outcome instanceof Error) throw outcome;
        return outcome;
      }
    }
    if (url.endsWith("/uploads/start")) {
      starts++;
      stored = 0;
      return json(201, { uploadToken: `token-${starts}`, partSize: PART, expiresAt: "2026-12-05T12:00:00Z" });
    }
    if (url.endsWith("/uploads/part")) {
      const range = headers["Content-Range"];
      if (range.startsWith("bytes */")) return json(200, { nextOffset: stored, complete: stored === size });
      const [, first, last] = /^bytes (\d+)-(\d+)\//.exec(range) ?? [];
      if (Number(first) !== stored) return json(409, { message: "offset", slug: "storage-bucket-upload-offset-mismatch" });
      stored = Number(last) + 1;
      return json(200, { nextOffset: stored, complete: stored === size });
    }
    if (url.endsWith("/uploads/complete")) {
      if (stored !== size) return json(409, { slug: "storage-bucket-upload-incomplete" });
      return json(201, object(size));
    }
    if (url.endsWith("/uploads/abort")) {
      return new Response(null, { status: 204 });
    }
    return json(404, { message: "no route" });
  };
  return { calls, handler, persistThrough: (offset: number) => { stored = offset; }, failNext: (fn: (call: Call) => Response | Error | undefined) => failures.push(fn), starts: () => starts };
}

const sizedBlob = (size: number) => new Blob([new Uint8Array(size)]);

describe("OaizBucket large upload", () => {
  const fetchMock = vi.fn<typeof fetch>();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("sends a file over 30 MiB in 16 MiB parts with the upload token and completes it", async () => {
    const size = 40 * MiB;
    const server = scriptedServer(size);
    fetchMock.mockImplementation(server.handler);
    const progress: Array<{ loaded: number; total: number }> = [];

    const result = await createClient({ url: API_URL, key: KEY })
      .bucket(BUCKET_ID)
      .upload("rooms/scan.pdf", sizedBlob(size), { onProgress: (p) => progress.push(p) });

    expect(result.error).toBeNull();
    expect(result.data?.objectId).toBe(OBJECT_ID);
    const parts = server.calls.filter((call) => call.url.endsWith("/uploads/part"));
    expect(server.calls[0]).toMatchObject({ method: "POST", body: { path: "rooms/scan.pdf", size } });
    expect(parts.map((call) => call.headers["Content-Range"])).toEqual([
      `bytes 0-${PART - 1}/${size}`,
      `bytes ${PART}-${2 * PART - 1}/${size}`,
      `bytes ${2 * PART}-${size - 1}/${size}`,
    ]);
    expect(parts.every((call) => call.method === "PUT" && call.headers["Oaiz-Upload-Token"] === "token-1")).toBe(true);
    expect(server.calls.at(-1)).toMatchObject({ body: { uploadToken: "token-1" } });
    const loaded = progress.map((p) => p.loaded);
    expect(loaded).toEqual([...loaded].sort((a, b) => a - b));
    expect(progress.at(-1)).toEqual({ loaded: size, total: size });
    expect(progress.every((p) => p.total === size)).toBe(true);
  });

  it("uploads a file of 30 MiB or less in one request", async () => {
    fetchMock.mockResolvedValueOnce(json(201, object(10)));
    const result = await createClient({ url: API_URL, key: KEY }).bucket(BUCKET_ID).upload("small.txt", sizedBlob(10));
    expect(result.error).toBeNull();
    expect(String(fetchMock.mock.calls[0][0])).toBe(`${API_URL}/storage/buckets/${BUCKET_ID}/objects/upload`);
  });

  it("starts again when the connection drops before the start response", async () => {
    const size = 40 * MiB;
    const server = scriptedServer(size);
    fetchMock.mockImplementation(server.handler);
    server.failNext((call) => call.url.endsWith("/uploads/start") ? new TypeError("response lost") : undefined);

    const result = await createClient({ url: API_URL, key: KEY }).bucket(BUCKET_ID).upload("rooms/scan.pdf", sizedBlob(size));

    expect(result.error).toBeNull();
    expect(server.calls.filter((call) => call.url.endsWith("/uploads/start"))).toHaveLength(2);
    expect(server.calls.at(-1)?.url).toMatch(/uploads\/complete$/);
  });

  it("returns the open upload limit without retrying start", async () => {
    fetchMock.mockResolvedValueOnce(json(429, {
      message: "you have reached your open upload limit",
      slug: "storage-bucket-upload-open-limit",
    }));

    const result = await createClient({ url: API_URL, key: KEY }).bucket(BUCKET_ID).upload("rooms/scan.pdf", sizedBlob(31 * MiB));

    expect(result.status).toBe(429);
    expect(result.error?.code).toBe("storage-bucket-upload-open-limit");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("resumes from an unaligned stored offset after a network break", async () => {
    vi.useFakeTimers();
    const size = 40 * MiB;
    const server = scriptedServer(size);
    fetchMock.mockImplementation(server.handler);
    let parts = 0;
    const persisted = PART + 3;
    server.failNext((call) => {
      if (!call.url.endsWith("/uploads/part") || call.headers["Content-Range"].includes("*") || ++parts !== 2) return;
      server.persistThrough(persisted);
      return new TypeError("network down after a partial write");
    });

    const pending = createClient({ url: API_URL, key: KEY }).bucket(BUCKET_ID).upload("rooms/scan.pdf", sizedBlob(size));
    await vi.runAllTimersAsync();
    const result = await pending;

    expect(result.error).toBeNull();
    const ranges = server.calls.filter((call) => call.url.endsWith("/uploads/part")).map((call) => call.headers["Content-Range"]);
    expect(ranges).toEqual([
      `bytes 0-${PART - 1}/${size}`,
      `bytes ${PART}-${2 * PART - 1}/${size}`,
      `bytes */${size}`,
      `bytes ${persisted}-${persisted + PART - 1}/${size}`,
      `bytes ${persisted + PART}-${size - 1}/${size}`,
    ]);
  });

  it("continues from the offset a status query names after an offset mismatch", async () => {
    const size = 40 * MiB;
    const server = scriptedServer(size);
    fetchMock.mockImplementation(server.handler);
    server.failNext((call) =>
      call.url.endsWith("/uploads/part") && call.headers["Content-Range"].startsWith("bytes 0-")
        ? json(409, { message: "offset", slug: "storage-bucket-upload-offset-mismatch" })
        : undefined,
    );
    const result = await createClient({ url: API_URL, key: KEY }).bucket(BUCKET_ID).upload("a.bin", sizedBlob(size));
    expect(result.error).toBeNull();
    const ranges = server.calls.filter((call) => call.url.endsWith("/uploads/part")).map((call) => call.headers["Content-Range"]);
    expect(ranges.slice(0, 3)).toEqual([`bytes 0-${PART - 1}/${size}`, `bytes */${size}`, `bytes 0-${PART - 1}/${size}`]);
  });

  it.each(["staged", "committed", "unreadable status", "expired before recovery", "expired during completion"])("checks a closed last part with %s", async (scenario) => {
    vi.useFakeTimers();
    const size = 31 * MiB;
    const path = "rooms/scan.pdf";
    const server = scriptedServer(size);
    fetchMock.mockImplementation(server.handler);
    const lastRange = `bytes ${PART}-${size - 1}/${size}`;
    const statusRange = `bytes */${size}`;
    server.failNext((call) => {
      if (call.headers["Content-Range"] !== lastRange) return;
      server.persistThrough(size);
      return new TypeError("lost the last part response after it was stored");
    });
    server.failNext((call) => call.headers["Content-Range"] === statusRange ? json(503, {}) : undefined);
    server.failNext((call) => call.headers["Content-Range"] === lastRange
      ? json(409, { slug: "storage-bucket-upload-closed" })
      : undefined);
    if (scenario === "unreadable status") {
      for (let attempt = 0; attempt < 5; attempt++) {
        server.failNext((call) => call.headers["Content-Range"] === statusRange ? json(503, {}) : undefined);
      }
    }
    if (scenario === "expired before recovery") {
      server.failNext((call) => call.headers["Content-Range"] === statusRange ? json(410, { slug: "storage-bucket-upload-expired" }) : undefined);
    }
    const previous = { ...object(size), objectId: "7e570000-0000-4000-8000-0000000000f2" };
    if (scenario === "committed" || scenario === "expired during completion") {
      server.failNext((call) => {
        if (!call.url.endsWith("/uploads/complete")) return;
        return scenario === "committed" ? json(201, previous) : json(410, { slug: "storage-bucket-upload-expired" });
      });
    }

    const pending = createClient({ url: API_URL, key: KEY }).bucket(BUCKET_ID).upload(path, sizedBlob(size));
    await vi.runAllTimersAsync();
    const result = await pending;

    const expired = scenario === "expired before recovery";
    const unreadable = scenario === "unreadable status";
    const unconfirmed = unreadable || scenario === "expired during completion";
    expect(server.starts()).toBe(expired ? 2 : 1);
    const parts = server.calls.filter((call) => call.url.endsWith("/uploads/part") && call.headers["Oaiz-Upload-Token"] === "token-1");
    expect(parts.map((call) => call.headers["Content-Range"])).toEqual([
      `bytes 0-${PART - 1}/${size}`, lastRange, statusRange, lastRange,
      ...Array.from({ length: unreadable ? 5 : 1 }, () => statusRange),
    ]);
    expect(server.calls.filter((call) => call.url.endsWith("/uploads/abort"))).toHaveLength(expired ? 1 : 0);
    expect(server.calls.filter((call) => call.url.endsWith("/uploads/complete")).map((call) => call.body)).toEqual(
      unreadable ? [] : [{ uploadToken: expired ? "token-2" : "token-1", path }],
    );
    if (unconfirmed) {
      expect(result.error).toMatchObject({ code: "storage-bucket-upload-completion-unconfirmed" });
      if (unreadable) expect(result.error?.message).toContain("could not confirm the stored byte count");
    } else {
      expect(result).toMatchObject({ status: 201, error: null, data: scenario === "committed" ? previous : object(size) });
    }
  });

  it("starts the upload again once after it expired", async () => {
    const size = 40 * MiB;
    const server = scriptedServer(size);
    fetchMock.mockImplementation(server.handler);
    let parts = 0;
    server.failNext((call) => (call.url.endsWith("/uploads/part") && ++parts === 2 ? json(410, { message: "gone", slug: "storage-bucket-upload-expired" }) : undefined));
    const result = await createClient({ url: API_URL, key: KEY }).bucket(BUCKET_ID).upload("a.bin", sizedBlob(size));
    expect(result.error).toBeNull();
    expect(server.starts()).toBe(2);
  });

  it("retries a busy completion on the same token without opening another upload", async () => {
    vi.useFakeTimers();
    const size = 40 * MiB;
    const server = scriptedServer(size);
    fetchMock.mockImplementation(server.handler);
    for (let i = 0; i < 4; i++) {
      server.failNext((call) =>
        call.url.endsWith("/uploads/complete") && (call.body as { uploadToken: string }).uploadToken === "token-1"
          ? json(409, { message: "busy", slug: "storage-bucket-upload-complete-in-progress" })
          : undefined,
      );
    }
    const pending = createClient({ url: API_URL, key: KEY }).bucket(BUCKET_ID).upload("a.bin", sizedBlob(size));
    await vi.runAllTimersAsync();
    const result = await pending;
    expect(result.error?.code).toBe("storage-bucket-upload-completion-unconfirmed");
    expect(server.starts()).toBe(1);
    const completions = server.calls.filter((call) => call.url.endsWith("/uploads/complete"));
    expect(completions.map((call) => call.body)).toEqual(Array.from({ length: 4 }, () => ({ uploadToken: "token-1", path: "a.bin" })));
    expect(server.calls.filter((call) => call.url.endsWith("/uploads/abort"))).toEqual([]);
  });

  it.each([
    { scenario: "the response is lost on every attempt", attempts: 4 },
    { scenario: "the caller cancels during completion", attempts: 1 },
    { scenario: "the token expires after a lost response", attempts: 2 },
    { scenario: "quota is refused after a lost response", attempts: 2 },
  ])("retains the original upload when $scenario", async ({ scenario, attempts }) => {
    vi.useFakeTimers();
    const size = 31 * MiB;
    const server = scriptedServer(size);
    const controller = new AbortController();
    fetchMock.mockImplementation(server.handler);
    for (let attempt = 0; attempt < attempts; attempt++) {
      server.failNext((call) => {
        if (!call.url.endsWith("/uploads/complete")) return;
        if (scenario === "the caller cancels during completion") controller.abort();
        if (scenario === "the token expires after a lost response" && attempt === 1) {
          return json(410, { slug: "storage-bucket-upload-expired" });
        }
        if (scenario === "quota is refused after a lost response" && attempt === 1) {
          return json(413, { slug: "storage-bucket-quota-exceeded" });
        }
        return new TypeError("connection dropped after completion committed");
      });
    }
    const path = "rooms/scan.pdf";
    const pending = createClient({ url: API_URL, key: KEY }).bucket(BUCKET_ID).upload(path, sizedBlob(size), { signal: controller.signal });
    await vi.runAllTimersAsync();
    const result = await pending;

    expect(result.error).toMatchObject({
      code: "storage-bucket-upload-completion-unconfirmed",
      message: "The upload may have been committed. Check the destination object before retrying.",
    });
    expect(server.starts()).toBe(1);
    expect(server.calls.filter((call) => call.url.endsWith("/uploads/abort"))).toEqual([]);
    expect(server.calls.filter((call) => call.url.endsWith("/uploads/complete")).map((call) => call.body)).toEqual(
      Array.from({ length: attempts }, () => ({ uploadToken: "token-1", path })),
    );
  });

  it.each([
    [403, "storage-bucket-edit-required"],
    [404, "storage-bucket-access-denied"],
    [415, "file-type-not-allowed"],
    [413, "storage-bucket-quota-exceeded"],
    [413, "storage-organisation-file-quota-exceeded"],
    [413, "storage-bucket-object-limit-exceeded"],
  ])("releases a reservation after a definite completion refusal %i %s", async (status, slug) => {
    const size = 31 * MiB;
    const server = scriptedServer(size);
    fetchMock.mockImplementation(server.handler);
    server.failNext((call) => call.url.endsWith("/uploads/complete") ? json(status, { slug }) : undefined);
    const result = await createClient({ url: API_URL, key: KEY }).bucket(BUCKET_ID).upload("rooms/scan.pdf", sizedBlob(size));

    expect(result.error?.code).toBe(slug);
    expect(server.calls.filter((call) => call.url.endsWith("/uploads/abort")).map((call) => call.body)).toEqual([{ uploadToken: "token-1" }]);
  });

  it.each([
    [404, "storage-bucket-object-not-found"],
    [422, "unknown-refusal"],
  ])("reports completion as unconfirmed after %i %s", async (status, slug) => {
    const size = 31 * MiB;
    const server = scriptedServer(size);
    fetchMock.mockImplementation(server.handler);
    server.failNext((call) => call.url.endsWith("/uploads/complete") ? json(status, { slug }) : undefined);

    const result = await createClient({ url: API_URL, key: KEY }).bucket(BUCKET_ID).upload("rooms/scan.pdf", sizedBlob(size));

    expect(result.error?.code).toBe("storage-bucket-upload-completion-unconfirmed");
    expect(server.calls.filter((call) => call.url.endsWith("/uploads/abort"))).toEqual([]);
    expect(server.starts()).toBe(1);
  });

  it.each([true, false])("reports an upload that already committed when abort answers 409 (readback: %s)", async (readback) => {
    const size = 31 * MiB;
    const server = scriptedServer(size);
    fetchMock.mockImplementation(server.handler);
    server.failNext((call) => call.url.endsWith("/uploads/part") ? json(403, { slug: "storage-bucket-edit-required" }) : undefined);
    server.failNext((call) => call.url.endsWith("/uploads/abort") ? json(409, { slug: "storage-bucket-upload-closed" }) : undefined);
    server.failNext((call) => call.url.endsWith("/uploads/complete")
      ? readback ? json(201, object(size)) : json(404, { slug: "storage-bucket-object-not-found" })
      : undefined);
    const path = "rooms/scan.pdf";
    const result = await createClient({ url: API_URL, key: KEY }).bucket(BUCKET_ID).upload(path, sizedBlob(size));

    if (readback) {
      expect(result).toMatchObject({ data: { objectId: OBJECT_ID }, error: null });
    } else {
      expect(result.error).toMatchObject({
        code: "storage-bucket-upload-already-committed",
        message: "The upload was committed. Check the destination object.",
      });
    }
    expect(server.starts()).toBe(1);
    expect(server.calls.at(-1)?.body).toEqual({ uploadToken: "token-1", path });
  });

  it("recovers the committed object after losing the completion response", async () => {
    vi.useFakeTimers();
    const size = 31 * MiB;
    const path = "rooms/scan.pdf";
    const server = scriptedServer(size);
    const completions: unknown[] = [];
    let committed: ReturnType<typeof object> | undefined;
    fetchMock.mockImplementation(async (input, init) => {
      if (!String(input).endsWith("/uploads/complete")) return server.handler(input, init);
      completions.push(JSON.parse(String(init?.body)));
      if (committed) return json(201, committed);
      const response = await server.handler(input, init);
      if (response.status !== 201) return response;
      committed = (await response.json()) as ReturnType<typeof object>;
      throw new TypeError("connection dropped after completion committed");
    });

    const pending = createClient({ url: API_URL, key: KEY }).bucket(BUCKET_ID).upload(path, sizedBlob(size));
    await vi.runAllTimersAsync();
    const result = await pending;

    expect(committed).toEqual(object(size));
    expect(result).toMatchObject({ status: 201, error: null, data: { objectId: committed?.objectId, path, size } });
    expect(completions).toEqual([{ path, uploadToken: "token-1" }, { path, uploadToken: "token-1" }]);
    expect(server.starts()).toBe(1);
    expect(server.calls.filter((call) => call.url.endsWith("/uploads/part"))).toHaveLength(2);
  });

  it("reports each progress milestone once when an expired upload starts over", async () => {
    const size = 40 * MiB;
    const server = scriptedServer(size);
    fetchMock.mockImplementation(server.handler);
    server.failNext((call) =>
      call.url.endsWith("/uploads/part") && call.headers["Content-Range"].startsWith(`bytes ${2 * PART}-`)
        ? json(410, { slug: "storage-bucket-upload-expired" })
        : undefined,
    );
    const progress: Array<{ loaded: number; total: number }> = [];
    const result = await createClient({ url: API_URL, key: KEY })
      .bucket(BUCKET_ID)
      .upload("rooms/scan.pdf", sizedBlob(size), { onProgress: (event) => progress.push(event) });

    expect(result.error).toBeNull();
    expect(server.starts()).toBe(2);
    expect(progress).toEqual([PART, 2 * PART, size].map((loaded) => ({ loaded, total: size })));
  });

  it("stops sending parts when cancelled and releases the reservation with a fresh signal", async () => {
    const size = 40 * MiB;
    const server = scriptedServer(size);
    const controller = new AbortController();
    fetchMock.mockImplementation(async (input, init) => {
      const response = await server.handler(input, init);
      if (String(input).endsWith("/uploads/part")) controller.abort();
      if (String(input).endsWith("/uploads/abort")) expect(init?.signal?.aborted).toBe(false);
      return response;
    });
    const result = await createClient({ url: API_URL, key: KEY }).bucket(BUCKET_ID).upload("a.bin", sizedBlob(size), { signal: controller.signal });
    expect(result.error).not.toBeNull();
    expect(result.status).toBe(0);
    expect(server.calls.filter((call) => call.url.endsWith("/uploads/complete"))).toHaveLength(0);
    expect(server.calls.filter((call) => call.url.endsWith("/uploads/part"))).toHaveLength(1);
    expect(server.calls.at(-1)).toMatchObject({ url: expect.stringMatching(/uploads\/abort$/), body: { uploadToken: "token-1" } });
  });

  it("can explicitly abort a token without starting another upload", async () => {
    const server = scriptedServer(1);
    fetchMock.mockImplementation(server.handler);
    const bucket = createClient({ url: API_URL, key: KEY }).bucket(BUCKET_ID);
    expect(await bucket.abortUpload("existing")).toMatchObject({ status: 204, error: null });
    expect(server.calls).toEqual([
      expect.objectContaining({ url: expect.stringMatching(/uploads\/abort$/), body: { uploadToken: "existing" } }),
    ]);
  });

  it("refuses a file over 2 GiB without a request", async () => {
    const huge = { size: 2 * 1024 * MiB + 1, slice: () => new Blob([]) } as unknown as Blob;
    const result = await createClient({ url: API_URL, key: KEY }).bucket(BUCKET_ID).upload("a.bin", huge);
    expect(result.status).toBe(413);
    expect(result.error?.code).toBe("file-too-large");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("bounds retries when the server keeps confirming zero stored bytes", async () => {
    vi.useFakeTimers();
    const size = 40 * MiB;
    const server = scriptedServer(size);
    fetchMock.mockImplementation((input, init) => {
      if (String(input).endsWith("/uploads/part")) return Promise.resolve(json(200, { nextOffset: 0 }));
      return server.handler(input, init);
    });

    const pending = createClient({ url: API_URL, key: KEY }).bucket(BUCKET_ID).upload("a.bin", sizedBlob(size));
    await vi.runAllTimersAsync();
    const result = await pending;
    const writes = fetchMock.mock.calls.filter(([, init]) => headersOf(init)["Content-Range"]?.startsWith("bytes 0-"));
    expect(writes).toHaveLength(5);
    expect(result.error).not.toBeNull();
    expect(server.calls.some((call) => call.url.endsWith("/uploads/complete"))).toBe(false);
  });

  it("refuses with the server's answer when a part is refused", async () => {
    const size = 40 * MiB;
    const server = scriptedServer(size);
    fetchMock.mockImplementation(server.handler);
    server.failNext((call) => (call.url.endsWith("/uploads/part") ? json(403, { message: "no", slug: "storage-bucket-edit-required" }) : undefined));
    const result = await createClient({ url: API_URL, key: KEY }).bucket(BUCKET_ID).upload("a.bin", sizedBlob(size));
    expect(result.status).toBe(403);
    expect(result.error?.code).toBe("storage-bucket-edit-required");
  });
});

describe("OaizBucket ranged download", () => {
  const fetchMock = vi.fn<typeof fetch>();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function rangeServer(content: Uint8Array, etag = '"abc"') {
    return async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = String(input);
      if (url.endsWith("/objects/get")) return json(200, { ...object(content.length), etag });
      const range = headersOf(init).Range;
      const [, first, last] = /^bytes=(\d+)-(\d+)$/.exec(range) ?? [];
      const start = Number(first);
      const end = Math.min(Number(last), content.length - 1);
      return new Response(content.slice(start, end + 1), {
        status: 206,
        headers: { "content-type": "application/pdf", "content-range": `bytes ${start}-${end}/${content.length}`, etag },
      });
    };
  }

  function patternedBytes(size: number): Uint8Array {
    const content = new Uint8Array(size);
    for (let i = 0; i < size; i += 4093) content[i] = (i % 251) + 1;
    content[0] = 0x11;
    content[size - 1] = 0x22;
    if (size > BUCKET_DOWNLOAD_RANGE_BYTES) {
      content[BUCKET_DOWNLOAD_RANGE_BYTES - 1] = 0x33;
      content[BUCKET_DOWNLOAD_RANGE_BYTES] = 0x44;
    }
    return content;
  }

  function expectRangeBelowCap(range: string): void {
    const match = /^bytes=(\d+)-(\d+)$/.exec(range);
    expect(match).not.toBeNull();
    const first = Number(match![1]);
    const last = Number(match![2]);
    expect(last - first + 1).toBeGreaterThan(0);
    expect(last - first + 1).toBeLessThan(32 * MiB);
  }

  it("keeps the download range size strictly below 32 MiB", () => {
    expect(BUCKET_DOWNLOAD_RANGE_BYTES).toBeGreaterThan(0);
    expect(BUCKET_DOWNLOAD_RANGE_BYTES).toBeLessThan(32 * MiB);
    expect(BUCKET_DOWNLOAD_RANGE_BYTES).toBe(16 * MiB);
  });

  it("downloads an object over 32 MiB in ranges pinned to its version and returns identical bytes", async () => {
    const content = new Uint8Array(40 * MiB);
    for (let i = 0; i < content.length; i += 4096) content[i] = i % 251;
    fetchMock.mockImplementation(rangeServer(content));
    const result = await createClient({ url: API_URL, key: KEY }).bucket(BUCKET_ID).download("rooms/scan.pdf");
    expect(result.error).toBeNull();
    const downloaded = Buffer.from(await result.data!.arrayBuffer());
    expect(downloaded.length).toBe(content.length);
    expect(Buffer.compare(downloaded, Buffer.from(content))).toBe(0);
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(fetchMock.mock.calls.map(([input, init]) => `${init?.method ?? "GET"} ${String(input)}`)).toEqual([
      `POST ${API_URL}/storage/buckets/${BUCKET_ID}/objects/content`,
      `POST ${API_URL}/storage/buckets/${BUCKET_ID}/objects/get`,
      `POST ${API_URL}/storage/buckets/${BUCKET_ID}/objects/content`,
      `POST ${API_URL}/storage/buckets/${BUCKET_ID}/objects/content`,
    ]);
    const contentCalls = fetchMock.mock.calls.filter(([input]) => String(input).endsWith("/objects/content"));
    expect(contentCalls).toHaveLength(3);
    expect(contentCalls.map(([, init]) => JSON.parse(String(init?.body)))).toEqual([
      { path: "rooms/scan.pdf" },
      { objectId: OBJECT_ID },
      { objectId: OBJECT_ID },
    ]);
    const ranges = contentCalls.map(([, init]) => headersOf(init).Range);
    expect(ranges).toEqual([
      `bytes=0-${16 * MiB - 1}`,
      `bytes=${16 * MiB}-${32 * MiB - 1}`,
      `bytes=${32 * MiB}-${48 * MiB - 1}`,
    ]);
    for (const range of ranges) expectRangeBelowCap(range);
  });

  it("downloads an exact 16 MiB object by path with one content request and no metadata lookup", async () => {
    const content = patternedBytes(16 * MiB);
    fetchMock.mockImplementation(rangeServer(content));
    const result = await createClient({ url: API_URL, key: KEY }).bucket(BUCKET_ID).download("rooms/scan.pdf");
    expect(result.error).toBeNull();
    expect(result.status).toBe(200);
    const downloaded = Buffer.from(await result.data!.arrayBuffer());
    expect(downloaded.length).toBe(content.length);
    expect(Buffer.compare(downloaded, Buffer.from(content))).toBe(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls.map(([input, init]) => `${init?.method ?? "GET"} ${String(input)}`)).toEqual([
      `POST ${API_URL}/storage/buckets/${BUCKET_ID}/objects/content`,
    ]);
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual({ path: "rooms/scan.pdf" });
    const range = headersOf(fetchMock.mock.calls[0]?.[1]).Range;
    expect(range).toBe(`bytes=0-${16 * MiB - 1}`);
    expectRangeBelowCap(range);
  });

  it("downloads an exact 32 MiB object by path in two pinned 16 MiB ranges", async () => {
    const content = patternedBytes(32 * MiB);
    fetchMock.mockImplementation(rangeServer(content));
    const result = await createClient({ url: API_URL, key: KEY }).bucket(BUCKET_ID).download("rooms/scan.pdf");
    expect(result.error).toBeNull();
    expect(result.status).toBe(200);
    const downloaded = Buffer.from(await result.data!.arrayBuffer());
    expect(downloaded.length).toBe(content.length);
    expect(Buffer.compare(downloaded, Buffer.from(content))).toBe(0);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fetchMock.mock.calls.map(([input, init]) => `${init?.method ?? "GET"} ${String(input)}`)).toEqual([
      `POST ${API_URL}/storage/buckets/${BUCKET_ID}/objects/content`,
      `POST ${API_URL}/storage/buckets/${BUCKET_ID}/objects/get`,
      `POST ${API_URL}/storage/buckets/${BUCKET_ID}/objects/content`,
    ]);
    expect(fetchMock.mock.calls.map(([, init]) => JSON.parse(String(init?.body)))).toEqual([
      { path: "rooms/scan.pdf" },
      { path: "rooms/scan.pdf" },
      { objectId: OBJECT_ID },
    ]);
    const ranges = [
      headersOf(fetchMock.mock.calls[0]?.[1]).Range,
      headersOf(fetchMock.mock.calls[2]?.[1]).Range,
    ];
    expect(ranges).toEqual([
      `bytes=0-${16 * MiB - 1}`,
      `bytes=${16 * MiB}-${32 * MiB - 1}`,
    ]);
    for (const range of ranges) expectRangeBelowCap(range);
  });

  it("downloads a 32 MiB object by objectId in 16 MiB ranges without a metadata lookup", async () => {
    const content = patternedBytes(32 * MiB);
    fetchMock.mockImplementation(rangeServer(content));
    const result = await createClient({ url: API_URL, key: KEY }).bucket(BUCKET_ID).download({ objectId: OBJECT_ID });
    expect(result.error).toBeNull();
    expect(result.status).toBe(200);
    const downloaded = Buffer.from(await result.data!.arrayBuffer());
    expect(downloaded.length).toBe(content.length);
    expect(Buffer.compare(downloaded, Buffer.from(content))).toBe(0);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls.map(([input, init]) => `${init?.method ?? "GET"} ${String(input)}`)).toEqual([
      `POST ${API_URL}/storage/buckets/${BUCKET_ID}/objects/content`,
      `POST ${API_URL}/storage/buckets/${BUCKET_ID}/objects/content`,
    ]);
    expect(fetchMock.mock.calls.map(([, init]) => JSON.parse(String(init?.body)))).toEqual([
      { objectId: OBJECT_ID },
      { objectId: OBJECT_ID },
    ]);
    const ranges = fetchMock.mock.calls.map(([, init]) => headersOf(init).Range);
    expect(ranges).toEqual([
      `bytes=0-${16 * MiB - 1}`,
      `bytes=${16 * MiB}-${32 * MiB - 1}`,
    ]);
    for (const range of ranges) expectRangeBelowCap(range);
  });

  it("downloads a small object with one request", async () => {
    const content = new Uint8Array([1, 2, 3]);
    fetchMock.mockImplementation(rangeServer(content));
    const result = await createClient({ url: API_URL, key: KEY }).bucket(BUCKET_ID).download(OBJECT_ID);
    expect(new Uint8Array(await result.data!.arrayBuffer())).toEqual(content);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(headersOf(fetchMock.mock.calls[0]?.[1]).Range).toBe(`bytes=0-${16 * MiB - 1}`);
  });

  it("refuses when the path names another version between ranges", async () => {
    const content = new Uint8Array(BUCKET_DOWNLOAD_RANGE_BYTES + 1);
    const serve = rangeServer(content);
    fetchMock.mockImplementation(async (input, init) => {
      if (String(input).endsWith("/objects/get")) return json(200, { ...object(content.length), etag: '"other"' });
      return serve(input, init);
    });
    const result = await createClient({ url: API_URL, key: KEY }).bucket(BUCKET_ID).download("rooms/scan.pdf");
    expect(result.status).toBe(409);
    expect(result.error?.code).toBe("storage-bucket-object-changed");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls.map(([input, init]) => `${init?.method ?? "GET"} ${String(input)}`)).toEqual([
      `POST ${API_URL}/storage/buckets/${BUCKET_ID}/objects/content`,
      `POST ${API_URL}/storage/buckets/${BUCKET_ID}/objects/get`,
    ]);
  });
});
