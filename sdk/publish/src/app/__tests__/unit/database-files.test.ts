import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createClient,
  FileNotAttachableError,
  FileNotAvailableError,
  FileTooLargeError,
  FileTypeNotAllowedError,
  OaizDatabaseFiles,
  OaizFileError,
} from "../../index";

const API_URL = "https://api.oaiz.test";
const KEY = "oai_server_key";
const ORIGIN = "https://app.oaiz.test";
const DB_ID = "7e570000-0000-4000-8000-0000000000d1";
const DB_ID_2 = "7e570000-0000-4000-8000-0000000000d2";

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

function keyDatabaseFiles(database: string | undefined = DB_ID, url = API_URL): OaizDatabaseFiles {
  return createClient({ url, key: KEY, database }).files;
}

function appDatabaseFiles(database = DB_ID): OaizDatabaseFiles {
  return createClient({ app: "app-1", database }).files;
}

function stubBrowserDownload() {
  const clicked: { href: string; download: string; removed: boolean }[] = [];
  const appended: unknown[] = [];
  const fakeDocument = {
    body: {
      appendChild: (node: unknown) => appended.push(node),
    },
    createElement: () => ({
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
    }),
  };
  const createObjectURL = vi.fn(() => "blob:https://app.oaiz.test/db-file-1");
  const revokeObjectURL = vi.fn();
  vi.stubGlobal("document", fakeDocument);
  vi.spyOn(URL, "createObjectURL").mockImplementation(createObjectURL);
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(revokeObjectURL);
  return { clicked, appended, createObjectURL, revokeObjectURL };
}

