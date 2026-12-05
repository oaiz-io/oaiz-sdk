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
