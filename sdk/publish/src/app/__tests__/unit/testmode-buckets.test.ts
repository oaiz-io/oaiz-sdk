import { readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createClient } from "../../index";
import {
  bucketContentDisposition,
  SERVED_TYPE_PATTERN,
  servedBucketContentType,
  sniffBucketContentType,
} from "../../testmode/buckets";
import { createTestServer, type OaizTestServer } from "../../testmode/server";

const APP_ID = "7e570000-0000-4000-8000-0000000000a1";
const DB_ID = "7e570000-0000-4000-8000-0000000000d1";
const ALICE_ID = "7e570000-0000-4000-8000-000000000001";
const BOB_ID = "7e570000-0000-4000-8000-000000000002";
const CONTRACTS_BUCKET_ID = "7e570000-0000-4000-8000-0000000000b1";
const OTHER_BUCKET_ID = "7e570000-0000-4000-8000-0000000000b2";
const READONLY_BUCKET_ID = "7e570000-0000-4000-8000-0000000000b3";
const UNKNOWN_BUCKET_ID = "7e570000-0000-4000-8000-0000000000b9";
const NIL_UUID = [8, 4, 4, 4, 12].map((length) => "0".repeat(length)).join("-");

interface RequestCase {
  name: string;
  op: "lookup" | "upload" | "list" | "get" | "content" | "delete" | "uploadStart" | "uploadPart" | "uploadComplete";
  bucket: "edit" | "view" | "missing" | "malformed" | "compact" | "upper";
  flagOff?: boolean;
  body?: string;
  bodyBase64?: string;
  padTo?: number;
  upload?: { path?: string; pathBase64?: string; noFile?: boolean; content?: string; contentRepeat?: [string, number] };
  capture?: string;
  /** Sends the request as a second member with Edit on the bucket. */
  as?: "other";
  /** An upload token: "$token:name", "changed:name", "truncated:name", or literal text. */
  token?: string;
  captureToken?: string;
  contentRange?: string;
  /** A part body: a string repeated a number of times. */
  partRepeat?: [string, number];
  range?: string;
  expect: {
    status: number;
    slug?: string;
    object?: Record<string, unknown>;
    body?: Record<string, unknown>;
    list?: { items: string[]; commonPrefixes: string[]; isTruncated: boolean };
    headers?: Record<string, string>;
    contentBase64?: string;
  };
}

interface ContentCases {
  passThroughPattern: string;
  uploads: { name: string; base64: string; stored: string; served: string; disposition: string }[];
  served: { name: string; stored: string; served: string; disposition: string }[];
  requests: RequestCase[];
}

// Core's component tests read the same cases from the file this one copies.
const contentCases = JSON.parse(
  readFileSync(new URL("../fixtures/bucketcontent/cases.json", import.meta.url), "utf8"),
) as ContentCases;
const ORIGIN = "https://notes.oaiz.test";