beforeEach(() => {
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  FakeXhr.records = [];
  FakeXhr.handler = () => {};
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("OaizDatabaseFiles.upload", () => {
  it("uploads multipart form data over XHR with X-OAIZ-Request, withCredentials and no Authorization on an app client", async () => {
    vi.stubGlobal("location", { origin: ORIGIN, href: `${ORIGIN}/`, assign: vi.fn() });
    vi.stubGlobal("XMLHttpRequest", FakeXhr);
    const progressEvents: { loaded: number; total: number }[] = [];
    FakeXhr.handler = (xhr) => {
      xhr.emitProgress(4, 8);
      xhr.emitProgress(8, 8);
      xhr.respond(201, {
        fileId: "file-1",
        filename: "house.png",
        contentType: "image/png",
        size: 8,
        readUrl: `/__oaiz/api/storage/databases/${DB_ID}/files/file-1/content?token=tok-1`,
      });
    };

    const files = appDatabaseFiles();
    const result = await files.upload(new Blob(["12345678"], { type: "image/png" }), {
      name: "house.png",
      onProgress: (progress) => progressEvents.push(progress),
    });

    expect(result).toEqual({
      data: {
        id: "file-1",
        name: "house.png",
        contentType: "image/png",
        size: 8,
        readUrl: `/__oaiz/api/storage/databases/${DB_ID}/files/file-1/content?token=tok-1`,
      },
      error: null,
      count: null,
      status: 201,
    });
    expect(progressEvents).toEqual([
      { loaded: 4, total: 8 },
      { loaded: 8, total: 8 },
    ]);
    expect(FakeXhr.records).toHaveLength(1);
    const sent = FakeXhr.records[0];
    expect(sent.method).toBe("POST");
    expect(sent.url).toBe(`${ORIGIN}/__oaiz/api/storage/databases/${DB_ID}/files`);
    expect(sent.withCredentials).toBe(true);
    expect(sent.headers["X-OAIZ-Request"]).toBe("1");
    expect(Object.keys(sent.headers).some((header) => header.toLowerCase() === "authorization")).toBe(false);
    expect(Object.keys(sent.headers).some((header) => header.toLowerCase() === "content-type")).toBe(false);
    const part = (sent.body as FormData).get("file") as File;
    expect(part.name).toBe("house.png");
    expect(await part.text()).toBe("12345678");
  });

  it("uploads with Bearer Authorization and prefixes root-relative readUrl with API base in key mode", async () => {
    vi.stubGlobal("XMLHttpRequest", FakeXhr);
    FakeXhr.handler = (xhr) => {
      xhr.respond(201, {
        fileId: "file-2",
        filename: "lease.pdf",
        contentType: "application/pdf",
        size: 4,
        readUrl: `/storage/databases/${DB_ID}/files/file-2/content?token=tok-2`,
      });
    };

    const files = keyDatabaseFiles(DB_ID, `${API_URL}/`);
    const result = await files.upload(new File(["%PDF"], "lease.pdf", { type: "application/pdf" }));

    expect(result).toEqual({
      data: {
        id: "file-2",
        name: "lease.pdf",
        contentType: "application/pdf",
        size: 4,
        readUrl: `${API_URL}/storage/databases/${DB_ID}/files/file-2/content?token=tok-2`,
      },
      error: null,
      count: null,
      status: 201,
    });
    expect(FakeXhr.records[0].url).toBe(`${API_URL}/storage/databases/${DB_ID}/files`);
    expect(FakeXhr.records[0].withCredentials).toBe(false);
    expect(FakeXhr.records[0].headers.Authorization).toBe(`Bearer ${KEY}`);
  });

  it("falls back to fetch outside a browser and resolves status 0 on pre-abort or in-flight abort", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          fileId: "file-node",
          filename: "file",
          contentType: "text/plain",
          size: 5,
          readUrl: `/storage/databases/${DB_ID}/files/file-node/content?token=tok-n`,
        }),
        { status: 201, headers: { "content-type": "application/json" } },
      ),
    );

    const files = keyDatabaseFiles();
    const uploaded = await files.upload(new Blob(["hello"], { type: "text/plain" }));
    expect(uploaded.status).toBe(201);
    expect(uploaded.data?.id).toBe("file-node");
    expect(uploaded.data?.readUrl).toBe(`${API_URL}/storage/databases/${DB_ID}/files/file-node/content?token=tok-n`);

    vi.stubGlobal("XMLHttpRequest", FakeXhr);
    const preAborted = await files.upload(new Blob(["a"]), {
      signal: AbortSignal.abort(new Error("cancelled before start")),
    });
    expect(preAborted).toMatchObject({ data: null, status: 0, error: { message: "cancelled before start" } });
    expect(FakeXhr.records).toHaveLength(0);

    const controller = new AbortController();
    let active: FakeXhr | undefined;
    FakeXhr.handler = (xhr) => {
      active = xhr;
    };
    const pending = files.upload(new Blob(["abc"]), { signal: controller.signal });
    expect(active).toBeDefined();
    controller.abort(new Error("cancelled mid-flight"));
    const aborted = await pending;
    expect(aborted).toMatchObject({ data: null, status: 0, error: { message: "cancelled mid-flight" } });
    expect(FakeXhr.records[0].aborted).toBe(true);
  });

  it("renews an app session once on a renewable 401 over XHR", async () => {
    vi.stubGlobal("location", { origin: ORIGIN, href: `${ORIGIN}/`, assign: vi.fn() });
    vi.stubGlobal("XMLHttpRequest", FakeXhr);
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
    let attempt = 0;
    FakeXhr.handler = (xhr) => {
      attempt += 1;
      if (attempt === 1) {
        xhr.respond(401, { message: "Expired", slug: "token-expired" });
      } else {
        xhr.respond(201, {
          fileId: "file-3",
          filename: "photo.png",
          contentType: "image/png",
          size: 3,
          readUrl: `/__oaiz/api/storage/databases/${DB_ID}/files/file-3/content?token=tok-3`,
        });
      }
    };

    const files = appDatabaseFiles();
    const result = await files.upload(new Blob(["png"], { type: "image/png" }), { name: "photo.png" });
    expect(result.status).toBe(201);
    expect(result.data?.id).toBe("file-3");
    expect(FakeXhr.records).toHaveLength(2);
    expect(String(fetchMock.mock.calls[0][0])).toBe(`${ORIGIN}/__oaiz/auth/refresh`);
  });

  it("resolves status 0 instead of throwing on malformed or non-JSON 201 upload responses", async () => {
    fetchMock
      .mockResolvedValueOnce(new Response("<html>proxy</html>", { status: 201 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({}), { status: 201 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ fileId: "file-x", filename: "a.png", contentType: "image/png", size: 1 }),
          { status: 201 },
        ),
      );
    const files = keyDatabaseFiles();

    for (let i = 0; i < 3; i += 1) {
      const res = await files.upload(new Blob(["a"]));
      expect(res).toMatchObject({
        data: null,
        status: 0,
        error: { message: "Unexpected upload response.", code: "" },
      });
    }
  });
});

