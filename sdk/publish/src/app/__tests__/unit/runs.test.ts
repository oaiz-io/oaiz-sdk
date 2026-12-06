import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createClient,
  FileNotAttachableError,
  FileNotAvailableError,
  OaizFileError,
  TooManyFilesError,
  type DtoWorkflowRun,
  type OaizRun,
  type OaizRunStart,
} from "../../index";

const URL = "https://api.oaiz.test/";
const KEY = "oai_server_key";
const RUN = "7e570000-0000-4000-8000-000000000001";

let fetchMock: ReturnType<typeof vi.fn>;

const input = { event: { eventType: { provider: "custom", name: "x" } } };
const rootStart = { type: "root_start", sequence: 1, rootJobUuid: "job-1", actionExecutionLogUuid: RUN };
const finished: DtoWorkflowRun = {
  runUuid: RUN,
  rootJobUuid: "job-1",
  finished: true,
  status: "success",
  events: [],
  eventsPending: false,
  eventsTruncated: false,
  jobs: [],
};
const terminal = { type: "terminal", sequence: 3, rootJobUuid: "job-1", terminalReason: "success", run: finished };

function sse(...frames: string[]): Response {
  const bytes = new TextEncoder().encode(frames.join(""));
  // Split mid-frame so the parser must keep a partial frame between reads.
  const middle = Math.floor(bytes.length / 2);
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes.slice(0, middle));
      controller.enqueue(bytes.slice(middle));
      controller.close();
    },
  });
  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
}

function frame(id: string, event: Record<string, unknown>): string {
  return `: ping\n\nid: ${id}\nevent: execute_progress\ndata: ${JSON.stringify(event)}\n\n`;
}

async function collect<T>(iterable: AsyncIterable<T>): Promise<T[]> {
  const items: T[] = [];
  for await (const item of iterable) items.push(item);
  return items;
}

