import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { inlineOpenType } from "../../event-files";
import {
  createClient,
  FileNotAttachableError,
  FileNotAvailableError,
  FileTooLargeError,
  FileTypeNotAllowedError,
  OaizFileError,
  TooManyFilesError,
} from "../../index";

const API_URL = "https://api.oaiz.test";
const KEY = "oai_server_key";
const ORIGIN = "https://app.oaiz.test";

interface RecordedXhr {
  method: string;
  url: string;
  headers: Record<string, string>;
  withCredentials: boolean;
  body: unknown;
  aborted: boolean;
}

type XhrHandler = (xhr: FakeXhr, record: RecordedXhr) => void;

class FakeXhr {
  static handler: XhrHandler = () => {};
  static records: RecordedXhr[] = [];

  status = 0;
  statusText = "";
  responseText = "";
  withCredentials = false;
  upload: { onprogress: ((event: ProgressEvent) => void) | null } = { onprogress: null };
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  ontimeout: (() => void) | null = null;
  onabort: (() => void) | null = null;

  private readonly record: RecordedXhr = {
    method: "",
    url: "",
    headers: {},
    withCredentials: false,
    body: undefined,
    aborted: false,
  };

  open(method: string, url: string): void {
    this.record.method = method;
    this.record.url = url;
  }

  setRequestHeader(name: string, value: string): void {
    this.record.headers[name] = value;
  }

  send(body: unknown): void {
    this.record.withCredentials = this.withCredentials;
    this.record.body = body;
    FakeXhr.records.push(this.record);
    FakeXhr.handler(this, this.record);
  }

  abort(): void {
    this.record.aborted = true;
    this.onabort?.();
  }

  emitProgress(loaded: number, total: number): void {
    this.upload.onprogress?.({ loaded, total } as ProgressEvent);
  }