describe("OaizDatabaseFiles.get", () => {
  it("resolves status 0 on malformed 200 metadata responses", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ fileId: "file-10" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );

    const keyFiles = keyDatabaseFiles();
    const res = await keyFiles.get("file-10");
    expect(res).toMatchObject({
      data: null,
      status: 0,
      error: { message: "Unexpected file response.", code: "" },
    });
  });
  it("reads metadata from the database file route and resolves readUrl per client mode", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          fileId: "file-10",
          filename: "floorplan.png",
          contentType: "image/png",
          size: 420,
          readUrl: `/storage/databases/${DB_ID}/files/file-10/content?token=fresh-key`,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );

    const keyFiles = keyDatabaseFiles();
    const keyResult = await keyFiles.get("file-10");
    expect(keyResult).toEqual({
      data: {
        id: "file-10",
        name: "floorplan.png",
        contentType: "image/png",
        size: 420,
        readUrl: `${API_URL}/storage/databases/${DB_ID}/files/file-10/content?token=fresh-key`,
      },
      error: null,
      count: null,
      status: 200,
    });
    expect(String(fetchMock.mock.calls[0][0])).toBe(`${API_URL}/storage/databases/${DB_ID}/files/file-10`);

    vi.stubGlobal("location", { origin: ORIGIN, href: `${ORIGIN}/`, assign: vi.fn() });
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          fileId: "file-10",
          filename: "floorplan.png",
          contentType: "image/png",
          size: 420,
          readUrl: `/__oaiz/api/storage/databases/${DB_ID}/files/file-10/content?token=fresh-app`,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
    const appFiles = appDatabaseFiles();
    const appResult = await appFiles.get("file-10");
    expect(appResult.data?.readUrl).toBe(`/__oaiz/api/storage/databases/${DB_ID}/files/file-10/content?token=fresh-app`);
    expect(String(fetchMock.mock.calls[1][0])).toBe(`${ORIGIN}/__oaiz/api/storage/databases/${DB_ID}/files/file-10`);
  });
});