describe("testmode file buckets parity with Core", () => {
  let dir: string;
  let server: OaizTestServer;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "oaiz-testmode-buckets-"));
    await writeFile(
      join(dir, "members.json"),
      JSON.stringify({
        teams: [],
        members: [
          { id: ALICE_ID, name: "Alice", email: "alice@example.test" },
          { id: BOB_ID, name: "Bob", email: "bob@example.test" },
        ],
        grants: {},
        buckets: [
          { id: CONTRACTS_BUCKET_ID, name: "contracts", grant: "edit" },
          { id: OTHER_BUCKET_ID, name: "other-bucket", grant: "edit" },
          { id: READONLY_BUCKET_ID, name: "readonly-bucket", grant: "view" },
        ],
      }),
    );
    server = await createTestServer({ directory: dir });
    const cookie = server.sessionCookie(ALICE_ID, APP_ID);
    vi.stubGlobal("window", { location: { origin: ORIGIN, href: ORIGIN + "/" } });
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const rawUrl = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const fullUrl = rawUrl.startsWith("http") ? rawUrl : ORIGIN + rawUrl;
      const headers = new Headers(init?.headers);
      headers.set("sec-fetch-site", "same-origin");
      headers.set("cookie", cookie);
      return server.handle(new Request(fullUrl, { ...init, headers }));
    });
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    await server.close();
    await rm(dir, { recursive: true, force: true });
  });

  it("uploads a file over 30 MiB in parts and downloads it identical in ranges", async () => {
    const client = createClient({ app: APP_ID, database: DB_ID });
    const bucket = client.bucket("contracts");
    const content = new Uint8Array(40 * 1024 * 1024);
    for (let i = 0; i < content.length; i += 997) content[i] = (i / 997) % 251;
    const progress: number[] = [];
    const up = await bucket.upload("large/scan.bin", new Blob([content]), { onProgress: (p) => progress.push(p.loaded) });
    expect(up.error).toBeNull();
    expect(up.data?.size).toBe(content.length);
    expect(progress.at(-1)).toBe(content.length);
    const down = await bucket.download("large/scan.bin");
    expect(down.error).toBeNull();
    const bytes = Buffer.from(await down.data!.arrayBuffer());
    expect(Buffer.compare(bytes, Buffer.from(content))).toBe(0);
  });

  it("refuses an upload token twelve hours after its start", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date("2026-12-05T00:00:00Z"));
      const started = await fetch(`/__oaiz/api/storage/buckets/${CONTRACTS_BUCKET_ID}/uploads/start`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-oaiz-request": "1" },
        body: JSON.stringify({ path: "late.bin", size: 5 }),
      });
      expect(started.status).toBe(201);
      const { uploadToken, expiresAt } = (await started.json()) as { uploadToken: string; expiresAt: string };
      expect(expiresAt).toBe("2026-12-05T12:00:00Z");
      const status = () =>
        fetch(`/__oaiz/api/storage/buckets/${CONTRACTS_BUCKET_ID}/uploads/part`, {
          method: "PUT",
          headers: { "content-range": "bytes */5", "oaiz-upload-token": uploadToken, "x-oaiz-request": "1" },
        });
      vi.setSystemTime(new Date("2026-12-05T11:59:59Z"));
      expect((await status()).status).toBe(200);
      vi.setSystemTime(new Date("2026-12-05T12:00:00Z"));
      const expired = await status();
      expect(expired.status).toBe(410);
      expect(((await expired.json()) as { slug: string }).slug).toBe("storage-bucket-upload-expired");
    } finally {
      vi.useRealTimers();
    }
  });

  it("cancels a test upload idempotently and refuses subsequent status and completion", async () => {
    const base = `/__oaiz/api/storage/buckets/${CONTRACTS_BUCKET_ID}/uploads`;
    const post = (route: string, body: unknown) => fetch(`${base}/${route}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-oaiz-request": "1" },
      body: JSON.stringify(body),
    });
    const started = await post("start", { path: "cancel.txt", size: 5 });
    expect(started.status).toBe(201);
    const { uploadToken } = (await started.json()) as { uploadToken: string };
    const bucket = createClient({ app: APP_ID, database: DB_ID }).bucket("contracts");
    expect((await bucket.abortUpload(uploadToken)).status).toBe(204);
    expect((await bucket.abortUpload(uploadToken)).status).toBe(204);
    const status = await fetch(`${base}/part`, {
      method: "PUT",
      headers: { "content-range": "bytes */5", "oaiz-upload-token": uploadToken, "x-oaiz-request": "1" },
    });
    expect(status.status).toBe(410);
    expect((await post("complete", { uploadToken, path: "cancel.txt" })).status).toBe(410);
  });

  it("matches Core for upload, NFC normalization, versioning, UTF-8 listing, get, download, and remove", async () => {
    const client = createClient({ app: APP_ID, database: DB_ID });
    const bucket = client.bucket("contracts");

    // Upload S3 UTF-8 order example + NFD path.
    for (const p of ["ä", "b", "a/c", "a/b", "a", "Z", "A"]) {
      const up = await bucket.upload(p, new Blob([`body-${p}`], { type: "text/plain" }));
      expect(up.error).toBeNull();
      expect(up.status).toBe(201);
      expect(up.data?.contentType).toBe("text/plain");
      expect(up.data?.unitCount).toBeNull();
    }

    // NFD and NFC refer to one path; second upload creates a new version.
    const v1 = await bucket.upload("rooms/cafe\u0301.txt", new Blob(["v1"], { type: "text/plain" }));
    expect(v1.error).toBeNull();
    expect(v1.data?.path).toBe("rooms/caf\u00e9.txt");
    expect(v1.data?.size).toBe(2);
    expect(v1.data?.unitCount).toBeNull();

    const v2 = await bucket.upload("rooms/caf\u00e9.txt", new Blob(["v2-updated"], { type: "text/plain" }));
    expect(v2.error).toBeNull();
    expect(v2.data?.objectId).not.toBe(v1.data?.objectId);
    expect(v2.data?.size).toBe(10);

    // Delete "Z"; missing path delete also succeeds.
    expect((await bucket.remove("Z")).status).toBe(204);
    expect((await bucket.remove("does-not-exist.txt")).status).toBe(204);

    // Flat listing in exact UTF-8 byte order (no superseded or deleted versions).
    const flat = await bucket.list({ limit: 100 });
    expect(flat.error).toBeNull();
    expect(flat.data?.items.map((o) => o.path)).toEqual([
      "A",
      "a",
      "a/b",
      "a/c",
      "b",
      "rooms/caf\u00e9.txt",
      "ä",
    ]);

    // Delimiter "/" folds folders into commonPrefixes.
    const delim = await bucket.list({ delimiter: "/", limit: 100 });
    expect(delim.error).toBeNull();
    expect(delim.data?.items.map((o) => o.path)).toEqual(["A", "a", "b", "ä"]);
    expect(delim.data?.commonPrefixes).toEqual(["a/", "rooms/"]);

    // Prefix + startAfter + continuationToken pagination.
    const p1 = await bucket.list({ startAfter: "A", limit: 2 });
    expect(p1.data?.items.map((o) => o.path)).toEqual(["a", "a/b"]);
    expect(p1.data?.isTruncated).toBe(true);
    expect(p1.data?.nextContinuationToken).toBeTruthy();

    const p2 = await bucket.list({ continuationToken: p1.data!.nextContinuationToken, limit: 2 });
    expect(p2.data?.items.map((o) => o.path)).toEqual(["a/c", "b"]);

    // Get by path returns v2; get by v1 objectId still returns retained v1.
    const current = await bucket.get("rooms/cafe\u0301.txt");
    expect(current.data?.objectId).toBe(v2.data?.objectId);
    const oldVersion = await bucket.get(v1.data!.objectId);
    expect(oldVersion.data?.objectId).toBe(v1.data?.objectId);

    // Download returns identical bytes.
    const blob = await bucket.download("rooms/caf\u00e9.txt");
    expect(blob.error).toBeNull();
    expect(await blob.data?.text()).toBe("v2-updated");

    // Cross-bucket lookup by objectId answers 404.
    const otherBucket = client.bucket("other-bucket");
    const cross = await otherBucket.get(v2.data!.objectId);
    expect(cross.status).toBe(404);

    // Every stored type, served type and disposition Core answers for the shared contract cases.
    const cookie = server.sessionCookie(ALICE_ID, APP_ID);
    const contentOf = (path: string, site = "same-origin") =>
      server.handle(
        new Request(`${ORIGIN}/__oaiz/api/storage/buckets/${CONTRACTS_BUCKET_ID}/objects/content`, {
          method: "POST",
          headers: { "content-type": "application/json", "x-oaiz-request": "1", "sec-fetch-site": site, cookie },
          body: JSON.stringify({ path }),
        }),
      );
    for (const tc of contentCases.uploads) {
      const bytes = Buffer.from(tc.base64, "base64");
      const path = `golden/${tc.name}.png`;
      const declared = tc.stored === "image/png" ? "text/html" : "image/png";
      const up = await bucket.upload(path, new Blob([bytes], { type: declared }));
      expect(up.error, tc.name).toBeNull();
      expect(up.data?.contentType, `${tc.name} stored`).toBe(tc.stored);

      const response = await contentOf(path);
      expect(response.status, tc.name).toBe(200);
      expect(Buffer.from(await response.arrayBuffer()).equals(bytes), `${tc.name} bytes`).toBe(true);
      expect(response.headers.get("content-type"), `${tc.name} served`).toBe(tc.served);
      expect(response.headers.get("content-disposition"), tc.name).toBe(`${tc.disposition}; filename=${tc.name}.png`);
      expect(response.headers.get("x-content-type-options"), tc.name).toBe("nosniff");
      expect(response.headers.get("content-security-policy"), tc.name).toBe("default-src 'none'; sandbox");
      expect(response.headers.get("cache-control"), tc.name).toBe("private, no-store");
      expect(response.headers.get("cross-origin-resource-policy"), tc.name).toBe("same-origin");
    }

    // Cross-site download request is rejected with 403.
    const crossSite = await contentOf("golden/png.png", "cross-site");
    expect(crossSite.status).toBe(403);
  });

  it("refuses unknown buckets, enforces grants, rejects out-of-range limits, and validates paths/markers like Core", async () => {
    const client = createClient({ app: APP_ID, database: DB_ID });

    // Unknown bucket name or UUID answers 404 instead of inventing a bucket.
    const unknownByName = await client.bucket("does-not-exist").list();
    expect(unknownByName.status).toBe(404);
    expect(unknownByName.error?.code).toBe("storage-bucket-access-denied");

    const unknownById = await client.bucket(UNKNOWN_BUCKET_ID).list();
    expect(unknownById.status).toBe(404);
    expect(unknownById.error?.code).toBe("storage-bucket-access-denied");

    // View-only bucket allows list, refuses upload and remove with 403.
    const readonly = client.bucket("readonly-bucket");
    expect((await readonly.list()).status).toBe(200);
    const readonlyUp = await readonly.upload("a.txt", new Blob(["hi"], { type: "text/plain" }));
    expect(readonlyUp.status).toBe(403);
    expect(readonlyUp.error?.code).toBe("storage-bucket-edit-required");
    const readonlyDel = await readonly.remove("a.txt");
    expect(readonlyDel.status).toBe(403);

    // Out-of-range list limits answer 400 (never clamped).
    const bucket = client.bucket("contracts");
    const overLimit = await bucket.list({ limit: 1001 });
    expect(overLimit.status).toBe(400);
    expect(overLimit.error?.code).toBe("invalid-page-size");

    const negativeLimit = await bucket.list({ limit: -1 });
    expect(negativeLimit.status).toBe(400);
    expect(negativeLimit.error?.code).toBe("invalid-page-size");

    // Standalone "_oaiz" is allowed; "_oaiz/" prefix is rejected.
    const standalone = await bucket.upload("_oaiz", new Blob(["ok"], { type: "text/plain" }));
    expect(standalone.status).toBe(201);
    const reserved = await bucket.upload("_oaiz/internal.txt", new Blob(["no"], { type: "text/plain" }));
    expect(reserved.status).toBe(400);
    expect(reserved.error?.code).toBe("storage-bucket-object-path-invalid");

    // NUL byte in startAfter or continuationToken answers 400.
    const nulStartAfter = await bucket.list({ startAfter: "a\x00b" });
    expect(nulStartAfter.status).toBe(400);
    expect(nulStartAfter.error?.code).toBe("storage-bucket-object-path-invalid");

    const nulToken = Buffer.from(JSON.stringify({ v: 1, after: "a\x00b" }), "utf8").toString("base64url");
    const nulTokenRes = await bucket.list({ continuationToken: nulToken });
    expect(nulTokenRes.status).toBe(400);
    expect(nulTokenRes.error?.code).toBe("storage-bucket-list-continuation-token-invalid");
  });
  it("serves every stored type with Core's served type and disposition", () => {
    for (const tc of contentCases.served) {
      const served = servedBucketContentType(tc.stored);
      expect(served, tc.name).toBe(tc.served);
      expect(bucketContentDisposition(`${tc.name}.bin`, served), tc.name).toBe(`${tc.disposition}; filename=${tc.name}.bin`);
    }
    for (const tc of contentCases.uploads) {
      expect(sniffBucketContentType(Buffer.from(tc.base64, "base64")), tc.name).toBe(tc.stored);
    }
  });

  it("holds the served grammar to the contract and every sniffed type to the grammar", () => {
    expect(SERVED_TYPE_PATTERN).toBe(contentCases.passThroughPattern);
    const grammar = new RegExp(contentCases.passThroughPattern);
    for (const tc of contentCases.uploads) {
      expect(grammar.test(tc.stored), `${tc.name}: ${tc.stored}`).toBe(true);
    }
  });

  it("answers Core's statuses and slugs for text, selectors, names, order of checks and cross-site requests", async () => {
    const cookie = server.sessionCookie(ALICE_ID, APP_ID);
    const call = (path: string, body: BodyInit, headers: Record<string, string> = {}) =>
      server.handle(
        new Request(`${ORIGIN}/__oaiz/api/storage/buckets${path}`, {
          method: "POST",
          headers: { "content-type": "application/json", "x-oaiz-request": "1", "sec-fetch-site": "same-origin", cookie, ...headers },
          body,
        }),
      );
    const answer = async (response: Response) => ({ status: response.status, slug: ((await response.json()) as { slug: string }).slug });
    const objects = `/${CONTRACTS_BUCKET_ID}/objects`;
    const textInvalid = { status: 400, slug: "storage-bucket-request-text-invalid" };

    // Text that JSON decoding would replace is refused on every JSON route.
    expect(await answer(await call("/lookup", Buffer.from('{"name":"contracts\xff"}', "latin1")))).toEqual(textInvalid);
    expect(await answer(await call(`${objects}/list`, Buffer.from('{"prefix":"a\xff/"}', "latin1")))).toEqual(textInvalid);
    expect(await answer(await call(`${objects}/get`, '{"path":"a\\ud800.txt"}'))).toEqual(textInvalid);
    expect(await answer(await call(`${objects}/get`, '{"path":"a\\udc00.txt"}'))).toEqual(textInvalid);
    expect(await answer(await call(`${objects}/content`, Buffer.from('{"path":"a\xfe"}', "latin1")))).toEqual(textInvalid);
    expect(await answer(await call(`${objects}/delete`, Buffer.from('{"path":"a\xfe"}', "latin1")))).toEqual(textInvalid);
    expect((await call(`${objects}/get`, '{"path":"a\\ud83d\\ude00.txt"}')).status).toBe(404);
    expect(await answer(await call(`${objects}/get`, '{"path":"a\\\\ud800.txt"}'))).toEqual({ status: 400, slug: "storage-bucket-object-path-invalid" });

    // An invalid UTF-8 multipart path is refused before the path rules run.
    const boundary = "contract-boundary";
    const multipart = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="path"\r\n\r\n`, "latin1"),
      Buffer.from([0x61, 0xff, 0x2e, 0x74]),
      Buffer.from(`\r\n--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="a"\r\nContent-Type: text/plain\r\n\r\nhi\r\n--${boundary}--\r\n`, "latin1"),
    ]);
    expect(await answer(await call(`${objects}/upload`, multipart, { "content-type": `multipart/form-data; boundary=${boundary}` }))).toEqual(textInvalid);

    // A bucket name in UUID form is refused, as Core refuses to create one.
    expect(await answer(await call("/lookup", JSON.stringify({ name: OTHER_BUCKET_ID })))).toEqual({ status: 400, slug: "storage-bucket-name-invalid" });

    // Selectors and list fields that Core's decoder refuses.
    const selector = { status: 400, slug: "storage-bucket-object-selector-invalid" };
    expect(await answer(await call(`${objects}/get`, JSON.stringify({ objectId: "not-a-uuid" })))).toEqual(selector);
    expect(await answer(await call(`${objects}/get`, JSON.stringify({ objectId: [8, 4, 4, 4, 12].map((length) => "0".repeat(length)).join("-") })))).toEqual(selector);
    expect(await answer(await call(`${objects}/get`, JSON.stringify({ path: 7 })))).toEqual(selector);
    const listRefused = { status: 400, slug: "invalid-input" };
    expect(await answer(await call(`${objects}/list`, JSON.stringify({ limit: 1.5 })))).toEqual(listRefused);
    expect(await answer(await call(`${objects}/list`, JSON.stringify({ prefix: 3 })))).toEqual(listRefused);
    expect((await call(`${objects}/list`, "null")).status).toBe(200);
    // Core checks the prefix before the delimiter and the limit.
    expect(await answer(await call(`${objects}/list`, JSON.stringify({ prefix: "/a", delimiter: "|", limit: 5000 })))).toEqual({ status: 400, slug: "storage-bucket-object-path-invalid" });
    expect(await answer(await call(`${objects}/list`, JSON.stringify({ delimiter: "|", limit: 5000 })))).toEqual({ status: 400, slug: "storage-bucket-list-delimiter-invalid" });
    expect(await answer(await call(`${objects}/list`, JSON.stringify({ continuationToken: "a=" })))).toEqual({ status: 400, slug: "storage-bucket-list-continuation-token-invalid" });

    // Core reads the delete body before it checks the grant, and empty uploads have Core's slug.
    const readonly = `/${READONLY_BUCKET_ID}/objects`;
    expect(await answer(await call(`${readonly}/delete`, "{}"))).toEqual({ status: 400, slug: "storage-bucket-object-path-invalid" });
    expect(await answer(await call(`${readonly}/delete`, JSON.stringify({ path: "a.txt" })))).toEqual({ status: 403, slug: "storage-bucket-edit-required" });
    const empty = await createClient({ app: APP_ID }).bucket("contracts").upload("empty.txt", new Blob([]));
    expect(empty.status).toBe(400);
    expect(empty.error?.code).toBe("empty-file-content");

    // Every bucket route refuses a cross-site browser request.
    for (const [path, body] of [["/lookup", JSON.stringify({ name: "contracts" })], [`${objects}/list`, "{}"], [`${objects}/delete`, JSON.stringify({ path: "a" })]]) {
      expect((await call(path, body, { "sec-fetch-site": "cross-site" })).status, path).toBe(403);
    }
  });
});

