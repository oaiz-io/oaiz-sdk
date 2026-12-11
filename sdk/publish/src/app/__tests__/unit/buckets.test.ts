import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createClient, OaizAppClient, OaizBucket } from "../../index";

const API_URL = "https://api.oaiz.test";
const KEY = "oai_server_key";
const BUCKET_ID = "7e570000-0000-4000-8000-0000000000b1";
const OBJECT_ID = "7e570000-0000-4000-8000-0000000000f1";

const sampleObject = {
  objectId: OBJECT_ID,
  bucketId: BUCKET_ID,
  path: "rooms/lease.pdf",
  size: 12,
  sha256: "a".repeat(64),
  md5: "b".repeat(32),
  crc32c: 123456,
  etag: `"${"b".repeat(32)}"`,
  contentType: "application/pdf",
  textStatus: "pending",
  unitCount: null,
  createdAt: "2026-12-04T12:00:00Z",
  createdBy: "7e570000-0000-4000-8000-0000000000e1",
};

describe("OaizBucket", () => {
  const fetchMock = vi.fn<typeof fetch>();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("exposes bucket() on OaizClient without requiring a database", () => {
    const client = createClient({ url: API_URL, key: KEY });
    expect(client.bucket("contracts")).toBeInstanceOf(OaizBucket);
  });

  it("gives an app client without a database a working bucket and refuses its database methods", async () => {
    vi.stubGlobal("location", { origin: "https://rooms.example.com", href: "https://rooms.example.com/", assign: vi.fn() });
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ items: [sampleObject], commonPrefixes: [], isTruncated: false }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );

    const app = createClient({ app: "app-1" });
    const listed = await app.bucket(BUCKET_ID).list();
    expect(listed.error).toBeNull();
    expect(listed.data?.items).toHaveLength(1);
    expect(String(fetchMock.mock.calls[0][0])).toBe(
      `https://rooms.example.com/__oaiz/api/storage/buckets/${BUCKET_ID}/objects/list`,
    );

    const untyped = app as unknown as { from(table: string): unknown };
    expect(() => untyped.from("people")).toThrow(TypeError);
    expect(app.database("db-1")).toBeInstanceOf(OaizAppClient);
  });

  it("looks up a bucket by name once and caches the resolved bucketId across calls", async () => {
    fetchMock
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ id: BUCKET_ID, name: "contracts", createdAt: "2026-12-04T12:00:00Z", effectiveCapability: "owner" }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ items: [sampleObject], commonPrefixes: ["rooms/"], isTruncated: false }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify(sampleObject), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );

    const client = createClient({ url: API_URL, key: KEY });
    const bucket = client.bucket("contracts");

    const listed = await bucket.list({ prefix: "rooms/", delimiter: "/", limit: 50 });
    expect(listed.error).toBeNull();
    expect(listed.data?.items).toHaveLength(1);
    expect(listed.data?.commonPrefixes).toEqual(["rooms/"]);

    const got = await bucket.get("rooms/lease.pdf");
    expect(got.error).toBeNull();
    expect(got.data?.objectId).toBe(OBJECT_ID);

    // Lookup called exactly once; list + get reused cached bucketId.
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(String(fetchMock.mock.calls[0][0])).toBe(`${API_URL}/storage/buckets/lookup`);
    expect(String(fetchMock.mock.calls[1][0])).toBe(`${API_URL}/storage/buckets/${BUCKET_ID}/objects/list`);
    expect(String(fetchMock.mock.calls[2][0])).toBe(`${API_URL}/storage/buckets/${BUCKET_ID}/objects/get`);
  });

  it("skips lookup when constructed with a bucket UUID", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify(sampleObject), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );

    const client = createClient({ url: API_URL, key: KEY });
    const res = await client.bucket(BUCKET_ID).get(OBJECT_ID);
    expect(res.error).toBeNull();
    expect(res.data?.objectId).toBe(OBJECT_ID);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const body = JSON.parse(String(fetchMock.mock.calls[0][1]?.body));
    expect(body).toEqual({ objectId: OBJECT_ID });
  });

  it("keeps the wire text reason on uploaded, retrieved and listed versions", async () => {
    const pending = { ...sampleObject, textStatus: "indexed", textReason: "ocr_pending" };
    const partial = { ...pending, textReason: "ocr_partial" };
    const malformed = { ...sampleObject, path: "rooms/bad.pdf", textStatus: "failed", textReason: "malformed" };
    const encrypted = { ...sampleObject, path: "rooms/locked.pdf", textStatus: "failed", textReason: "encrypted" };
    const response = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    fetchMock
      .mockResolvedValueOnce(response(pending, 201))
      .mockResolvedValueOnce(response(partial))
      .mockResolvedValueOnce(response(encrypted))
      .mockResolvedValueOnce(response({ items: [pending, malformed, encrypted, sampleObject] }));

    const bucket = createClient({ url: API_URL, key: KEY }).bucket(BUCKET_ID);
    expect((await bucket.upload(sampleObject.path, new Blob(["pdf"]))).data).toEqual(pending);
    expect((await bucket.get(OBJECT_ID)).data).toEqual(partial);
    expect((await bucket.get("rooms/locked.pdf")).data).toEqual(encrypted);
    expect((await bucket.list()).data?.items).toEqual([pending, malformed, encrypted, sampleObject]);
  });

  it("uploads multipart path + file and downloads raw Blob", async () => {
    fetchMock
      .mockResolvedValueOnce(
        new Response(JSON.stringify(sampleObject), {
          status: 201,
          headers: { "content-type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(new Uint8Array([1, 2, 3, 4]), {
          status: 200,
          headers: { "content-type": "application/pdf" },
        }),
      )
      .mockResolvedValueOnce(new Response(null, { status: 204 }));

    const client = createClient({ url: API_URL, key: KEY });
    const bucket = client.bucket(BUCKET_ID);

    const uploaded = await bucket.upload("rooms/lease.pdf", new Blob(["%PDF-1.7 body"], { type: "application/pdf" }));
    expect(uploaded.error).toBeNull();
    expect(uploaded.status).toBe(201);
    expect(uploaded.data?.objectId).toBe(OBJECT_ID);
    const sentForm = fetchMock.mock.calls[0][1]?.body as FormData;
    expect(sentForm.get("path")).toBe("rooms/lease.pdf");
    expect(sentForm.get("file")).toBeInstanceOf(Blob);

    const downloaded = await bucket.download("rooms/lease.pdf");
    expect(downloaded.error).toBeNull();
    expect(downloaded.data).toBeInstanceOf(Blob);
    expect(Array.from(new Uint8Array(await downloaded.data!.arrayBuffer()))).toEqual([1, 2, 3, 4]);

    const removed = await bucket.remove("rooms/lease.pdf");
    expect(removed.error).toBeNull();
    expect(removed.status).toBe(204);
  });

  it("searches, reads text and reindexes with Core's request bodies and typed answers", async () => {
    const hit = {
      bucketId: BUCKET_ID,
      path: "rooms/lease.pdf",
      objectId: OBJECT_ID,
      etag: sampleObject.etag,
      sha256: sampleObject.sha256,
      unit: 2,
      label: "2",
      source: "text_layer",
      snippet: "Hyresavtalet för lokalen",
      highlights: [{ start: 0, length: 12 }],
    };
    const unit = { unit: 2, label: "2", source: "text_layer", sha256: sampleObject.sha256, text: "Hyresavtalet för lokalen gäller." };
    const indexed = { ...sampleObject, textStatus: "indexed", unitCount: 3 };
    const reply = (body: unknown) =>
      new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
    fetchMock
      .mockResolvedValueOnce(reply({ hits: [hit] }))
      .mockResolvedValueOnce(reply({ hits: [] }))
      .mockResolvedValueOnce(reply({ object: indexed, unitKind: "page", units: [unit] }))
      .mockResolvedValueOnce(reply({ object: { ...sampleObject, textStatus: "failed" }, textReason: "encrypted", units: [] }))
      .mockResolvedValueOnce(reply({ reindexed: 1, skipped: 0, continuationToken: null }))
      .mockResolvedValueOnce(reply({ reindexed: 999, skipped: 1, continuationToken: "eyJhZnRlciI6ImEifQ" }));

    const bucket = createClient({ url: API_URL, key: KEY }).bucket(BUCKET_ID);
    const sent = (call: number) => ({
      url: String(fetchMock.mock.calls[call][0]),
      method: fetchMock.mock.calls[call][1]?.method,
      body: JSON.parse(String(fetchMock.mock.calls[call][1]?.body)) as unknown,
    });

    const found = await bucket.search("hyresavtal", { prefix: "rooms/", mode: "substring", limit: 5 });
    expect(found).toEqual({ data: [hit], error: null, count: null, status: 200 });
    expect(sent(0)).toEqual({
      url: `${API_URL}/storage/buckets/${BUCKET_ID}/search`,
      method: "POST",
      body: { query: "hyresavtal", prefix: "rooms/", mode: "substring", limit: 5 },
    });
    expect((await bucket.search("lokal")).data).toEqual([]);
    expect(sent(1).body).toEqual({ query: "lokal" });

    const read = await bucket.text(OBJECT_ID, [2]);
    expect(read).toEqual({
      data: { object: indexed, textReason: "", unitKind: "page", units: [unit] },
      error: null,
      count: null,
      status: 200,
    });
    expect(sent(2)).toEqual({
      url: `${API_URL}/storage/buckets/${BUCKET_ID}/objects/text`,
      method: "POST",
      body: { objectId: OBJECT_ID, units: [2] },
    });
    const failed = await bucket.text(OBJECT_ID, [1]);
    expect(failed.data?.textReason).toBe("encrypted");
    expect(failed.data?.unitKind).toBe("");
    expect(failed.data?.units).toEqual([]);

    expect((await bucket.reindex({ path: "rooms/lease.pdf" })).data).toEqual({ reindexed: 1, skipped: 0, continuationToken: null });
    expect(sent(4)).toEqual({
      url: `${API_URL}/storage/buckets/${BUCKET_ID}/objects/reindex`,
      method: "POST",
      body: { path: "rooms/lease.pdf" },
    });
    const page = await bucket.reindex({ prefix: "", continuationToken: "eyJhZnRlciI6IiJ9" });
    expect(page.data).toEqual({ reindexed: 999, skipped: 1, continuationToken: "eyJhZnRlciI6ImEifQ" });
    expect(sent(5).body).toEqual({ prefix: "", continuationToken: "eyJhZnRlciI6IiJ9" });
  });

  it("sends text()'s objectId to Core as given, whichever form Core reads it in", async () => {
    const reply = () =>
      new Response(JSON.stringify({ object: sampleObject, units: [] }), { status: 200, headers: { "content-type": "application/json" } });
    const bucket = createClient({ url: API_URL, key: KEY }).bucket(BUCKET_ID);
    for (const objectId of [`!${OBJECT_ID}?`, `{${OBJECT_ID}}`, OBJECT_ID.toUpperCase()]) {
      fetchMock.mockResolvedValueOnce(reply());
      expect((await bucket.text(objectId, [1])).status).toBe(200);
      const body = JSON.parse(String(fetchMock.mock.lastCall?.[1]?.body)) as { objectId: string };
      expect(body.objectId).toBe(objectId);
    }
  });

  it("answers search, text and reindex refusals as errors without throwing", async () => {
    const refuse = (status: number, slug: string) =>
      new Response(JSON.stringify({ message: "refused", slug }), { status, headers: { "content-type": "application/json" } });
    fetchMock
      .mockResolvedValueOnce(refuse(400, "storage-bucket-search-query-invalid"))
      .mockResolvedValueOnce(refuse(404, "storage-bucket-object-not-found"))
      .mockResolvedValueOnce(refuse(403, "storage-bucket-edit-required"));

    const bucket = createClient({ url: API_URL, key: KEY }).bucket(BUCKET_ID);
    for (const [result, status, slug] of [
      [await bucket.search("ab", { mode: "substring" }), 400, "storage-bucket-search-query-invalid"],
      [await bucket.text(OBJECT_ID, [1]), 404, "storage-bucket-object-not-found"],
      [await bucket.reindex({ prefix: "" }), 403, "storage-bucket-edit-required"],
    ] as const) {
      expect(result.data).toBeNull();
      expect(result.status).toBe(status);
      expect(result.error?.code).toBe(slug);
    }
  });

  it("maps error responses cleanly without throwing", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ message: "the bucket object was not found", slug: "storage-bucket-object-not-found" }), {
        status: 404,
        headers: { "content-type": "application/json" },
      }),
    );
    const client = createClient({ url: API_URL, key: KEY });
    const res = await client.bucket(BUCKET_ID).download("missing.txt");
    expect(res.data).toBeNull();
    expect(res.status).toBe(404);
    expect(res.error?.code).toBe("storage-bucket-object-not-found");
  });
});