describe("OaizDatabaseFiles.download", () => {
  it("returns download-unavailable outside a browser DOM without fetching", async () => {
    const files = keyDatabaseFiles();
    const result = await files.download({
      id: "file-1",
      name: "lease.pdf",
      contentType: "application/pdf",
      size: 4,
      readUrl: `/storage/databases/${DB_ID}/files/file-1/content?token=tok-1`,
    });

    expect(result).toMatchObject({ data: null, status: 0, error: { code: "download-unavailable" } });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("downloads through readUrl in key mode (prefixing root-relative paths) and app mode, names the file, and revokes the blob URL", async () => {
    const { clicked, revokeObjectURL } = stubBrowserDownload();

    fetchMock
      .mockResolvedValueOnce(
        new Response(new Uint8Array([37, 80, 68, 70]), { status: 200, headers: { "content-type": "application/pdf" } }),
      )
      .mockResolvedValueOnce(
        new Response(new Uint8Array([1, 2]), { status: 200, headers: { "content-type": "image/png" } }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            fileId: "file-3",
            filename: "server-lease.pdf",
            contentType: "application/pdf",
            size: 2,
            readUrl: `/storage/databases/${DB_ID}/files/file-3/content?token=tok-3`,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(new Uint8Array([3, 4]), { status: 200, headers: { "content-type": "application/pdf" } }),
      );

    const keyFiles = keyDatabaseFiles();
    // Root-relative readUrl as returned by from().select() in key mode gets prefixed with API_URL.
    const fromCell = await keyFiles.download(
      {
        id: "file-1",
        name: "lease.pdf",
        contentType: "application/pdf",
        size: 4,
        readUrl: `/storage/databases/${DB_ID}/files/file-1/content?token=tok-1`,
      },
      { name: "signed-lease.pdf" },
    );
    expect(fromCell).toEqual({ data: null, error: null, count: null, status: 200 });
    expect(String(fetchMock.mock.calls[0][0])).toBe(`${API_URL}/storage/databases/${DB_ID}/files/file-1/content?token=tok-1`);
    expect((fetchMock.mock.calls[0][1] as RequestInit).headers).toMatchObject({ Authorization: `Bearer ${KEY}` });
    expect(clicked[0]).toEqual({
      href: "blob:https://app.oaiz.test/db-file-1",
      download: "signed-lease.pdf",
      removed: false,
    });
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:https://app.oaiz.test/db-file-1");

    // App-host root-relative readUrl fetches on the app origin with X-OAIZ-Request.
    vi.stubGlobal("location", { origin: ORIGIN, href: `${ORIGIN}/`, assign: vi.fn() });
    const appFiles = appDatabaseFiles();
    const appDownload = await appFiles.download({
      id: "file-2",
      name: "photo.png",
      contentType: "image/png",
      size: 2,
      readUrl: `/__oaiz/api/storage/databases/${DB_ID}/files/file-2/content?token=tok-2`,
    });
    expect(appDownload).toEqual({ data: null, error: null, count: null, status: 200 });
    expect(String(fetchMock.mock.calls[1][0])).toBe(
      `${ORIGIN}/__oaiz/api/storage/databases/${DB_ID}/files/file-2/content?token=tok-2`,
    );
    expect(clicked[1].download).toBe("photo.png");

    // Passing only an id resolves metadata via get() first.
    const byId = await keyFiles.download("file-3");
    expect(byId).toEqual({ data: null, error: null, count: null, status: 200 });
    expect(String(fetchMock.mock.calls[2][0])).toBe(`${API_URL}/storage/databases/${DB_ID}/files/file-3`);
    expect(String(fetchMock.mock.calls[3][0])).toBe(
      `${API_URL}/storage/databases/${DB_ID}/files/file-3/content?token=tok-3`,
    );
    expect(clicked[2].download).toBe("server-lease.pdf");
    expect(revokeObjectURL).toHaveBeenCalledTimes(3);
  });

  it("refuses cross-origin, traversal, and non-content readUrls without sending credentials", async () => {
    stubBrowserDownload();
    const keyFiles = keyDatabaseFiles();
    const badUrls = [
      "https://evil.example/storage/databases/db-1/files/file-1/content?token=tok",
      "//evil.example/storage/databases/db-1/files/file-1/content?token=tok",
      "http://api.oaiz.test/storage/databases/db-1/files/file-1/content?token=tok",
      `${API_URL}/other/route`,
      "/storage/databases/../files/../content?token=tok",
      "/storage/databases/%2e%2e/files/file-1/content?token=tok",
      "/storage/databases/db-1/files/%2e%2e/content?token=tok",
      "/storage/databases/db-1%2fother/files/file-1/content?token=tok",
    ];
    for (const readUrl of badUrls) {
      const refused = await keyFiles.download({
        id: "file-1",
        name: "evil.png",
        contentType: "image/png",
        size: 1,
        readUrl,
      });
      expect(refused).toMatchObject({ data: null, status: 0, error: { code: "file-read-url-invalid" } });
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("looks up metadata when given an id-only object and maps 404 content errors to FileNotAvailableError", async () => {
    const { clicked, revokeObjectURL } = stubBrowserDownload();
    fetchMock
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            fileId: "file-4",
            filename: "id-only.pdf",
            contentType: "application/pdf",
            size: 3,
            readUrl: `/storage/databases/${DB_ID}/files/file-4/content?token=tok-4`,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { "content-type": "application/pdf" } }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ message: "not-found: the file was not found", slug: "file-not-found" }), {
          status: 404,
          headers: { "content-type": "application/json" },
        }),
      );

    const keyFiles = keyDatabaseFiles();
    const ok = await keyFiles.download({ id: "file-4" });
    expect(ok).toEqual({ data: null, error: null, count: null, status: 200 });
    expect(clicked[0].download).toBe("id-only.pdf");
    expect(revokeObjectURL).toHaveBeenCalledTimes(1);

    const missing = await keyFiles.download({
      id: "file-4",
      readUrl: `/storage/databases/${DB_ID}/files/file-4/content?token=expired`,
    });
    expect(missing.status).toBe(404);
    expect(missing.error).toBeInstanceOf(FileNotAvailableError);
  });

  it("resolves status 0 without triggering a download when aborted before or during transfer", async () => {
    const { clicked, revokeObjectURL } = stubBrowserDownload();
    const keyFiles = keyDatabaseFiles();

    const preAborted = await keyFiles.download(
      {
        id: "file-5",
        name: "photo.png",
        readUrl: `/storage/databases/${DB_ID}/files/file-5/content?token=tok-5`,
      },
      { signal: AbortSignal.abort(new Error("aborted before start")) },
    );
    expect(preAborted).toMatchObject({
      data: null,
      status: 0,
      error: { message: "aborted before start" },
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(clicked).toHaveLength(0);

    const controller = new AbortController();
    fetchMock.mockImplementationOnce(async () => {
      controller.abort(new Error("aborted during read"));
      return new Response(new Uint8Array([1, 2, 3]), {
        status: 200,
        headers: { "content-type": "image/png" },
      });
    });
    const midFlight = await keyFiles.download(
      {
        id: "file-5",
        name: "photo.png",
        readUrl: `/storage/databases/${DB_ID}/files/file-5/content?token=tok-5`,
      },
      { signal: controller.signal },
    );
    expect(midFlight).toMatchObject({
      data: null,
      status: 0,
      error: { message: "aborted during read" },
    });
    expect(clicked).toHaveLength(0);
    expect(revokeObjectURL).not.toHaveBeenCalled();
  });
});

describe("selected database resolution", () => {
  it("resolves with the established missing-database error when a key client has no database selected", async () => {
    stubBrowserDownload();
    const client = createClient({ url: API_URL, key: KEY });

    const upload = await client.files.upload(new Blob(["a"]));
    expect(upload).toMatchObject({
      data: null,
      status: 0,
      error: { message: "Select an OAIZ database with client.database(id) first.", code: "" },
    });

    const get = await client.files.get("file-1");
    expect(get).toMatchObject({
      data: null,
      status: 0,
      error: { message: "Select an OAIZ database with client.database(id) first.", code: "" },
    });

    const download = await client.files.download({
      id: "file-1",
      name: "a.txt",
      contentType: "text/plain",
      size: 1,
      readUrl: `/storage/databases/${DB_ID}/files/file-1/content?token=tok`,
    });
    expect(download).toMatchObject({
      data: null,
      status: 0,
      error: { message: "Select an OAIZ database with client.database(id) first.", code: "" },
    });
    expect(fetchMock).not.toHaveBeenCalled();

    // Selecting a database with client.database(id) enables files on that database while root stays unselected.
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          fileId: "file-scoped",
          filename: "receipt.pdf",
          contentType: "application/pdf",
          size: 4,
          readUrl: `/storage/databases/${DB_ID_2}/files/file-scoped/content?token=tok-scoped`,
        }),
        { status: 201, headers: { "content-type": "application/json" } },
      ),
    );
    const scopedUpload = await client.database(DB_ID_2).files.upload(new File(["%PDF"], "receipt.pdf"));
    expect(scopedUpload.status).toBe(201);
    expect(scopedUpload.data?.id).toBe("file-scoped");
    expect(String(fetchMock.mock.calls[0][0])).toBe(`${API_URL}/storage/databases/${DB_ID_2}/files`);
  });

  it("scopes database(id).files to the new database while keeping eventFiles shared on key and app clients", async () => {
    vi.stubGlobal("location", { origin: ORIGIN, href: `${ORIGIN}/`, assign: vi.fn() });

    const keyRoot = createClient({ url: API_URL, key: KEY, database: DB_ID });
    const keyOther = keyRoot.database(DB_ID_2);
    expect(keyRoot.files).toBeInstanceOf(OaizDatabaseFiles);
    expect(keyOther.files).toBeInstanceOf(OaizDatabaseFiles);
    expect(keyOther.files).not.toBe(keyRoot.files);
    expect(keyOther.eventFiles).toBe(keyRoot.eventFiles);

    const appRoot = createClient({ app: "app-1", database: DB_ID });
    const appOther = appRoot.database(DB_ID_2);
    expect(appRoot.files).toBeInstanceOf(OaizDatabaseFiles);
    expect(appOther.files).toBeInstanceOf(OaizDatabaseFiles);
    expect(appOther.files).not.toBe(appRoot.files);
    expect(appOther.eventFiles).toBe(appRoot.eventFiles);

    fetchMock
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            fileId: "file-db1",
            filename: "one.png",
            contentType: "image/png",
            size: 1,
            readUrl: `/storage/databases/${DB_ID}/files/file-db1/content?token=t1`,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            fileId: "file-db2",
            filename: "two.png",
            contentType: "image/png",
            size: 2,
            readUrl: `/storage/databases/${DB_ID_2}/files/file-db2/content?token=t2`,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            fileId: "file-receipt",
            filename: "receipt.pdf",
            contentType: "application/pdf",
            size: 4,
            readUrl: `/__oaiz/api/storage/databases/${DB_ID_2}/files/file-receipt/content?token=t3`,
          }),
          { status: 201, headers: { "content-type": "application/json" } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ rows: [], count: 1 }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );

    await keyRoot.files.get("file-db1");
    await keyOther.files.get("file-db2");
    expect(String(fetchMock.mock.calls[0][0])).toBe(`${API_URL}/storage/databases/${DB_ID}/files/file-db1`);
    expect(String(fetchMock.mock.calls[1][0])).toBe(`${API_URL}/storage/databases/${DB_ID_2}/files/file-db2`);

    const db = appRoot.database(DB_ID_2);
    const { data: receipt, error } = await db.files.upload(new File(["%PDF"], "receipt.pdf", { type: "application/pdf" }));
    expect(error).toBeNull();
    expect(receipt?.id).toBe("file-receipt");
    const updated = await db.from("invoices").update({ receipt: { id: receipt!.id } }).eq("id", "inv-1");
    expect(updated.error).toBeNull();
    expect(String(fetchMock.mock.calls[2][0])).toBe(`${ORIGIN}/__oaiz/api/storage/databases/${DB_ID_2}/files`);
    expect(String(fetchMock.mock.calls[3][0])).toBe(`${ORIGIN}/__oaiz/api/storage/databases/${DB_ID_2}/rows/update`);
  });
});

