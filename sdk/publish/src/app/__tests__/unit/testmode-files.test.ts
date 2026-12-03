import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import {
  createClient,
  FileNotAttachableError,
  FileNotAvailableError,
  FileTooLargeError,
  TooManyFilesError,
} from "../../index";
import { createTestServer, type OaizTestServer } from "../../testmode/server";
import { testFolder, type TestFolder } from "../fixtures/testmode-folder";

const ORIGIN = "http://app.example.test:4381";
const ADA = "7e570000-0000-4000-8000-0000000000b1";
const GRACE = "7e570000-0000-4000-8000-0000000000b2";
const APP = "7e570000-0000-4000-8000-0000000000a1";
const OTHER_APP = "7e570000-0000-4000-8000-0000000000a2";
const DB = "7e570000-0000-4000-8000-0000000000d1";
const SAME_ORIGIN = { "sec-fetch-site": "same-origin", "x-oaiz-request": "1" };

let folder: TestFolder;
let server: OaizTestServer;

beforeAll(async () => {
  folder = await testFolder({
    "members.json": JSON.stringify({
      members: [
        { id: ADA, name: "Ada Lovelace", email: "ada@example.test" },
        { id: GRACE, name: "Grace Hopper", email: "grace@example.test" },
      ],
    }),
  });
  server = await createTestServer({ directory: folder.directory });
});

afterAll(async () => {
  await server.close();
  await folder.dispose();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function appClientFor(memberId: string, appId = APP) {
  const cookie = server.sessionCookie(memberId, appId);
  vi.stubGlobal("location", { origin: ORIGIN, pathname: "/", search: "", hash: "", assign: vi.fn() });
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    headers.set("sec-fetch-site", "same-origin");
    headers.set("cookie", cookie);
    return server.handle(new Request(new URL(String(input), ORIGIN), { ...init, headers }));
  });
  return createClient({ app: appId, database: DB });
}