beforeEach(() => {
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("runs", () => {
  it.each([null, ": heartbeat\n\n", "event: execute_progress\ndata: {}\n"])(
    "reports a start without a complete progress frame (%s)",
    async (body) => {
      fetchMock.mockResolvedValueOnce(new Response(body));
      const client = createClient({ url: URL, key: KEY });
      const run = client.runs.start({ workflow: "workflow-1", ...input });
      const frames = await collect(run);
      expect(frames).toHaveLength(1);
      expect(frames[0]).toMatchObject({ status: 0, error: { code: "empty-sse-stream" } });
      await expect(run.result()).resolves.toMatchObject({ status: 0, error: { code: "empty-sse-stream" } });
    },
  );

  it("allows an empty follow at an ended cursor", async () => {
    fetchMock.mockResolvedValueOnce(sse());
    const client = createClient({ url: URL, key: KEY });
    expect(await collect(client.runs.follow(RUN, { after: "c3" }))).toEqual([]);
  });

  it("starts a workflow run and yields unchanged frames and the final result", async () => {
    const actionLog = { type: "action_log", sequence: 2, rootJobUuid: "job-1" };
    fetchMock.mockResolvedValueOnce(sse(
      frame("c1", rootStart), frame("c2", actionLog), frame("c3", terminal), frame("c4", actionLog),
    ));
    const client = createClient({ url: URL, key: KEY, database: "db-1" });
    const request: OaizRunStart = {
      workflow: "workflow-1", job: "job-1", branchId: "branch-1", runId: RUN,
      publishEvents: false, executeIntegrationCommand: false, executeIntegrationQuery: true, ...input,
    };
    const run: OaizRun = client.runs.start(request);

    expect((await collect(run)).map((item) => item.data)).toEqual([
      { event: rootStart, after: "c1" }, { event: actionLog, after: "c2" }, { event: terminal, after: "c3" },
    ]);
    await expect(run.result()).resolves.toEqual({ data: finished, error: null, count: null, status: 200 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://api.oaiz.test/ingest/workflows/workflow-1/runs/stream");
    expect(init.method).toBe("POST");
    expect(init.headers).toMatchObject({ Authorization: `Bearer ${KEY}`, Accept: "text/event-stream" });
    expect(JSON.parse(init.body as string)).toEqual({
      jobUuid: "job-1", branchId: "branch-1", runUuid: RUN,
      publishEvents: false, executeIntegrationCommand: false, executeIntegrationQuery: true, ...input,
    });
  });

  it("reads the result without iterating and only sends one request", async () => {
    fetchMock.mockResolvedValueOnce(sse(frame("c1", rootStart), frame("c3", terminal)));
    const client = createClient({ url: URL, key: KEY, database: "db-1" });
    const run = client.runs.start({ workflow: "workflow-1", sourceEventUuid: "event-1" });

    const results = await Promise.all([run.result(), run.result()]);
    expect(results.map((result) => result.data)).toEqual([finished, finished]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(JSON.parse(fetchMock.mock.lastCall?.[1].body as string)).toEqual({ sourceEventUuid: "event-1" });
  });

  it("reads the result after pulling only some frames", async () => {
    fetchMock.mockResolvedValueOnce(sse(frame("c1", rootStart), frame("c3", terminal)));
    const client = createClient({ url: URL, key: KEY, database: "db-1" });
    const run = client.runs.start({ workflow: "workflow-1", ...input });

    expect(await run[Symbol.asyncIterator]().next()).toMatchObject({ value: { data: { event: rootStart } } });
    await expect(run.result()).resolves.toMatchObject({ data: finished });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("reports a cut terminal frame as a failure with the known run ID", async () => {
    fetchMock.mockResolvedValueOnce(sse(frame("c1", rootStart), frame("c3", terminal).slice(0, -2)));
    const client = createClient({ url: URL, key: KEY, database: "db-1" });
    const run = client.runs.start({ workflow: "workflow-1", ...input });

    await expect(run.result()).resolves.toMatchObject({ data: null, status: 0, error: { message: expect.stringContaining(RUN) } });
  });

  it("reports a run that could not start with the reason from the terminal frame", async () => {
    fetchMock.mockResolvedValueOnce(sse(frame("c1", {
      type: "terminal", terminalReason: "root-start-failure", message: "Not permitted", slug: "not-permitted",
    })));
    const client = createClient({ url: URL, key: KEY, database: "db-1" });
    const run = client.runs.start({ workflow: "workflow-1", ...input });

    await expect(run.result()).resolves.toMatchObject({ data: null, error: { message: "Not permitted", code: "not-permitted" } });
  });

  it("follows a run after a saved cursor and returns its waiting result", async () => {
    const waiting = { ...finished, status: "awaiting-approval", finished: false };
    fetchMock.mockResolvedValueOnce(sse(frame("c4", { type: "waiting", sequence: 4, rootJobUuid: "job-1", run: waiting })));
    const client = createClient({ url: URL, key: KEY, database: "db-1" });

    const run = client.runs.follow(RUN, { after: "c3" });
    const frames = await collect(run);

    expect(frames).toHaveLength(1);
    expect(frames[0].data?.event.type).toBe("waiting");
    await expect(run.result()).resolves.toMatchObject({ data: waiting });
    expect(fetchMock.mock.calls[0][0]).toBe(`https://api.oaiz.test/ingest/action/log/${RUN}/events?after=c3`);
    expect((fetchMock.mock.calls[0][1] as RequestInit).method).toBe("GET");
  });

  it("follows from the start with the publishEvents the run was started with", async () => {
    fetchMock.mockResolvedValueOnce(sse(frame("c1", { type: "terminal", sequence: 1, rootJobUuid: "job-1" })));
    const client = createClient({ url: URL, key: KEY, database: "db-1" });

    await collect(client.runs.follow(RUN, { publishEvents: false }));

    expect(fetchMock.mock.calls[0][0]).toBe(`https://api.oaiz.test/ingest/action/log/${RUN}/events?publishEvents=false`);
  });

  it("stops reading and cancels the stream when the caller stops early", async () => {
    let cancelled = false;
    const encoder = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(frame("c1", rootStart)));
      },
      cancel() {
        cancelled = true;
      },
    });
    fetchMock.mockResolvedValueOnce(new Response(body, { status: 200 }));
    const client = createClient({ url: URL, key: KEY, database: "db-1" });

    const run = client.runs.follow(RUN);
    for await (const progress of run) {
      expect(progress.data?.event.type).toBe("root_start");
      break;
    }

    expect(cancelled).toBe(true);
    expect(body.locked).toBe(false);
    await expect(run.result()).resolves.toMatchObject({ data: null, status: 0, error: { message: expect.stringContaining(RUN) } });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("aborts a pending result and releases the reader", async () => {
    const abort = new AbortController();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(frame("c1", rootStart)));
        abort.signal.addEventListener("abort", () => controller.error(abort.signal.reason), { once: true });
      },
    });
    fetchMock.mockResolvedValueOnce(new Response(body, { status: 200 }));
    const client = createClient({ url: URL, key: KEY, database: "db-1" });
    const run = client.runs.start({ workflow: "workflow-1", ...input, signal: abort.signal });

    await run[Symbol.asyncIterator]().next();
    const result = run.result();
    abort.abort(new Error("read stopped"));

    await expect(result).resolves.toMatchObject({
      data: null, status: 0, error: { message: expect.stringContaining(`read stopped (run ${RUN})`) },
    });
    expect(fetchMock.mock.lastCall?.[1].signal).toBe(abort.signal);
    expect(body.locked).toBe(false);
  });

  it("identifies an incomplete start or resume without a root_start frame", async () => {
    fetchMock.mockResolvedValueOnce(sse(frame("c1", rootStart).slice(0, -1)));
    fetchMock.mockResolvedValueOnce(sse(frame("c3", terminal).slice(0, -1)));
    const client = createClient({ url: URL, key: KEY, database: "db-1" });

    await expect(client.runs.start({ workflow: "workflow-1", ...input, runId: RUN }).result())
      .resolves.toMatchObject({ data: null, status: 0, error: { message: expect.stringContaining(RUN) } });
    await expect(client.runs.follow(RUN, { after: "c2" }).result())
      .resolves.toMatchObject({ data: null, status: 0, error: { message: expect.stringContaining(RUN) } });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("does not start a run when its signal is already aborted", async () => {
    const client = createClient({ url: URL, key: KEY, database: "db-1" });
    const signal = AbortSignal.abort(new Error("cancelled"));

    await expect(client.runs.start({ workflow: "workflow-1", ...input, signal }).result())
      .resolves.toMatchObject({ status: 0, error: { message: "cancelled" } });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("opens an app client's stream on the page's origin with the OAIZ header and no Authorization", async () => {
    vi.stubGlobal("location", { origin: "https://notes.example.com", href: "https://notes.example.com/", assign: vi.fn() });
    fetchMock.mockResolvedValueOnce(sse(frame("c1", { type: "terminal", sequence: 1, rootJobUuid: "job-1" })));
    const client = createClient({ app: "view-1", database: "db-1" });

    await collect(client.runs.follow(RUN));

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(new globalThis.URL(url).origin).toBe("https://notes.example.com");
    expect(new globalThis.URL(url).pathname.startsWith("/__oaiz/api/ingest/")).toBe(true);
    const headers = new Headers(init.headers);
    expect(headers.get("X-OAIZ-Request")).toBe("1");
    expect(headers.get("Accept")).toBe("text/event-stream");
    expect(headers.has("Authorization")).toBe(false);
  });

  it("yields one failure with the OAIZ slug when the stream is refused", async () => {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ message: "not found", slug: "not-found" }), { status: 404 }));
    const client = createClient({ url: URL, key: KEY, database: "db-1" });

    const run = client.runs.follow(RUN);
    const frames = await collect(run);

    expect(frames).toEqual([{ data: null, error: { message: "not found", code: "not-found", hints: [] }, count: null, status: 404 }]);
    await expect(run.result()).resolves.toMatchObject({ data: null, status: 404, error: { code: "not-found" } });
  });

  it("yields a status 0 failure when the connection breaks", async () => {
    fetchMock.mockRejectedValueOnce(new TypeError("network down"));
    const client = createClient({ url: URL, key: KEY, database: "db-1" });

    const frames = await collect(client.runs.follow(RUN));

    expect(frames).toHaveLength(1);
    expect(frames[0].status).toBe(0);
    expect(frames[0].error?.message).toBe("network down");
  });

  it("reads one run and lists runs through the generated client", async () => {
    fetchMock
      .mockResolvedValueOnce(new Response(JSON.stringify(finished), { status: 200, headers: { "content-type": "application/json" } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ items: [], hasMore: false, nextCursor: null }), { status: 200, headers: { "content-type": "application/json" } }));
    const client = createClient({ url: URL, key: KEY, database: "db-1" });

    const run = await client.runs.get(RUN, { publishEvents: false });
    const page = await client.runs.list({ triggeringEventUuid: "evt-1" });

    expect(run.data).toEqual(finished);
    expect(String(fetchMock.mock.calls[0][0])).toBe(`https://api.oaiz.test/ingest/runs/${RUN}?publishEvents=false`);
    expect(page.status).toBe(200);
    expect(page.data).toEqual({ items: [], hasMore: false, nextCursor: null });
    expect(String(fetchMock.mock.calls[1][0])).toBe("https://api.oaiz.test/ingest/action/log?triggeringEventUuid=evt-1");
  });

  it("flattens files across run events with each event's executionUuid and skips missing events", () => {
    const client = createClient({ url: URL, key: KEY, database: "db-1" });
    const run: DtoWorkflowRun = {
      ...finished,
      events: [
        {
          uuid: "ev-1",
          executionUuid: "exec-1",
          jobUuid: "job-1",
          identifier: "custom:one",
          final: false,
          pending: false,
          event: {
            uuid: "ev-1",
            eventTypeIdentifier: "custom:one",
            hasFiles: true,
            organisationUuid: "org-1",
            properties: null,
            timestamp: "2026-12-01T00:00:00Z",
            files: [
              { fileId: "file-1", filename: "chart.png", contentType: "image/png", size: 120 },
              { fileId: "file-2", filename: "report.pdf", contentType: "application/pdf", size: 4096 },
            ],
          },
        },
        {
          uuid: "ev-2",
          executionUuid: "exec-2",
          jobUuid: "job-2",
          identifier: "custom:pending",
          final: false,
          pending: true,
        },
        {
          uuid: "ev-3",
          executionUuid: "exec-3",
          jobUuid: "job-3",
          identifier: "custom:empty",
          final: true,
          pending: false,
          event: {
            uuid: "ev-3",
            eventTypeIdentifier: "custom:empty",
            hasFiles: false,
            organisationUuid: "org-1",
            properties: null,
            timestamp: "2026-12-01T00:01:00Z",
          },
        },
        {
          uuid: "ev-4",
          executionUuid: "exec-4",
          jobUuid: "job-4",
          identifier: "custom:two",
          final: true,
          pending: false,
          event: {
            uuid: "ev-4",
            eventTypeIdentifier: "custom:two",
            hasFiles: true,
            organisationUuid: "org-1",
            properties: null,
            timestamp: "2026-12-01T00:02:00Z",
            files: [{ fileId: "file-3", filename: "data.csv", contentType: "text/csv", size: 50 }],
          },
        },
      ],
    };

    expect(client.runs.files(run)).toEqual([
      { fileId: "file-1", name: "chart.png", contentType: "image/png", size: 120, executionUuid: "exec-1" },
      { fileId: "file-2", name: "report.pdf", contentType: "application/pdf", size: 4096, executionUuid: "exec-1" },
      { fileId: "file-3", name: "data.csv", contentType: "text/csv", size: 50, executionUuid: "exec-4" },
    ]);
    expect(client.runs.files({ ...finished, events: null })).toEqual([]);
  });

  it("maps pre-stream 422 file-not-attachable and 400 too-many-files refusals to typed file errors", async () => {
    fetchMock
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            message: "Cannot attach foreign files",
            slug: "file-not-attachable",
            uuids: ["f-a", "f-b"],
            hints: ["Upload the file yourself"],
          }),
          { status: 422 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ message: "Too many files", slug: "too-many-files" }), { status: 400 }),
      );
    const client = createClient({ url: URL, key: KEY, database: "db-1" });

    const unattachable = await client.runs.start({ workflow: "workflow-1", ...input }).result();
    expect(unattachable.status).toBe(422);
    expect(unattachable.error).toBeInstanceOf(FileNotAttachableError);
    expect(unattachable.error).toBeInstanceOf(OaizFileError);
    expect((unattachable.error as FileNotAttachableError).fileIds).toEqual(["f-a", "f-b"]);
    expect(unattachable.error?.hints).toEqual(["Upload the file yourself"]);

    const tooMany = await client.runs.start({ workflow: "workflow-1", ...input }).result();
    expect(tooMany.status).toBe(400);
    expect(tooMany.error).toBeInstanceOf(TooManyFilesError);
    expect(tooMany.error).toBeInstanceOf(OaizFileError);
  });

  it("preserves OaizFileError subclass when appending the run ID to an error message", async () => {
    fetchMock.mockResolvedValueOnce(
      sse(
        frame("c1", rootStart),
        frame("c2", {
          type: "terminal",
          terminalReason: "root-start-failure",
          message: "File gone",
          slug: "file-not-found",
        }),
      ),
    );
    const client = createClient({ url: URL, key: KEY, database: "db-1" });

    const result = await client.runs.start({ workflow: "workflow-1", ...input }).result();
    expect(result.error).toBeInstanceOf(FileNotAvailableError);
    expect(result.error?.message).toBe(`File gone (run ${RUN})`);
  });
});

function checkStartSignature(client: ReturnType<typeof createClient>) {
  // @ts-expect-error start takes a single object with a workflow ID
  client.runs.start("job-1", input);
}