  respond(status: number, body: unknown, statusText = ""): void {
    this.status = status;
    this.statusText = statusText;
    this.responseText = typeof body === "string" ? body : JSON.stringify(body);
    this.onload?.();
  }
}

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  FakeXhr.records = [];
  FakeXhr.handler = () => {};
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("eventFiles.upload", () => {
  it("uploads multipart form data over XHR with X-OAIZ-Request, withCredentials and no Authorization on an app client", async () => {
    vi.stubGlobal("location", { origin: ORIGIN, href: `${ORIGIN}/`, assign: vi.fn() });
    vi.stubGlobal("XMLHttpRequest", FakeXhr);
    const progressEvents: { loaded: number; total: number }[] = [];
    FakeXhr.handler = (xhr) => {
      xhr.emitProgress(5, 10);
      xhr.emitProgress(10, 10);
      xhr.respond(200, {
        fileId: "file-1",
        filename: "note.txt",
        contentType: "text/plain",
        size: 10,
        message: "File uploaded successfully",
      });
    };

    const client = createClient({ app: "app-1", database: "db-1" });
    const file = new Blob(["0123456789"], { type: "text/plain" });
    const result = await client.eventFiles.upload(file, {
      name: "note.txt",
      onProgress: (progress) => progressEvents.push(progress),
    });

    expect(result).toEqual({
      data: { fileId: "file-1", name: "note.txt", contentType: "text/plain", size: 10 },
      error: null,
      count: null,
      status: 200,
    });
    expect(progressEvents).toEqual([
      { loaded: 5, total: 10 },
      { loaded: 10, total: 10 },
    ]);
    expect(FakeXhr.records).toHaveLength(1);
    const sent = FakeXhr.records[0];
    expect(sent.method).toBe("POST");
    expect(sent.url).toBe(`${ORIGIN}/__oaiz/api/query/files`);
    expect(sent.withCredentials).toBe(true);
    expect(sent.headers["X-OAIZ-Request"]).toBe("1");
    expect(Object.keys(sent.headers).some((header) => header.toLowerCase() === "authorization")).toBe(false);
    expect(Object.keys(sent.headers).some((header) => header.toLowerCase() === "content-type")).toBe(false);
    expect(sent.body).toBeInstanceOf(FormData);
    const part = (sent.body as FormData).get("file") as File;
    expect(part.name).toBe("note.txt");
    expect(await part.text()).toBe("0123456789");
  });

  it("uploads over XHR with Bearer Authorization on a key client", async () => {
    vi.stubGlobal("XMLHttpRequest", FakeXhr);
    FakeXhr.handler = (xhr) => {
      xhr.respond(200, {
        fileId: "file-2",
        filename: "photo.png",
        contentType: "image/png",
        size: 4,
        message: "File uploaded successfully",
      });
    };

    const client = createClient({ url: API_URL, key: KEY });
    const file = new File([new Uint8Array([1, 2, 3, 4])], "photo.png", { type: "image/png" });
    const result = await client.eventFiles.upload(file);

    expect(result.data).toEqual({ fileId: "file-2", name: "photo.png", contentType: "image/png", size: 4 });
    expect(FakeXhr.records[0].url).toBe(`${API_URL}/query/files`);
    expect(FakeXhr.records[0].withCredentials).toBe(false);
    expect(FakeXhr.records[0].headers.Authorization).toBe(`Bearer ${KEY}`);
    const part = (FakeXhr.records[0].body as FormData).get("file") as File;
    expect(part.name).toBe("photo.png");
  });

  it("renews the app session once on a renewable 401 over XHR and resends once", async () => {
    vi.stubGlobal("location", { origin: ORIGIN, href: `${ORIGIN}/`, assign: vi.fn() });
    vi.stubGlobal("XMLHttpRequest", FakeXhr);
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
    let attempt = 0;
    FakeXhr.handler = (xhr) => {
      attempt += 1;
      if (attempt === 1) {
        xhr.respond(401, { message: "Expired", slug: "token-expired" });
      } else {
        xhr.respond(200, {
          fileId: "file-3",
          filename: "doc.pdf",
          contentType: "application/pdf",
          size: 3,
          message: "File uploaded successfully",
        });
      }
    };

    const client = createClient({ app: "app-1", database: "db-1" });
    const result = await client.eventFiles.upload(new Blob(["pdf"], { type: "application/pdf" }), { name: "doc.pdf" });

    expect(result.status).toBe(200);
    expect(result.data?.fileId).toBe("file-3");
    expect(FakeXhr.records).toHaveLength(2);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toBe(`${ORIGIN}/__oaiz/auth/refresh`);
  });

  it("does not refresh on a non-renewable 401, does not loop on a second 401, and handles refresh failure and XHR network errors", async () => {
    vi.stubGlobal("location", { origin: ORIGIN, href: `${ORIGIN}/`, assign: vi.fn() });
    vi.stubGlobal("XMLHttpRequest", FakeXhr);
    const client = createClient({ app: "app-1", database: "db-1" });

    // Non-renewable 401 does not call /__oaiz/auth/refresh.
    FakeXhr.handler = (xhr) => {
      xhr.respond(401, { message: "Sign in required", slug: "app-session-required" });
    };
    const signedOut = await client.eventFiles.upload(new Blob(["a"]));
    expect(signedOut.status).toBe(401);
    expect(signedOut.error?.code).toBe("app-session-required");
    expect(FakeXhr.records).toHaveLength(1);
    expect(fetchMock).not.toHaveBeenCalled();

    // Renewable 401 (authority-refresh-required) whose retry also returns 401 stops after one resend.
    FakeXhr.records = [];
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
    FakeXhr.handler = (xhr) => {
      xhr.respond(401, { message: "Refresh required", slug: "authority-refresh-required" });
    };
    const stillExpired = await client.eventFiles.upload(new Blob(["b"]));
    expect(stillExpired.status).toBe(401);
    expect(FakeXhr.records).toHaveLength(2);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Failed refresh network call returns the first 401 without resending.
    FakeXhr.records = [];
    fetchMock.mockRejectedValueOnce(new TypeError("offline"));
    FakeXhr.handler = (xhr) => {
      xhr.respond(401, { message: "Expired", slug: "token-expired" });
    };
    const refreshFailed = await client.eventFiles.upload(new Blob(["c"]));
    expect(refreshFailed.status).toBe(401);
    expect(refreshFailed.error?.code).toBe("token-expired");
    expect(FakeXhr.records).toHaveLength(1);

    // XHR network error resolves status 0 without throwing.
    FakeXhr.records = [];
    FakeXhr.handler = (xhr) => {
      xhr.onerror?.();
    };
    const netError = await client.eventFiles.upload(new Blob(["d"]));
    expect(netError).toMatchObject({ data: null, status: 0, error: { code: "" } });

    // XHR timeout resolves status 0 without hanging.
    FakeXhr.records = [];
    FakeXhr.handler = (xhr) => {
      xhr.ontimeout?.();
    };
    const timedOut = await client.eventFiles.upload(new Blob(["e"]));
    expect(timedOut).toMatchObject({ data: null, status: 0, error: { message: "Upload timed out", code: "" } });
  });

  it("aborts immediately during 401 refresh without resending XHR", async () => {
    vi.stubGlobal("location", { origin: ORIGIN, href: `${ORIGIN}/`, assign: vi.fn() });
    vi.stubGlobal("XMLHttpRequest", FakeXhr);
    let resolveRefresh: ((value: Response) => void) | undefined;
    fetchMock.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          resolveRefresh = resolve;
        }),
    );
    FakeXhr.handler = (xhr) => {
      xhr.respond(401, { message: "Expired", slug: "token-expired" });
    };

    const controller = new AbortController();
    const client = createClient({ app: "app-1", database: "db-1" });
    const pending = client.eventFiles.upload(new Blob(["a"]), { signal: controller.signal });

    await vi.waitFor(() => expect(resolveRefresh).toBeDefined());
    controller.abort(new Error("cancelled during refresh"));

    const result = await pending;
    expect(result).toMatchObject({ data: null, status: 0, error: { message: "cancelled during refresh" } });
    expect(FakeXhr.records).toHaveLength(1);
    resolveRefresh?.(new Response(null, { status: 204 }));
  });

  it("rejects malformed 200 upload responses with status 0 instead of returning undefined fields", async () => {
    fetchMock
      .mockResolvedValueOnce(new Response("<html>proxy</html>", { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ fileId: "", filename: "a.txt", contentType: "text/plain", size: 1 }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({}), { status: 200 }));
    const client = createClient({ url: API_URL, key: KEY });

    const html = await client.eventFiles.upload(new Blob(["a"]));
    expect(html).toMatchObject({ data: null, status: 0, error: { message: "Unexpected upload response.", code: "" } });

    const emptyId = await client.eventFiles.upload(new Blob(["a"]));
    expect(emptyId).toMatchObject({ data: null, status: 0, error: { message: "Unexpected upload response.", code: "" } });

    const missingFields = await client.eventFiles.upload(new Blob(["a"]));
    expect(missingFields).toMatchObject({ data: null, status: 0, error: { message: "Unexpected upload response.", code: "" } });
  });

  it("falls back to fetch without forcing JSON Content-Type outside a browser", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          fileId: "file-node",
          filename: "file",
          contentType: "text/plain",
          size: 5,
          message: "File uploaded successfully",
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );

    const client = createClient({ url: API_URL, key: KEY });
    const result = await client.eventFiles.upload(new Blob(["hello"], { type: "text/plain" }));

    expect(result).toEqual({
      data: { fileId: "file-node", name: "file", contentType: "text/plain", size: 5 },
      error: null,
      count: null,
      status: 200,
    });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`${API_URL}/query/files`);
    expect(init.method).toBe("POST");
    expect(init.body).toBeInstanceOf(FormData);
    expect((init.headers as Record<string, string>)["Content-Type"]).toBeUndefined();
    expect((init.headers as Record<string, string>).Authorization).toBe(`Bearer ${KEY}`);
  });

  it("resolves status 0 when an upload is aborted before or during transfer", async () => {
    vi.stubGlobal("XMLHttpRequest", FakeXhr);
    const client = createClient({ url: API_URL, key: KEY });

    const preAborted = await client.eventFiles.upload(new Blob(["a"]), {
      signal: AbortSignal.abort(new Error("stopped early")),
    });
    expect(preAborted).toMatchObject({ data: null, status: 0, error: { message: "stopped early" } });
    expect(FakeXhr.records).toHaveLength(0);

    const controller = new AbortController();
    let activeXhr: FakeXhr | undefined;
    FakeXhr.handler = (xhr) => {
      activeXhr = xhr;
    };
    const pending = client.eventFiles.upload(new Blob(["abc"]), { signal: controller.signal });
    expect(activeXhr).toBeDefined();
    controller.abort(new Error("user cancelled"));
    const aborted = await pending;
    expect(aborted).toMatchObject({ data: null, status: 0, error: { message: "user cancelled" } });
    expect(FakeXhr.records[0].aborted).toBe(true);
  });

  it("propagates eventFiles through client.database(id) on key and app clients independently of database files", async () => {
    vi.stubGlobal("location", { origin: ORIGIN, href: `${ORIGIN}/`, assign: vi.fn() });
    const keyClient = createClient({ url: API_URL, key: KEY, database: "db-1" });
    const appClient = createClient({ app: "app-1", database: "db-1" });

    expect(keyClient.database("db-2").eventFiles).toBe(keyClient.eventFiles);
    expect(appClient.database("db-2").eventFiles).toBe(appClient.eventFiles);
    expect(keyClient.database("db-2").files).not.toBe(keyClient.files);
    expect(appClient.database("db-2").files).not.toBe(appClient.files);
  });
});