describe("test mode files and event publish", () => {
  it("creates distinct file rows on repeat uploads and serves same-app own metadata and content", async () => {
    await server.reset();
    const adaCookie = server.sessionCookie(ADA, APP);
    const graceCookie = server.sessionCookie(GRACE, APP);
    const adaOtherAppCookie = server.sessionCookie(ADA, OTHER_APP);

    const ada = appClientFor(ADA);
    const first = await ada.eventFiles.upload(new File(["hello world"], "hello.txt", { type: "text/plain" }));
    expect(first.status).toBe(200);
    expect(first.error).toBeNull();
    expect(first.data).toMatchObject({
      name: "hello.txt",
      contentType: "text/plain",
      size: 11,
    });

    // Repeat upload by the same member creates its own fileId and filename (per-reference row model).
    const repeat = await ada.eventFiles.upload(new File(["hello world"], "copy.txt", { type: "text/plain" }));
    expect(repeat.status).toBe(200);
    expect(repeat.data?.fileId).not.toBe(first.data?.fileId);
    expect(repeat.data?.name).toBe("copy.txt");

    // Own metadata and content reads succeed in the same app.
    const meta = await server.handle(
      new Request(`${ORIGIN}/__oaiz/api/query/files/${first.data!.fileId}`, {
        headers: { ...SAME_ORIGIN, cookie: adaCookie },
      }),
    );
    expect(meta.status).toBe(200);
    expect(await meta.json()).toMatchObject({
      id: first.data!.fileId,
      filename: "hello.txt",
      contentType: "text/plain",
      size: 11,
      uploadedBy: ADA,
      uploadedByAppUuid: APP,
    });

    const blob = await ada.eventFiles.blob({ fileId: first.data!.fileId });
    expect(blob.status).toBe(200);
    expect(blob.error).toBeNull();
    expect(await blob.data?.text()).toBe("hello world");
    expect(blob.data?.type).toBe("text/plain;charset=utf-8");

    // Same member in another app cannot read or attach Ada's upload from APP.
    const adaOtherApp = appClientFor(ADA, OTHER_APP);
    const otherAppBlob = await adaOtherApp.eventFiles.blob({ fileId: first.data!.fileId });
    expect(otherAppBlob.status).toBe(404);
    expect(otherAppBlob.error).toBeInstanceOf(FileNotAvailableError);

    const otherAppMeta = await server.handle(
      new Request(`${ORIGIN}/__oaiz/api/query/files/${first.data!.fileId}`, {
        headers: { ...SAME_ORIGIN, cookie: adaOtherAppCookie },
      }),
    );
    expect(otherAppMeta.status).toBe(404);
    expect(((await otherAppMeta.json()) as { slug: string }).slug).toBe("file-not-found");

    const otherAppPublish = await adaOtherApp.events.publish({
      eventType: { provider: "custom", name: "files-attached" },
      files: [{ fileId: first.data!.fileId }],
    });
    expect(otherAppPublish.status).toBe(422);
    expect(otherAppPublish.error).toBeInstanceOf(FileNotAttachableError);
    expect((otherAppPublish.error as FileNotAttachableError).fileIds).toEqual([first.data!.fileId]);

    // Different member uploading the same bytes gets a distinct fileId and cannot read Ada's upload.
    const grace = appClientFor(GRACE);
    const graceUpload = await grace.eventFiles.upload(new File(["hello world"], "grace.txt", { type: "text/plain" }));
    expect(graceUpload.status).toBe(200);
    expect(graceUpload.data?.fileId).not.toBe(first.data?.fileId);
    expect(graceUpload.data?.name).toBe("grace.txt");

    const foreignBlob = await grace.eventFiles.blob({ fileId: first.data!.fileId });
    expect(foreignBlob.status).toBe(404);
    expect(foreignBlob.error).toBeInstanceOf(FileNotAvailableError);

    const foreignMeta = await server.handle(
      new Request(`${ORIGIN}/__oaiz/api/query/files/${first.data!.fileId}?executionUuid=exec-1`, {
        headers: { ...SAME_ORIGIN, cookie: graceCookie },
      }),
    );
    expect(foreignMeta.status).toBe(404);
    expect(((await foreignMeta.json()) as { slug: string }).slug).toBe("file-not-found");
  });

  it("refuses uploads over 30 MiB with 413 file-too-large and accepts any declared MIME type", async () => {
    await server.reset();
    const ada = appClientFor(ADA);

    // Arbitrary declared type is accepted and stored as declared.
    const exe = await ada.eventFiles.upload(new File(["MZ"], "tool.exe", { type: "application/x-msdownload" }));
    expect(exe.status).toBe(200);
    expect(exe.data?.contentType).toBe("application/x-msdownload");

    const oversized = new Uint8Array(30 * 1024 * 1024 + 1);
    const refused = await ada.eventFiles.upload(
      new File([oversized], "huge.bin", { type: "application/octet-stream" }),
    );
    expect(refused.status).toBe(413);
    expect(refused.error).toBeInstanceOf(FileTooLargeError);
    expect(refused.error?.code).toBe("file-too-large");
  });

  it("publishes with own files, refuses foreign or unknown IDs with 422, and refuses 51 files with 400", async () => {
    await server.reset();
    const ada = appClientFor(ADA);
    const adaFile = await ada.eventFiles.upload(new File(["ada"], "ada.txt", { type: "text/plain" }));
    const grace = appClientFor(GRACE);
    const graceFile = await grace.eventFiles.upload(new File(["grace"], "grace.txt", { type: "text/plain" }));

    const adaAgain = appClientFor(ADA);
    const ok = await adaAgain.events.publish({
      eventType: { provider: "custom", name: "files-attached" },
      files: [{ fileId: adaFile.data!.fileId }],
    });
    expect(ok.status).toBe(201);
    expect(ok.error).toBeNull();
    expect(ok.data?.uuid).toMatch(/^[0-9a-f-]{36}$/);

    const unknownId = "7e570000-0000-4000-8000-000000000999";
    const foreign = await adaAgain.events.publish({
      eventType: { provider: "custom", name: "files-attached" },
      files: [{ fileId: adaFile.data!.fileId }, { fileId: graceFile.data!.fileId }, { fileId: unknownId }],
    });
    expect(foreign.status).toBe(422);
    expect(foreign.error).toBeInstanceOf(FileNotAttachableError);
    expect((foreign.error as FileNotAttachableError).fileIds).toEqual([graceFile.data!.fileId, unknownId]);

    const fiftyOne = await adaAgain.events.publish({
      eventType: { provider: "custom", name: "files-attached" },
      files: Array.from({ length: 51 }, () => ({ fileId: adaFile.data!.fileId })),
    });
    expect(fiftyOne.status).toBe(400);
    expect(fiftyOne.error).toBeInstanceOf(TooManyFilesError);
  });

  it("requires an authenticated app session on all four routes, keeps runs 501, and clears uploads on reset()", async () => {
    await server.reset();
    const unauthUpload = await server.handle(
      new Request(`${ORIGIN}/__oaiz/api/query/files`, { method: "POST", headers: SAME_ORIGIN }),
    );
    expect(unauthUpload.status).toBe(401);

    const unauthMeta = await server.handle(
      new Request(`${ORIGIN}/__oaiz/api/query/files/7e570000-0000-4000-8000-000000000001`, {
        method: "GET",
        headers: SAME_ORIGIN,
      }),
    );
    expect(unauthMeta.status).toBe(401);

    const unauthContent = await server.handle(
      new Request(`${ORIGIN}/__oaiz/api/query/files/7e570000-0000-4000-8000-000000000001/content`, {
        method: "GET",
        headers: SAME_ORIGIN,
      }),
    );
    expect(unauthContent.status).toBe(401);

    const noHeader = await server.handle(
      new Request(`${ORIGIN}/__oaiz/api/ingest/event/publish`, {
        method: "POST",
        headers: { cookie: server.sessionCookie(ADA, APP), "sec-fetch-site": "same-origin" },
        body: JSON.stringify({ eventType: { provider: "custom", name: "x" } }),
      }),
    );
    expect(noHeader.status).toBe(403);

    const ada = appClientFor(ADA);
    const runResult = await ada.runs
      .start({
        workflow: "7e570000-0000-4000-8000-0000000000f1",
        event: { eventType: { provider: "custom", name: "x" } },
      })
      .result();
    expect(runResult.status).toBe(501);
    expect(runResult.error?.code).toBe("test-mode-unsupported");

    const uploaded = await ada.eventFiles.upload(new File(["ephemeral"], "ephemeral.txt", { type: "text/plain" }));
    expect(uploaded.status).toBe(200);

    await server.reset();

    const afterResetRead = await ada.eventFiles.blob({ fileId: uploaded.data!.fileId });
    expect(afterResetRead.status).toBe(404);
    expect(afterResetRead.error).toBeInstanceOf(FileNotAvailableError);

    const afterResetPublish = await ada.events.publish({
      eventType: { provider: "custom", name: "x" },
      files: [{ fileId: uploaded.data!.fileId }],
    });
    expect(afterResetPublish.status).toBe(422);
    expect((afterResetPublish.error as FileNotAttachableError).fileIds).toEqual([uploaded.data!.fileId]);
  });

  it("round-trips binary bytes with CRLF and NUL, handles empty files, deduplicates mixed-case uuids, and rejects malformed inputs", async () => {
    await server.reset();
    const ada = appClientFor(ADA);
    const adaCookie = server.sessionCookie(ADA, APP);

    const binary = new Uint8Array([0x00, 0x0d, 0x0a, 0x2d, 0x2d, 0xff, 0xfe, 0x0d, 0x0a, 0x00]);
    const uploadedBin = await ada.eventFiles.upload(
      new File([binary], "raw.bin", { type: "application/octet-stream" }),
    );
    expect(uploadedBin.status).toBe(200);
    expect(uploadedBin.data?.size).toBe(binary.byteLength);
    const downloadedBin = await ada.eventFiles.blob({ fileId: uploadedBin.data!.fileId });
    expect(downloadedBin.status).toBe(200);
    expect(new Uint8Array(await downloadedBin.data!.arrayBuffer())).toEqual(binary);

    const empty = await ada.eventFiles.upload(new File([], "empty.txt", { type: "text/plain" }));
    expect(empty.status).toBe(200);
    expect(empty.data?.size).toBe(0);

    const missingPartForm = new FormData();
    missingPartForm.append("other", "value");
    const missingPart = await server.handle(
      new Request(`${ORIGIN}/__oaiz/api/query/files`, {
        method: "POST",
        headers: { ...SAME_ORIGIN, cookie: adaCookie },
        body: missingPartForm,
      }),
    );
    expect(missingPart.status).toBe(400);
    expect(((await missingPart.json()) as { slug: string }).slug).toBe("invalid-input");

    const dupForeign = await ada.events.publish({
      eventType: { provider: "custom", name: "x" },
      files: [
        { fileId: "7E570000-0000-4000-8000-000000000777" },
        { fileId: "7e570000-0000-4000-8000-000000000777" },
        { fileId: "7e570000-0000-4000-8000-000000000888" },
      ],
    });
    expect(dupForeign.status).toBe(422);
    expect(dupForeign.error).toBeInstanceOf(FileNotAttachableError);
    expect((dupForeign.error as FileNotAttachableError).fileIds).toEqual([
      "7E570000-0000-4000-8000-000000000777",
      "7e570000-0000-4000-8000-000000000888",
    ]);

    const emptyFileId = await ada.events.publish({
      eventType: { provider: "custom", name: "x" },
      files: [{ fileId: "" }],
    });
    expect(emptyFileId.status).toBe(400);
    expect(emptyFileId.error?.code).toBe("invalid-input");
  });
});