describe("typed database file errors", () => {
  it("maps 413, 415, 404, and 422 (including query-builder insert refusal) to OaizFileError subclasses", async () => {
    fetchMock
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ message: "File too large", slug: "file-too-large" }), {
          status: 413,
          headers: { "content-type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ message: "file type not allowed", slug: "file-type-not-allowed" }), {
          status: 415,
          headers: { "content-type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ message: "not-found: the file was not found", slug: "file-not-found" }), {
          status: 404,
          headers: { "content-type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            message: "unprocessable-entity: a file cell takes only an upload of your own",
            slug: "file-not-attachable",
            uuids: ["7e570000-0000-4000-8000-000000000999"],
          }),
          { status: 422, headers: { "content-type": "application/json" } },
        ),
      );

    const files = keyDatabaseFiles();

    const tooLarge = await files.upload(new Blob(["big"]));
    expect(tooLarge.status).toBe(413);
    expect(tooLarge.error).toBeInstanceOf(FileTooLargeError);
    expect(tooLarge.error).toBeInstanceOf(OaizFileError);

    const badType = await files.upload(new Blob(["exe"]));
    expect(badType.status).toBe(415);
    expect(badType.error).toBeInstanceOf(FileTypeNotAllowedError);
    expect(badType.error).toBeInstanceOf(OaizFileError);

    const missing = await files.get("7e570000-0000-4000-8000-000000000999");
    expect(missing.status).toBe(404);
    expect(missing.error).toBeInstanceOf(FileNotAvailableError);
    expect(missing.error).toBeInstanceOf(OaizFileError);

    const client = createClient({ url: API_URL, key: KEY, database: DB_ID });
    const insertRefused = await client
      .from("notes")
      .insert({ body: "hi", photo: "7e570000-0000-4000-8000-000000000999" });
    expect(insertRefused.status).toBe(422);
    expect(insertRefused.error).toBeInstanceOf(FileNotAttachableError);
    expect(insertRefused.error).toBeInstanceOf(OaizFileError);
    expect((insertRefused.error as FileNotAttachableError).fileIds).toEqual([
      "7e570000-0000-4000-8000-000000000999",
    ]);

    for (const action of ["update", "upsert"] as const) {
      fetchMock.mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            message: "unprocessable-entity: a file cell takes only an upload of your own",
            slug: "file-not-attachable",
            uuids: ["7e570000-0000-4000-8000-000000000998"],
          }),
          { status: 422, headers: { "content-type": "application/json" } },
        ),
      );
      const res =
        action === "update"
          ? await client.from("notes").update({ photo: "7e570000-0000-4000-8000-000000000998" }).eq("id", 1)
          : await client.from("notes").upsert({ id: 1, body: "hi", photo: "7e570000-0000-4000-8000-000000000998" });
      expect(res.status).toBe(422);
      expect(res.error).toBeInstanceOf(FileNotAttachableError);
      expect((res.error as FileNotAttachableError).fileIds).toEqual([
        "7e570000-0000-4000-8000-000000000998",
      ]);
    }
  });
});