describe("eventFiles.blob", () => {
  it.each([
    ["image/png", "image/png"],
    ["image/jpeg", "image/jpeg"],
    ["image/webp", "image/webp"],
    ["image/gif", "image/gif"],
    ["application/pdf", "application/pdf"],
    ["text/csv", "text/plain;charset=utf-8"],
    ["text/csv; charset=iso-8859-1", "text/plain;charset=iso-8859-1"],
    ["image/svg+xml", "text/plain;charset=utf-8"],
    ["application/xhtml+xml", "text/plain;charset=utf-8"],
    ["application/json", "text/plain;charset=utf-8"],
    ["application/problem+json", "text/plain;charset=utf-8"],
    ["application/xml", "text/plain;charset=utf-8"],
    ["text/html", "text/plain;charset=utf-8"],
    ["application/javascript", "application/octet-stream"],
    ["audio/mpeg", "audio/mpeg"],
    ["video/mp4", "video/mp4"],
    ["application/zip", "application/octet-stream"],
    ["", "application/octet-stream"],
  ])("maps content-type %s to safe blob type %s", async (serverType, expectedType) => {
    fetchMock.mockResolvedValueOnce(
      new Response(new Uint8Array([1, 2, 3]), {
        status: 200,
        headers: serverType ? { "content-type": serverType } : {},
      }),
    );
    const client = createClient({ url: API_URL, key: KEY });

    const result = await client.eventFiles.blob({ fileId: "file-1" });

    expect(result.error).toBeNull();
    expect(result.status).toBe(200);
    expect(result.data?.type).toBe(expectedType);
    expect(inlineOpenType(serverType) ?? "application/octet-stream").toBe(expectedType);
  });

  it("encodes executionUuid or eventUuid and refuses both at runtime", async () => {
    fetchMock
      .mockResolvedValueOnce(new Response(new Uint8Array([1]), { status: 200, headers: { "content-type": "image/png" } }))
      .mockResolvedValueOnce(new Response(new Uint8Array([2]), { status: 200, headers: { "content-type": "image/png" } }))
      .mockResolvedValueOnce(new Response(new Uint8Array([3]), { status: 200, headers: { "content-type": "image/png" } }));
    const client = createClient({ url: API_URL, key: KEY });

    await client.eventFiles.blob({ fileId: "f-1" });
    await client.eventFiles.blob({ fileId: "f-2", executionUuid: "exec-1" });
    await client.eventFiles.blob({ fileId: "f-3", eventUuid: "ev-1" });

    expect(String(fetchMock.mock.calls[0][0])).toBe(`${API_URL}/query/files/f-1/content`);
    expect(String(fetchMock.mock.calls[1][0])).toBe(`${API_URL}/query/files/f-2/content?executionUuid=exec-1`);
    expect(String(fetchMock.mock.calls[2][0])).toBe(`${API_URL}/query/files/f-3/content?eventUuid=ev-1`);

    const both = await client.eventFiles.blob({
      fileId: "f-4",
      executionUuid: "exec-1",
      eventUuid: "ev-1",
    } as unknown as { fileId: string; executionUuid?: string });
    expect(both).toMatchObject({ data: null, status: 0, error: { code: "file-parent-ambiguous" } });
    expect(fetchMock).toHaveBeenCalledTimes(3);

    fetchMock.mockResolvedValueOnce(
      new Response(new Uint8Array([4]), { status: 200, headers: { "content-type": "image/png" } }),
    );
    await client.eventFiles.blob({ fileId: "a/b?c#d" });
    expect(String(fetchMock.mock.calls[3][0])).toBe(`${API_URL}/query/files/a%2Fb%3Fc%23d/content`);
  });
});