describe("testmode file buckets answer Core's request contract", () => {
  const VIEW_BUCKET_ID = "7e570000-0000-4000-8000-0000000000c2";
  const servers: Record<"on" | "off", OaizTestServer | null> = { on: null, off: null };
  const dirs: string[] = [];

  async function startServer(fileStore: boolean): Promise<OaizTestServer> {
    const dir = await mkdtemp(join(tmpdir(), "oaiz-testmode-bucket-contract-"));
    dirs.push(dir);
    await writeFile(
      join(dir, "members.json"),
      JSON.stringify({
        teams: [],
        members: [
          { id: ALICE_ID, name: "Alice", email: "alice@example.test" },
          { id: BOB_ID, name: "Bob", email: "bob@example.test" },
        ],
        grants: {},
        buckets: [
          { id: CONTRACTS_BUCKET_ID, name: "contracts", grant: "edit" },
          { id: VIEW_BUCKET_ID, name: "readonly-room", grant: "view" },
        ],
        ...(fileStore ? {} : { fileStore: false }),
      }),
    );
    return createTestServer({ directory: dir });
  }

  afterEach(async () => {
    for (const key of ["on", "off"] as const) {
      await servers[key]?.close();
      servers[key] = null;
    }
    for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
  });

  function uuidForm(id: string, form: string): string {
    switch (form) {
      case "canonical":
        return id;
      case "upper":
        return id.toUpperCase();
      case "braces":
        return `{${id}}`;
      case "urn":
        return `urn:uuid:${id}`;
      case "compact":
        return id.replaceAll("-", "");
    }
    throw new Error(`unknown UUID form ${form}`);
  }

  function bucketSegment(which: RequestCase["bucket"]): string {
    switch (which) {
      case "edit":
        return CONTRACTS_BUCKET_ID;
      case "view":
        return VIEW_BUCKET_ID;
      case "missing":
        return UNKNOWN_BUCKET_ID;
      case "malformed":
        return "not-a-uuid";
      case "compact":
        return CONTRACTS_BUCKET_ID.replaceAll("-", "");
      case "upper":
        return CONTRACTS_BUCKET_ID.toUpperCase();
    }
  }

  function uploadBody(upload: NonNullable<RequestCase["upload"]>): { body: Buffer; contentType: string } {
    const boundary = "contract-boundary-7e57";
    const parts: Buffer[] = [];
    const path = upload.pathBase64 !== undefined ? Buffer.from(upload.pathBase64, "base64") : upload.path !== undefined ? Buffer.from(upload.path, "utf8") : null;
    if (path !== null) {
      parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="path"\r\n\r\n`, "latin1"), path, Buffer.from("\r\n", "latin1"));
    }
    if (upload.noFile !== true) {
      const content = upload.contentRepeat !== undefined ? Buffer.alloc(upload.contentRepeat[1], upload.contentRepeat[0]) : Buffer.from(upload.content ?? "", "utf8");
      parts.push(
        Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="upload.bin"\r\nContent-Type: application/octet-stream\r\n\r\n`, "latin1"),
        content,
        Buffer.from("\r\n", "latin1"),
      );
    }
    parts.push(Buffer.from(`--${boundary}--\r\n`, "latin1"));
    return { body: Buffer.concat(parts), contentType: `multipart/form-data; boundary=${boundary}` };
  }

  it("answers every request case as Core does", async () => {
    servers.on = await startServer(true);
    servers.off = await startServer(false);
    const placeholders: Record<string, string> = { $edit: CONTRACTS_BUCKET_ID, $view: VIEW_BUCKET_ID };
    const captured: Record<string, string> = {};
    const tokens: Record<string, string> = {};
    const tokenFor = (name: string, value: string | undefined): string => {
      if (value === undefined) return "";
      const match = /^(\$token|changed|truncated):([a-z0-9]+)$/.exec(value);
      if (match === null) return value;
      const token = tokens[match[2]];
      if (token === undefined) throw new Error(`${name}: no token captured as ${match[2]}`);
      if (match[1] === "changed") {
        const middle = Math.floor(token.length / 2);
        return token.slice(0, middle) + (token[middle] === "A" ? "B" : "A") + token.slice(middle + 1);
      }
      return match[1] === "truncated" ? token.slice(0, token.length - 8) : token;
    };
    const routes: Record<RequestCase["op"], string> = {
      lookup: "",
      upload: "objects/upload",
      list: "objects/list",
      get: "objects/get",
      content: "objects/content",
      delete: "objects/delete",
      uploadStart: "uploads/start",
      uploadPart: "uploads/part",
      uploadComplete: "uploads/complete",
    };
    for (const tc of contentCases.requests) {
      const server = tc.flagOff === true ? servers.off : servers.on;
      const path = tc.op === "lookup" ? "/storage/buckets/lookup" : `/storage/buckets/${bucketSegment(tc.bucket)}/${routes[tc.op]}`;
      let body: Buffer;
      let contentType = "application/json";
      const headers: Record<string, string> = {};
      if (tc.upload !== undefined) {
        ({ body, contentType } = uploadBody(tc.upload));
      } else if (tc.op === "uploadPart") {
        body = tc.partRepeat === undefined ? Buffer.alloc(0) : Buffer.from(tc.partRepeat[0].repeat(tc.partRepeat[1]), "latin1");
        contentType = "application/octet-stream";
        if (tc.contentRange !== undefined) headers["content-range"] = tc.contentRange;
        const token = tokenFor(tc.name, tc.token);
        if (token !== "") headers["oaiz-upload-token"] = token;
      } else if (tc.bodyBase64 !== undefined) {
        body = Buffer.from(tc.bodyBase64, "base64");
      } else if (tc.op === "uploadComplete" && tc.body === undefined) {
        body = Buffer.from(JSON.stringify({ uploadToken: tokenFor(tc.name, tc.token), path: "large/a.bin" }), "utf8");
      } else {
        const text = (tc.body ?? "").replace(/\$obj:([a-z0-9]+):([a-z]+)/g, (_, name: string, form: string) => {
          const id = captured[name];
          if (id === undefined) throw new Error(`${tc.name}: no object captured as ${name}`);
          return uuidForm(id, form);
        });
        body = Buffer.from(text.replaceAll("$nil", NIL_UUID), "utf8");
      }
      if (tc.padTo !== undefined && tc.padTo > body.length) body = Buffer.concat([body, Buffer.alloc(tc.padTo - body.length, " ")]);
      if (tc.range !== undefined) headers.range = tc.range;

      const response = await server!.handle(
        new Request(`${ORIGIN}/__oaiz/api${path}`, {
          method: tc.op === "uploadPart" ? "PUT" : "POST",
          headers: {
            "content-type": contentType,
            "x-oaiz-request": "1",
            "sec-fetch-site": "same-origin",
            cookie: server!.sessionCookie(tc.as === "other" ? BOB_ID : ALICE_ID, APP_ID),
            ...headers,
          },
          body: new Uint8Array(body),
        }),
      );
      const raw = Buffer.from(await response.arrayBuffer());
      expect(response.status, `${tc.name}: ${raw.toString("utf8").slice(0, 300)}`).toBe(tc.expect.status);
      const answer = tc.expect.slug || tc.expect.object || tc.expect.body || tc.expect.list ? (JSON.parse(raw.toString("utf8")) as Record<string, unknown>) : {};
      if (tc.expect.slug !== undefined) expect(answer.slug, tc.name).toBe(tc.expect.slug);
      for (const want of [tc.expect.object ?? {}, tc.expect.body ?? {}]) {
        for (const [key, value] of Object.entries(want)) {
          const expected = typeof value === "string" && placeholders[value] !== undefined ? placeholders[value] : value;
          expect(answer[key], `${tc.name}: ${key}`).toEqual(expected);
        }
      }
      if (tc.expect.list !== undefined) {
        expect((answer.items as { path: string }[]).map((item) => item.path), tc.name).toEqual(tc.expect.list.items);
        expect(answer.commonPrefixes, tc.name).toEqual(tc.expect.list.commonPrefixes);
        expect(answer.isTruncated, tc.name).toBe(tc.expect.list.isTruncated);
      }
      for (const [name, value] of Object.entries(tc.expect.headers ?? {})) {
        expect(response.headers.get(name) ?? "", `${tc.name}: ${name}`).toBe(value);
      }
      if (tc.expect.contentBase64 !== undefined) {
        expect(raw.equals(Buffer.from(tc.expect.contentBase64, "base64")), `${tc.name}: content`).toBe(true);
      }
      if (tc.capture !== undefined) captured[tc.capture] = answer.objectId as string;
      if (tc.captureToken !== undefined) tokens[tc.captureToken] = answer.uploadToken as string;
    }
    expect(contentCases.requests.length).toBeGreaterThan(100);
  }, 60_000);
});