describe("eventFiles.download", () => {
  it("returns download-unavailable outside a browser DOM without fetching", async () => {
    const client = createClient({ url: API_URL, key: KEY });
    const result = await client.eventFiles.download({ fileId: "f-1", name: "report.csv" });

    expect(result).toMatchObject({ data: null, status: 0, error: { code: "download-unavailable" } });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("names the file from ref.name or getQueryFile, clicks <a download>, and revokes the blob URL", async () => {
    const clicked: { href: string; download: string; removed: boolean }[] = [];
    const appended: unknown[] = [];
    const fakeDocument = {
      body: {
        appendChild: (node: unknown) => appended.push(node),
      },
      createElement: () => {
        const anchor = {
          href: "",
          download: "",
          rel: "",
          style: { display: "" },
          removed: false,
          click() {
            clicked.push({ href: this.href, download: this.download, removed: this.removed });
          },
          remove() {
            this.removed = true;
          },
        };
        return anchor;
      },
    };
    const createObjectURL = vi.fn(() => "blob:https://app.oaiz.test/1");
    const revokeObjectURL = vi.fn();
    vi.stubGlobal("document", fakeDocument);
    vi.spyOn(URL, "createObjectURL").mockImplementation(createObjectURL);
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(revokeObjectURL);

    fetchMock
      .mockResolvedValueOnce(
        new Response(new Uint8Array([97, 98]), { status: 200, headers: { "content-type": "text/csv" } }),
      )
      .mockResolvedValueOnce(
        new Response(new Uint8Array([99]), { status: 200, headers: { "content-type": "application/pdf" } }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            id: "f-2",
            filename: "server-name.pdf",
            contentType: "application/pdf",
            size: 1,
            sha256: "abc",
            organisationUuid: "org-1",
            createdAt: "2026-12-01T00:00:00Z",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );

    const client = createClient({ url: API_URL, key: KEY });

    const named = await client.eventFiles.download({ fileId: "f-1", name: "custom.csv" });
    expect(named).toEqual({ data: null, error: null, count: null, status: 200 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(clicked[0]).toEqual({ href: "blob:https://app.oaiz.test/1", download: "custom.csv", removed: false });
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:https://app.oaiz.test/1");

    const fetchedName = await client.eventFiles.download({ fileId: "f-2", executionUuid: "exec-9" });
    expect(fetchedName).toEqual({ data: null, error: null, count: null, status: 200 });
    expect(String(fetchMock.mock.calls[2][0])).toBe(`${API_URL}/query/files/f-2?executionUuid=exec-9`);
    expect(clicked[1]).toEqual({ href: "blob:https://app.oaiz.test/1", download: "server-name.pdf", removed: false });
    expect(revokeObjectURL).toHaveBeenCalledTimes(2);
    expect(appended).toHaveLength(2);
  });

  it("revokes the blob URL and removes the anchor when link.click throws, and propagates getQueryFile errors", async () => {
    let removed = false;
    const fakeDocument = {
      body: { appendChild: vi.fn() },
      createElement: () => ({
        href: "",
        download: "",
        rel: "",
        style: { display: "" },
        click() {
          throw new Error("click blocked");
        },
        remove() {
          removed = true;
        },
      }),
    };
    const revokeObjectURL = vi.fn();
    vi.stubGlobal("document", fakeDocument);
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:https://app.oaiz.test/2");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(revokeObjectURL);

    fetchMock
      .mockResolvedValueOnce(new Response(new Uint8Array([1]), { status: 200, headers: { "content-type": "image/png" } }))
      .mockResolvedValueOnce(new Response(new Uint8Array([2]), { status: 200, headers: { "content-type": "image/png" } }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ message: "File not found", slug: "file-not-found" }), {
          status: 404,
          headers: { "content-type": "application/json" },
        }),
      );

    const client = createClient({ url: API_URL, key: KEY });

    const clickFailed = await client.eventFiles.download({ fileId: "f-1", name: "a.png" });
    expect(clickFailed).toMatchObject({ data: null, status: 0, error: { message: "click blocked" } });
    expect(removed).toBe(true);
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:https://app.oaiz.test/2");

    const metaFailed = await client.eventFiles.download({ fileId: "f-2", eventUuid: "ev-2" });
    expect(metaFailed.status).toBe(404);
    expect(metaFailed.error).toBeInstanceOf(FileNotAvailableError);
    expect(String(fetchMock.mock.calls[2][0])).toBe(`${API_URL}/query/files/f-2?eventUuid=ev-2`);
  });
});

describe("typed file errors", () => {
  it("maps 413, 415, 400, 422 (with fileIds) and 404 to OaizFileError subclasses with enumerable fields", async () => {
    fetchMock
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ message: "File too large", slug: "file-too-large", hints: ["Max 30 MiB"] }), {
          status: 413,
          headers: { "content-type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ message: "Executable not allowed", slug: "file-type-not-allowed" }), {
          status: 415,
          headers: { "content-type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ message: "At most 50 files", slug: "too-many-files" }), {
          status: 400,
          headers: { "content-type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            message: "Foreign upload",
            slug: "file-not-attachable",
            uuids: ["f-other-1", "f-other-2"],
          }),
          { status: 422, headers: { "content-type": "application/json" } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ message: "File not found", slug: "file-not-found" }), {
          status: 404,
          headers: { "content-type": "application/json" },
        }),
      );

    const client = createClient({ url: API_URL, key: KEY });

    const tooLarge = await client.eventFiles.upload(new Blob(["big"]));
    expect(tooLarge.status).toBe(413);
    expect(tooLarge.error).toBeInstanceOf(FileTooLargeError);
    expect(tooLarge.error).toBeInstanceOf(OaizFileError);
    expect(tooLarge.error).toBeInstanceOf(Error);
    expect({ ...tooLarge.error }).toEqual({
      message: "File too large",
      code: "file-too-large",
      hints: ["Max 30 MiB"],
      status: 413,
    });

    const badType = await client.eventFiles.upload(new Blob(["exe"]));
    expect(badType.status).toBe(415);
    expect(badType.error).toBeInstanceOf(FileTypeNotAllowedError);
    expect(badType.error).toBeInstanceOf(OaizFileError);

    const tooMany = await client.events.publish({ eventType: { provider: "custom", name: "x" } });
    expect(tooMany.status).toBe(400);
    expect(tooMany.error).toBeInstanceOf(TooManyFilesError);
    expect(tooMany.error).toBeInstanceOf(OaizFileError);

    const notAttachable = await client.events.publish({ eventType: { provider: "custom", name: "x" } });
    expect(notAttachable.status).toBe(422);
    expect(notAttachable.error).toBeInstanceOf(FileNotAttachableError);
    expect((notAttachable.error as FileNotAttachableError).fileIds).toEqual(["f-other-1", "f-other-2"]);
    expect({ ...notAttachable.error }).toEqual({
      message: "Foreign upload",
      code: "file-not-attachable",
      hints: [],
      status: 422,
      fileIds: ["f-other-1", "f-other-2"],
    });

    const missing = await client.eventFiles.blob({ fileId: "missing" });
    expect(missing.status).toBe(404);
    expect(missing.error).toBeInstanceOf(FileNotAvailableError);
    expect(missing.error).toBeInstanceOf(OaizFileError);

    // Error body carrying slug and uuids without message still maps to FileNotAttachableError.
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ slug: "file-not-attachable", uuids: ["f-no-msg"] }), {
        status: 422,
        headers: { "content-type": "application/json" },
      }),
    );
    const noMsg = await client.events.publish({ eventType: { provider: "custom", name: "x" } });
    expect(noMsg.status).toBe(422);
    expect(noMsg.error).toBeInstanceOf(FileNotAttachableError);
    expect((noMsg.error as FileNotAttachableError).fileIds).toEqual(["f-no-msg"]);
  });
});