interface TextRequestCase {
  name: string;
  route: "search" | "text" | "reindex";
  grant: "edit" | "view" | "none";
  flagOff?: boolean;
  bucketId?: string;
  body?: string;
  bodyBase64?: string;
  padTo?: number;
  want: { status: number; slug?: string; body?: Record<string, unknown>; object?: Record<string, unknown>; absent?: string[] };
}

// Core's TestBucketTextRequestContract runs the same cases from the file this one copies.
const textRequests = JSON.parse(
  readFileSync(new URL("../fixtures/buckettextrequests/cases.json", import.meta.url), "utf8"),
) as { object: { path: string; content: string }; cases: TextRequestCase[] };

describe("testmode bucket search, text and reindex", () => {
  const EDIT_BUCKET_ID = "7e570000-0000-4000-8000-0000000000d1";
  const VIEW_BUCKET_ID = "7e570000-0000-4000-8000-0000000000d2";
  const servers: OaizTestServer[] = [];
  const dirs: string[] = [];

  async function startServer(fileStore = true): Promise<OaizTestServer> {
    const dir = await mkdtemp(join(tmpdir(), "oaiz-testmode-bucket-text-"));
    dirs.push(dir);
    await writeFile(
      join(dir, "members.json"),
      JSON.stringify({
        teams: [],
        members: [{ id: ALICE_ID, name: "Alice", email: "alice@example.test" }],
        grants: {},
        buckets: [
          { id: EDIT_BUCKET_ID, name: "text-contract-edit", grant: "edit" },
          { id: VIEW_BUCKET_ID, name: "text-contract-view", grant: "view" },
        ],
        ...(fileStore ? {} : { fileStore: false }),
      }),
    );
    const server = await createTestServer({ directory: dir });
    servers.push(server);
    return server;
  }

  afterEach(async () => {
    vi.unstubAllGlobals();
    for (const server of servers.splice(0)) await server.close();
    for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
  });

  /** Posts body as the app on the test host; a FormData body brings its own content type. */
  function send(server: OaizTestServer, path: string, body: BodyInit): Promise<Response> {
    const headers: Record<string, string> = {
      "x-oaiz-request": "1",
      "sec-fetch-site": "same-origin",
      cookie: server.sessionCookie(ALICE_ID, APP_ID),
    };
    if (!(body instanceof FormData)) headers["content-type"] = "application/json";
    return server.handle(new Request(`${ORIGIN}/__oaiz/api/storage/buckets/${path}`, { method: "POST", headers, body }));
  }

  async function uploadFixtureObject(server: OaizTestServer): Promise<Record<string, unknown>> {
    const form = new FormData();
    form.append("path", textRequests.object.path);
    form.append("file", new Blob([textRequests.object.content], { type: "text/plain" }), "file.txt");
    const response = await send(server, `${EDIT_BUCKET_ID}/objects/upload`, form);
    expect(response.status).toBe(201);
    return (await response.json()) as Record<string, unknown>;
  }

  function uuidForm(id: string, form: string): string {
    switch (form) {
      case "canonical":
        return id;
      case "upper":
        return id.toUpperCase();
      case "braces":
        return `{${id}}`;
      case "urn":
        return `urn:uuid:${id}`;
      case "compact":
        return id.replaceAll("-", "");
    }
    throw new Error(`unknown UUID form ${form}`);
  }

  it("answers every request case as Core does", async () => {
    const on = await startServer();
    const off = await startServer(false);
    const object = await uploadFixtureObject(on);
    const objectId = object.objectId as string;
    const buckets = { edit: EDIT_BUCKET_ID, view: VIEW_BUCKET_ID, none: UNKNOWN_BUCKET_ID };
    const routes = { search: "search", text: "objects/text", reindex: "objects/reindex" };
    for (const tc of textRequests.cases) {
      let body: Buffer;
      if (tc.bodyBase64 !== undefined) {
        body = Buffer.from(tc.bodyBase64, "base64");
      } else {
        const text = (tc.body ?? "").replace(/\$object(?::([a-z]+))?/g, (_, form: string | undefined) => uuidForm(objectId, form ?? "canonical"));
        body = Buffer.from(text.replaceAll("$nil", NIL_UUID), "utf8");
      }
      if (tc.padTo !== undefined && tc.padTo > body.length) body = Buffer.concat([body, Buffer.alloc(tc.padTo - body.length, " ")]);

      const response = await send(tc.flagOff === true ? off : on, `${tc.bucketId ?? buckets[tc.grant]}/${routes[tc.route]}`, new Uint8Array(body));
      const raw = await response.text();
      expect(response.status, `${tc.name}: ${raw.slice(0, 300)}`).toBe(tc.want.status);
      const answer = JSON.parse(raw) as Record<string, unknown>;
      if (tc.want.slug !== undefined) expect(answer.slug, tc.name).toBe(tc.want.slug);
      for (const [key, value] of Object.entries(tc.want.body ?? {})) expect(answer[key], `${tc.name}: ${key}`).toEqual(value);
      if (tc.want.object !== undefined) {
        const answered = answer.object as Record<string, unknown>;
        expect(answered.objectId, tc.name).toBe(objectId);
        expect(answered.sha256, tc.name).toBe(object.sha256);
        for (const [key, value] of Object.entries(tc.want.object)) expect(answered[key], `${tc.name}: object.${key}`).toEqual(value);
      }
      for (const key of tc.want.absent ?? []) expect(answer, `${tc.name}: ${key}`).not.toHaveProperty(key);
    }
    expect(textRequests.cases.length).toBeGreaterThan(100);
  });

  it("searches, reads and reindexes through the SDK with no text extracted", async () => {
    const server = await startServer();
    const cookie = server.sessionCookie(ALICE_ID, APP_ID);
    vi.stubGlobal("window", { location: { origin: ORIGIN, href: ORIGIN + "/" } });
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const rawUrl = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const headers = new Headers(init?.headers);
      headers.set("sec-fetch-site", "same-origin");
      headers.set("cookie", cookie);
      return server.handle(new Request(rawUrl.startsWith("http") ? rawUrl : ORIGIN + rawUrl, { ...init, headers }));
    });
    const bucket = createClient({ app: APP_ID }).bucket("text-contract-edit");
    const uploaded = await bucket.upload("avtal/hyresavtal.txt", new Blob(["Hyresavtalet för lokalen."], { type: "text/plain" }));
    expect(uploaded.error).toBeNull();
    const objectId = uploaded.data!.objectId;

    const found = await bucket.search("hyresavtal", { mode: "substring", prefix: "avtal/", limit: 5 });
    expect(found).toEqual({ data: [], error: null, count: null, status: 200 });

    const read = await bucket.text(objectId, [1, 2]);
    expect(read.error).toBeNull();
    expect(read.data).toEqual({ object: uploaded.data, textReason: "", unitKind: "", units: [] });
    expect(read.data?.object.textStatus).toBe("pending");

    expect((await bucket.reindex({ path: "avtal/hyresavtal.txt" })).data).toEqual({ reindexed: 1, skipped: 0, continuationToken: null });
    expect((await bucket.reindex({ prefix: "" })).data).toEqual({ reindexed: 1, skipped: 0, continuationToken: null });
    expect((await bucket.get(objectId)).data?.textStatus).toBe("pending");

    const tooShort = await bucket.search("ab", { mode: "substring" });
    expect(tooShort.status).toBe(400);
    expect(tooShort.error?.code).toBe("storage-bucket-search-query-invalid");
    const viewOnly = await createClient({ app: APP_ID }).bucket("text-contract-view").reindex({ prefix: "" });
    expect(viewOnly.status).toBe(403);
    expect(viewOnly.error?.code).toBe("storage-bucket-edit-required");
  });

  it("pages a reindex over more than 1000 objects with Core's continuation token", async () => {
    const server = await startServer();
    for (let i = 0; i < 1001; i++) {
      const form = new FormData();
      form.append("path", `many/${String(i).padStart(4, "0")}.txt`);
      form.append("file", new Blob([`file ${i}`], { type: "text/plain" }), "file.txt");
      expect((await send(server, `${EDIT_BUCKET_ID}/objects/upload`, form)).status).toBe(201);
    }
    const first = (await (await send(server, `${EDIT_BUCKET_ID}/objects/reindex`, JSON.stringify({ prefix: "many/" }))).json()) as {
      reindexed: number;
      continuationToken: string | null;
    };
    expect(first.reindexed).toBe(1000);
    expect(Buffer.from(first.continuationToken!, "base64url").toString("utf8")).toBe(JSON.stringify({ after: "many/0999.txt" }));
    const second = await send(server, `${EDIT_BUCKET_ID}/objects/reindex`, JSON.stringify({ prefix: "many/", continuationToken: first.continuationToken }));
    expect(await second.json()).toEqual({ reindexed: 1, skipped: 0, continuationToken: null });
  }, 60_000);
});
