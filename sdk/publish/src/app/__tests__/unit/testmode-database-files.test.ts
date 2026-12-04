import { readFileSync } from "node:fs";

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import {
  createClient,
  FileNotAttachableError,
  FileNotAvailableError,
  FileTooLargeError,
  type OaizFile,
} from "../../index";
import { createTestServer, type OaizTestServer } from "../../testmode/server";
import { testFolder, type TestFolder } from "../fixtures/testmode-folder";

const ORIGIN = "http://app.example.test:4381";
const ADA = "7e570000-0000-4000-8000-0000000000b1";
const GRACE = "7e570000-0000-4000-8000-0000000000b2";
const APP = "7e570000-0000-4000-8000-0000000000a1";
const DB = "7e570000-0000-4000-8000-0000000000d1";
const VIEW_DB = "7e570000-0000-4000-8000-0000000000d2";

// Reuse Core's rendered platform SQL (roles, identity accessors, extensions.oaiz_file,
// oaiz_private.oaiz_files, oaiz_private.oaiz_file_refs, and the platform file functions) from the
// synced test-schema fixture, then define tables with oaiz_file columns, triggers, view, and RLS.
const rowContractSchema = readFileSync(
  new URL("../fixtures/rowcontract/test_schema.sql", import.meta.url),
  "utf8",
);
const ownerRoleMarker = '\nSET ROLE "oaiz_test_owner";\n';
const platformSQL = rowContractSchema.slice(0, rowContractSchema.indexOf(ownerRoleMarker));

const filesSchemaSQL = `${platformSQL}
CREATE OR REPLACE FUNCTION oaiz_private.test_file_released(target uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = oaiz_private, pg_temp
  AS $$ SELECT released_at IS NOT NULL FROM oaiz_private.oaiz_files WHERE id = target $$;
REVOKE ALL ON FUNCTION oaiz_private.test_file_released(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION oaiz_private.test_file_released(uuid) TO "oaiz_test_read", "oaiz_test_write", "oaiz_test_owner";

SET ROLE "oaiz_test_owner";
SET search_path TO data, extensions, pg_temp;

CREATE TABLE data.notes (
    id bigint PRIMARY KEY,
    owner uuid NOT NULL,
    body text NOT NULL,
    photo oaiz_file,
    meta jsonb
);

CREATE TABLE data.note_attachments (
    id bigint PRIMARY KEY,
    note_id bigint NOT NULL REFERENCES data.notes(id) ON DELETE CASCADE,
    attachment oaiz_file
);

CREATE TABLE data.note_copies (
    id bigint PRIMARY KEY,
    source_note_id bigint NOT NULL REFERENCES data.notes(id) ON DELETE CASCADE,
    photo oaiz_file
);

CREATE VIEW data.notes_view WITH (security_invoker = true) AS
SELECT id, owner, body, photo FROM data.notes;

CREATE FUNCTION data.copy_photo(p_file oaiz_file) RETURNS oaiz_file
  LANGUAGE sql VOLATILE
  SET search_path = data, extensions, pg_temp
  AS $$ SELECT oaiz_private.oaiz_file_copy(p_file) $$;

CREATE FUNCTION data.copy_note_photo() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = data, extensions, pg_temp
  AS $$
DECLARE
  src uuid;
BEGIN
  SELECT n.photo INTO src FROM data.notes n WHERE n.id = NEW.source_note_id;
  IF src IS NOT NULL THEN
    NEW.photo := oaiz_private.oaiz_file_copy(src);
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER note_copies_before_write
  BEFORE INSERT OR UPDATE OF source_note_id ON data.note_copies
  FOR EACH ROW EXECUTE FUNCTION data.copy_note_photo();

CREATE FUNCTION data.is_file_released(p_file uuid) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = data, extensions, pg_temp
  AS $$ SELECT oaiz_private.test_file_released(p_file) $$;

CREATE TRIGGER oaiz_file_refs_insert AFTER INSERT ON data.notes REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION oaiz_private.oaiz_track_file_refs();
CREATE TRIGGER oaiz_file_refs_update AFTER UPDATE ON data.notes REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION oaiz_private.oaiz_track_file_refs();
CREATE TRIGGER oaiz_file_refs_delete AFTER DELETE ON data.notes REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION oaiz_private.oaiz_track_file_refs();
CREATE TRIGGER oaiz_file_truncate_guard BEFORE TRUNCATE ON data.notes FOR EACH STATEMENT EXECUTE FUNCTION oaiz_private.oaiz_file_truncate_guard();
CREATE INDEX oaiz_file_idx_notes_photo ON data.notes USING btree (photo);

CREATE TRIGGER oaiz_file_refs_insert AFTER INSERT ON data.note_attachments REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION oaiz_private.oaiz_track_file_refs();
CREATE TRIGGER oaiz_file_refs_update AFTER UPDATE ON data.note_attachments REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION oaiz_private.oaiz_track_file_refs();
CREATE TRIGGER oaiz_file_refs_delete AFTER DELETE ON data.note_attachments REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION oaiz_private.oaiz_track_file_refs();
CREATE TRIGGER oaiz_file_truncate_guard BEFORE TRUNCATE ON data.note_attachments FOR EACH STATEMENT EXECUTE FUNCTION oaiz_private.oaiz_file_truncate_guard();
CREATE INDEX oaiz_file_idx_note_attachments_attachment ON data.note_attachments USING btree (attachment);

CREATE TRIGGER oaiz_file_refs_insert AFTER INSERT ON data.note_copies REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION oaiz_private.oaiz_track_file_refs();
CREATE TRIGGER oaiz_file_refs_update AFTER UPDATE ON data.note_copies REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION oaiz_private.oaiz_track_file_refs();
CREATE TRIGGER oaiz_file_refs_delete AFTER DELETE ON data.note_copies REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION oaiz_private.oaiz_track_file_refs();
CREATE TRIGGER oaiz_file_truncate_guard BEFORE TRUNCATE ON data.note_copies FOR EACH STATEMENT EXECUTE FUNCTION oaiz_private.oaiz_file_truncate_guard();
CREATE INDEX oaiz_file_idx_note_copies_photo ON data.note_copies USING btree (photo);

ALTER TABLE data.notes ENABLE ROW LEVEL SECURITY;
ALTER TABLE data.notes NO FORCE ROW LEVEL SECURITY;
ALTER TABLE data.note_attachments ENABLE ROW LEVEL SECURITY;
ALTER TABLE data.note_attachments NO FORCE ROW LEVEL SECURITY;
ALTER TABLE data.note_copies ENABLE ROW LEVEL SECURITY;
ALTER TABLE data.note_copies NO FORCE ROW LEVEL SECURITY;

RESET ROLE;

CREATE POLICY "oaiz_tenant_isolation" ON data.notes AS RESTRICTIVE FOR ALL TO "oaiz_test_read", "oaiz_test_write"
  USING (oaiz_private.oaiz_organisation() = '7e570000-0000-4000-8000-00000000000a'::uuid AND oaiz_private.oaiz_database() = 'oaiz_test')
  WITH CHECK (oaiz_private.oaiz_organisation() = '7e570000-0000-4000-8000-00000000000a'::uuid AND oaiz_private.oaiz_database() = 'oaiz_test');
CREATE POLICY "notes_owner" ON data.notes FOR ALL TO "oaiz_test_read", "oaiz_test_write"
  USING (owner = oaiz_private.oaiz_subject())
  WITH CHECK (owner = oaiz_private.oaiz_subject());

CREATE POLICY "oaiz_tenant_isolation" ON data.note_attachments AS RESTRICTIVE FOR ALL TO "oaiz_test_read", "oaiz_test_write"
  USING (oaiz_private.oaiz_organisation() = '7e570000-0000-4000-8000-00000000000a'::uuid AND oaiz_private.oaiz_database() = 'oaiz_test')
  WITH CHECK (oaiz_private.oaiz_organisation() = '7e570000-0000-4000-8000-00000000000a'::uuid AND oaiz_private.oaiz_database() = 'oaiz_test');
CREATE POLICY "attachments_owner" ON data.note_attachments FOR ALL TO "oaiz_test_read", "oaiz_test_write"
  USING (EXISTS (SELECT 1 FROM data.notes n WHERE n.id = note_id AND n.owner = oaiz_private.oaiz_subject()))
  WITH CHECK (EXISTS (SELECT 1 FROM data.notes n WHERE n.id = note_id AND n.owner = oaiz_private.oaiz_subject()));

CREATE POLICY "oaiz_tenant_isolation" ON data.note_copies AS RESTRICTIVE FOR ALL TO "oaiz_test_read", "oaiz_test_write"
  USING (oaiz_private.oaiz_organisation() = '7e570000-0000-4000-8000-00000000000a'::uuid AND oaiz_private.oaiz_database() = 'oaiz_test')
  WITH CHECK (oaiz_private.oaiz_organisation() = '7e570000-0000-4000-8000-00000000000a'::uuid AND oaiz_private.oaiz_database() = 'oaiz_test');
CREATE POLICY "note_copies_owner" ON data.note_copies FOR ALL TO "oaiz_test_read", "oaiz_test_write"
  USING (EXISTS (SELECT 1 FROM data.notes n WHERE n.id = source_note_id AND n.owner = oaiz_private.oaiz_subject()))
  WITH CHECK (EXISTS (SELECT 1 FROM data.notes n WHERE n.id = source_note_id AND n.owner = oaiz_private.oaiz_subject()));

RESET search_path;
`;

let folder: TestFolder;
let server: OaizTestServer;

beforeAll(async () => {
  folder = await testFolder({
    "members.json": JSON.stringify({
      members: [
        { id: ADA, name: "Ada Lovelace", email: "ada@example.test" },
        { id: GRACE, name: "Grace Hopper", email: "grace@example.test" },
      ],
      grants: {
        [DB]: "edit",
        [VIEW_DB]: "view",
      },
    }),
    [`databases/${DB}.sql`]: filesSchemaSQL,
    [`databases/${VIEW_DB}.sql`]: filesSchemaSQL,
  });
  server = await createTestServer({ directory: folder.directory });
  // Open both PGlite databases once up front so individual tests do not pay cold WASM startup.
  const cookie = server.sessionCookie(ADA, APP);
  for (const id of [DB, VIEW_DB]) {
    await server.handle(
      new Request(`${ORIGIN}/__oaiz/api/storage/databases/${id}/rows/select`, {
        method: "POST",
        headers: {
          cookie,
          "sec-fetch-site": "same-origin",
          "x-oaiz-request": "1",
          "content-type": "application/json",
        },
        body: JSON.stringify({ table: "notes", select: "id", limit: 1 }),
      }),
    );
  }
}, 30_000);

afterAll(async () => {
  await server.close();
  await folder.dispose();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function appHandlesFor(memberId: string, databaseId = DB) {
  const cookie = server.sessionCookie(memberId, APP);
  vi.stubGlobal("location", { origin: ORIGIN, pathname: "/", search: "", hash: "", assign: vi.fn() });
  const testFetch: typeof fetch = async (input, init) => {
    const headers = new Headers(init?.headers);
    headers.set("sec-fetch-site", "same-origin");
    headers.set("cookie", cookie);
    return server.handle(new Request(new URL(String(input), ORIGIN), { ...init, headers }));
  };
  vi.stubGlobal("fetch", testFetch);

  const appClient = createClient({ app: APP, database: databaseId });
  return { appClient, cookie };
}

describe("test mode database files", () => {
  it("uploads, attaches by ID and { id }, expands cells with working readUrl and no objectKey, and supports embeds and jsonb", async () => {
    await server.reset();
    const { appClient, cookie } = appHandlesFor(ADA);

    const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
    const first = await appClient.files.upload(new File([pngBytes], "front.png", { type: "image/png" }));
    expect(first.status).toBe(201);
    expect(first.error).toBeNull();
    expect(first.data).toMatchObject({
      name: "front.png",
      contentType: "image/png",
      size: pngBytes.byteLength,
    });
    expect(first.data?.readUrl).toContain(`/__oaiz/api/storage/databases/${DB}/files/${first.data!.id}/content?token=`);

    const second = await appClient.files.upload(new File(["pdf-bytes"], "lease.pdf", { type: "application/pdf" }));
    expect(second.status).toBe(201);

    const third = await appClient.files.upload(new File(["child-bytes"], "receipt.txt", { type: "text/plain" }));
    expect(third.status).toBe(201);

    // Insert by file ID string, by { id } object (full OaizFile round-trip), and with null photo.
    const inserted = await appClient
      .from("notes")
      .insert([
        { id: 1, owner: ADA, body: "by id", photo: first.data!.id, meta: { id: "not-a-file", name: "jsonb" } },
        { id: 2, owner: ADA, body: "by object", photo: second.data!, meta: null },
        { id: 3, owner: ADA, body: "empty", photo: null, meta: null },
      ])
      .select("id, body, photo, meta");
    expect(inserted.status).toBe(200);
    expect(inserted.error).toBeNull();
    const rows = inserted.data as Array<{ id: number; body: string; photo: (OaizFile & { objectKey?: unknown }) | null; meta: Record<string, unknown> | null }>;
    expect(rows).toHaveLength(3);
    expect(rows[0].photo).toMatchObject({
      id: first.data!.id,
      name: "front.png",
      contentType: "image/png",
      size: pngBytes.byteLength,
    });
    expect(rows[0].photo?.readUrl).toContain(`/files/${first.data!.id}/content?token=`);
    expect("objectKey" in (rows[0].photo as object)).toBe(false);
    // jsonb column holding { id, name } is untouched and never gets readUrl.
    expect(rows[0].meta).toEqual({ id: "not-a-file", name: "jsonb" });
    expect(rows[1].photo?.id).toBe(second.data!.id);
    expect(rows[2].photo).toBeNull();

    // Attach on child table and verify embedded select expands child file cells without leaking objectKey.
    const childInsert = await appClient
      .from("note_attachments")
      .insert({ id: 10, note_id: 1, attachment: { id: third.data!.id } });
    expect(childInsert.status).toBe(200);

    const selected = await appClient
      .from("notes")
      .select("id, photo, note_attachments(id, attachment)")
      .eq("id", 1)
      .single();
    expect(selected.status).toBe(200);
    const note = selected.data as {
      id: number;
      photo: OaizFile & { objectKey?: unknown };
      note_attachments: Array<{ id: number; attachment: OaizFile & { objectKey?: unknown } }>;
    };
    expect("objectKey" in note.photo).toBe(false);
    expect("objectKey" in note.note_attachments[0].attachment).toBe(false);

    // Plain browser GET on readUrl without X-OAIZ-Request succeeds when Sec-Fetch-Site: same-origin.
    const plainImg = await server.handle(
      new Request(new URL(note.photo.readUrl, ORIGIN), {
        method: "GET",
        headers: { "sec-fetch-site": "same-origin", cookie },
      }),
    );
    expect(plainImg.status).toBe(200);
    expect(new Uint8Array(await plainImg.arrayBuffer())).toEqual(pngBytes);
    expect(plainImg.headers.get("content-type")).toBe("image/png");
    expect(plainImg.headers.get("cross-origin-resource-policy")).toBe("same-origin");
    expect(plainImg.headers.get("x-content-type-options")).toBe("nosniff");
    expect(plainImg.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
    expect(plainImg.headers.get("cache-control")).toBe("private, no-cache");
    const etag = plainImg.headers.get("etag");
    expect(etag).toMatch(/^"[0-9a-f]{64}"$/);
    expect(plainImg.headers.get("content-disposition")).toContain("inline");

    const revalidated = await server.handle(
      new Request(new URL(note.photo.readUrl, ORIGIN), {
        method: "GET",
        headers: { "sec-fetch-site": "same-origin", cookie, "if-none-match": etag! },
      }),
    );
    expect(revalidated.status).toBe(304);
    expect(revalidated.headers.get("cache-control")).toBe("private, no-cache");
    expect(revalidated.headers.get("etag")).toBe(etag);

    // Non-image (PDF) answers attachment disposition.
    const pdfRes = await server.handle(
      new Request(new URL(rows[1].photo!.readUrl, ORIGIN), {
        method: "GET",
        headers: { "sec-fetch-site": "same-origin", cookie },
      }),
    );
    expect(pdfRes.status).toBe(200);
    expect(pdfRes.headers.get("content-disposition")).toContain("attachment");

    // ?size=256 and ?size=1024 serve the original bytes with private, no-store; invalid ?size= returns 400.
    for (const size of ["256", "1024"]) {
      const sized = await server.handle(
        new Request(new URL(`${note.photo.readUrl}&size=${size}`, ORIGIN), {
          method: "GET",
          headers: { "sec-fetch-site": "same-origin", cookie },
        }),
      );
      expect(sized.status).toBe(200);
      expect(sized.headers.get("cache-control")).toBe("private, no-store");
      expect(new Uint8Array(await sized.arrayBuffer())).toEqual(pngBytes);
    }

    const badSize = await server.handle(
      new Request(new URL(`${note.photo.readUrl}&size=999`, ORIGIN), {
        method: "GET",
        headers: { "sec-fetch-site": "same-origin", cookie },
      }),
    );
    expect(badSize.status).toBe(400);

    // Cross-origin plain GET is refused with 403; Authorization header on app host is refused with 401.
    const crossOrigin = await server.handle(
      new Request(new URL(note.photo.readUrl, ORIGIN), {
        method: "GET",
        headers: { "sec-fetch-site": "cross-site", cookie },
      }),
    );
    expect(crossOrigin.status).toBe(403);

    const withAuthHeader = await server.handle(
      new Request(new URL(note.photo.readUrl, ORIGIN), {
        method: "GET",
        headers: { "sec-fetch-site": "same-origin", cookie, authorization: "Bearer nope" },
      }),
    );
    expect(withAuthHeader.status).toBe(401);

    // Non-ASCII filenames upload and stream cleanly with RFC 5987 Content-Disposition.
    const unicodeUpload = await appClient.files.upload(new File(["%PDF"], "résumé—写真.pdf", { type: "application/pdf" }));
    expect(unicodeUpload.status).toBe(201);
    const unicodeContent = await server.handle(
      new Request(new URL(unicodeUpload.data!.readUrl, ORIGIN), {
        method: "GET",
        headers: { "sec-fetch-site": "same-origin", cookie },
      }),
    );
    expect(unicodeContent.status).toBe(200);
    expect(unicodeContent.headers.get("content-disposition")).toContain("attachment;");
    expect(unicodeContent.headers.get("content-disposition")).toContain("filename*=UTF-8''");

    // Dot and dot-dot filenames sanitize to the safe fallback "file", matching Core.
    for (const unsafeName of [".", ".."]) {
      const sanitized = await appClient.files.upload(new File(["x"], unsafeName, { type: "text/plain" }));
      expect(sanitized.status).toBe(201);
      expect(sanitized.data?.name).toBe("file");
    }

    // All invalid file cell write shapes fail closed with 400 (22P02).
    const invalidShapes: unknown[] = [{}, { notId: 123 }, { id: "" }, { id: 123 }, "", 123, true, []];
    for (const [index, badPhoto] of invalidShapes.entries()) {
      const invalidShape = await appClient
        .from("notes")
        .insert({ id: 90 + index, owner: ADA, body: "bad", photo: badPhoto });
      expect(invalidShape.status).toBe(400);
    }
  });

  it("refuses foreign uploads with 422 FileNotAttachableError, supports oaiz_file_copy, and enforces RLS on metadata and tokens", async () => {
    await server.reset();

    const grace = appHandlesFor(GRACE);
    const graceUpload = await grace.appClient.files.upload(new File(["grace-data"], "grace.txt", { type: "text/plain" }));
    expect(graceUpload.status).toBe(201);

    const ada = appHandlesFor(ADA);
    const foreignAttach = await ada.appClient
      .from("notes")
      .insert({ id: 1, owner: ADA, body: "steal", photo: graceUpload.data!.id });
    expect(foreignAttach.status).toBe(422);
    expect(foreignAttach.error).toBeInstanceOf(FileNotAttachableError);
    expect((foreignAttach.error as FileNotAttachableError).fileIds).toEqual([graceUpload.data!.id]);

    // Ada uploads and attaches her own file.
    const adaUpload = await ada.appClient.files.upload(new File(["ada-secret"], "secret.txt", { type: "text/plain" }));
    expect(adaUpload.status).toBe(201);
    const saved = await ada.appClient
      .from("notes")
      .insert({ id: 1, owner: ADA, body: "private", photo: adaUpload.data!.id })
      .select("id, photo")
      .single();
    expect(saved.status).toBe(200);
    const savedPhoto = (saved.data as { photo: OaizFile }).photo;

    // Ada copies her own visible file via RPC (oaiz_private.oaiz_file_copy) and attaches it to a second row.
    const copied = await ada.appClient.rpc("copy_photo", { p_file: adaUpload.data!.id });
    expect(copied.status).toBe(200);
    const copiedId = copied.data as string;
    expect(copiedId).not.toBe(adaUpload.data!.id);

    const secondRow = await ada.appClient
      .from("notes")
      .insert({ id: 2, owner: ADA, body: "copy row", photo: copiedId })
      .select("id, photo")
      .single();
    expect(secondRow.status).toBe(200);
    const copiedCell = (secondRow.data as { photo: OaizFile }).photo;
    expect(copiedCell.id).toBe(copiedId);

    const copiedContent = await server.handle(
      new Request(new URL(copiedCell.readUrl, ORIGIN), {
        method: "GET",
        headers: { "sec-fetch-site": "same-origin", cookie: ada.cookie },
      }),
    );
    expect(copiedContent.status).toBe(200);
    expect(await copiedContent.text()).toBe("ada-secret");

    // Grace cannot see Ada's row under RLS -> metadata returns 404 FileNotAvailableError.
    const graceAgain = appHandlesFor(GRACE);
    const hiddenMeta = await graceAgain.appClient.files.get(adaUpload.data!.id);
    expect(hiddenMeta.status).toBe(404);
    expect(hiddenMeta.error).toBeInstanceOf(FileNotAvailableError);

    // Grace cannot copy Ada's hidden file (OZF02 -> 404 FileNotAvailableError).
    const hiddenCopy = await graceAgain.appClient.rpc("copy_photo", { p_file: adaUpload.data!.id });
    expect(hiddenCopy.status).toBe(404);
    expect(hiddenCopy.error).toBeInstanceOf(FileNotAvailableError);

    // Grace cannot use Ada's readUrl token (token is bound to Ada's session).
    const stolenToken = await server.handle(
      new Request(new URL(savedPhoto.readUrl, ORIGIN), {
        method: "GET",
        headers: { "sec-fetch-site": "same-origin", cookie: graceAgain.cookie },
      }),
    );
    expect(stolenToken.status).toBe(404);

    // Another session of the same member (Ada signing in again) also cannot reuse the old session's token.
    const adaOtherSession = server.sessionCookie(ADA, APP);
    const otherSessionToken = await server.handle(
      new Request(new URL(savedPhoto.readUrl, ORIGIN), {
        method: "GET",
        headers: { "sec-fetch-site": "same-origin", cookie: adaOtherSession },
      }),
    );
    expect(otherSessionToken.status).toBe(404);

    // Malformed percent-encoding in fileId returns 400 invalid-file-id rather than throwing URIError.
    const malformedFileId = await server.handle(
      new Request(new URL(`/__oaiz/api/storage/databases/${DB}/files/%ZZ/content?token=tok`, ORIGIN), {
        method: "GET",
        headers: { "sec-fetch-site": "same-origin", cookie: ada.cookie },
      }),
    );
    expect(malformedFileId.status).toBe(400);
    expect((await malformedFileId.json()).slug).toBe("invalid-file-id");

    // Ada cannot use file 1's token to read file 2's URL.
    const mismatchedFile = await server.handle(
      new Request(
        new URL(
          savedPhoto.readUrl.replace(`/files/${adaUpload.data!.id}/`, `/files/${copiedId}/`),
          ORIGIN,
        ),
        {
          method: "GET",
          headers: { "sec-fetch-site": "same-origin", cookie: ada.cookie },
        },
      ),
    );
    expect(mismatchedFile.status).toBe(404);

    // Content responds with private, no-cache + ETag while valid, and past 15 minutes returns 404.
    const baseNow = Date.now();
    const midLifeSpy = vi.spyOn(Date, "now").mockReturnValue(baseNow + 5 * 60 * 1000);
    try {
      const midLife = await server.handle(
        new Request(new URL(savedPhoto.readUrl, ORIGIN), {
          method: "GET",
          headers: { "sec-fetch-site": "same-origin", cookie: ada.cookie },
        }),
      );
      expect(midLife.status).toBe(200);
      expect(midLife.headers.get("cache-control")).toBe("private, no-cache");
      expect(midLife.headers.get("etag")).toMatch(/^"[0-9a-f]{64}"$/);
    } finally {
      midLifeSpy.mockRestore();
    }

    const nowSpy = vi.spyOn(Date, "now").mockReturnValue(baseNow + 16 * 60 * 1000);
    try {
      const expiredToken = await server.handle(
        new Request(new URL(savedPhoto.readUrl, ORIGIN), {
          method: "GET",
          headers: { "sec-fetch-site": "same-origin", cookie: ada.cookie },
        }),
      );
      expect(expiredToken.status).toBe(404);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it("releases files on replace and delete, enforces 30 MiB cap and Edit capability, and clears on reset()", { timeout: 15_000 }, async () => {
    await server.reset();
    const ada = appHandlesFor(ADA);

    const fileA = await ada.appClient.files.upload(new File(["aaa"], "a.txt", { type: "text/plain" }));
    const fileB = await ada.appClient.files.upload(new File(["bbb"], "b.txt", { type: "text/plain" }));
    expect(fileA.status).toBe(201);
    expect(fileB.status).toBe(201);

    const insert = await ada.appClient
      .from("notes")
      .insert({ id: 1, owner: ADA, body: "v1", photo: fileA.data!.id });
    expect(insert.status).toBe(200);
    expect((await ada.appClient.rpc("is_file_released", { p_file: fileA.data!.id })).data).toBe(false);

    // Updating another column keeps fileA attached.
    await ada.appClient.from("notes").update({ body: "v2" }).eq("id", 1);
    expect((await ada.appClient.rpc("is_file_released", { p_file: fileA.data!.id })).data).toBe(false);

    // Replacing fileA with fileB releases fileA.
    const replace = await ada.appClient.from("notes").update({ photo: fileB.data!.id }).eq("id", 1);
    expect(replace.status).toBe(200);
    expect((await ada.appClient.rpc("is_file_released", { p_file: fileA.data!.id })).data).toBe(true);
    expect((await ada.appClient.rpc("is_file_released", { p_file: fileB.data!.id })).data).toBe(false);

    // Deleting the row releases fileB.
    const del = await ada.appClient.from("notes").delete().eq("id", 1);
    expect(del.status).toBe(200);
    expect((await ada.appClient.rpc("is_file_released", { p_file: fileB.data!.id })).data).toBe(true);

    // >30 MiB upload is refused with 413 FileTooLargeError.
    const oversized = new Uint8Array(30 * 1024 * 1024 + 1);
    const tooLarge = await ada.appClient.files.upload(new File([oversized], "huge.bin", { type: "application/octet-stream" }));
    expect(tooLarge.status).toBe(413);
    expect(tooLarge.error).toBeInstanceOf(FileTooLargeError);

    // View-only database grant cannot upload, exercised via client.database(id).files.
    const viewDb = ada.appClient.database(VIEW_DB);
    expect(viewDb.files).not.toBe(ada.appClient.files);
    expect(viewDb.eventFiles).toBe(ada.appClient.eventFiles);
    const denied = await viewDb.files.upload(new File(["x"], "x.txt", { type: "text/plain" }));
    expect(denied.status).toBe(403);
    expect(denied.error?.code).toBe("storage-database-edit-required");

    // reset() clears stored file bytes, invalidates old tokens, and resets file-column tables despite truncate guard.
    const ephemeral = await appHandlesFor(ADA).appClient.files.upload(new File(["ephemeral"], "e.txt", { type: "text/plain" }));
    expect(ephemeral.status).toBe(201);
    await appHandlesFor(ADA).appClient.from("notes").insert({ id: 5, owner: ADA, body: "temp", photo: ephemeral.data!.id });

    await server.reset();

    const afterResetContent = await server.handle(
      new Request(new URL(ephemeral.data!.readUrl, ORIGIN), {
        method: "GET",
        headers: { "sec-fetch-site": "same-origin", cookie: ada.cookie },
      }),
    );
    expect(afterResetContent.status).toBe(404);
    const afterResetMeta = await appHandlesFor(ADA).appClient.files.get(ephemeral.data!.id);
    expect(afterResetMeta.status).toBe(404);
    const afterResetRows = await appHandlesFor(ADA).appClient.from("notes").select("id");
    expect(afterResetRows.data).toEqual([]);
  });

  it("never expands view columns and rejects output-key collisions involving file columns", async () => {
    await server.reset();
    const ada = appHandlesFor(ADA);

    const upload = await ada.appClient.files.upload(new File(["img"], "img.png", { type: "image/png" }));
    expect(upload.status).toBe(201);
    const insert = await ada.appClient
      .from("notes")
      .insert({ id: 1, owner: ADA, body: "hello", photo: upload.data!.id, meta: { fake: true } });
    expect(insert.status).toBe(200);

    // View returns raw UUID string, never expanded into a file cell.
    const fromView = await ada.appClient.from("notes_view").select("id, photo").single();
    expect(fromView.status).toBe(200);
    expect((fromView.data as { photo: unknown }).photo).toBe(upload.data!.id);

    // Output-key collisions involving file columns, embeds, and write returning are refused.
    const collision = await ada.appClient.from("notes").select("photo, photo:meta");
    expect(collision.status).toBe(400);
    expect(collision.error?.code).toBe("storage-table-request-invalid");

    const starCollision = await ada.appClient.from("notes").select("*, photo:meta");
    expect(starCollision.status).toBe(400);
    expect(starCollision.error?.code).toBe("storage-table-request-invalid");

    const embedCollision = await ada.appClient
      .from("notes")
      .select("note_attachments:meta, note_attachments(id, attachment)");
    expect(embedCollision.status).toBe(400);
    expect(embedCollision.error?.code).toBe("storage-table-request-invalid");

    const writeReturningCollision = await ada.appClient
      .from("notes")
      .update({ body: "updated" })
      .eq("id", 1)
      .select("photo, photo:meta");
    expect(writeReturningCollision.status).toBe(400);
    expect(writeReturningCollision.error?.code).toBe("storage-table-request-invalid");

    // Aggregate over a file column is never expanded into a file cell.
    const aggregated = await ada.appClient.from("notes").select("photo.count()").single();
    expect(aggregated.status).toBe(200);
    expect(aggregated.data).toEqual({ count: 1 });
  });

  it("hydrates file copies assigned by BEFORE INSERT and BEFORE UPDATE triggers", async () => {
    await server.reset();
    const ada = appHandlesFor(ADA);

    const firstUpload = await ada.appClient.files.upload(new File(["img1"], "first.png", { type: "image/png" }));
    expect(firstUpload.status).toBe(201);
    const secondUpload = await ada.appClient.files.upload(new File(["img2"], "second.png", { type: "image/png" }));
    expect(secondUpload.status).toBe(201);

    expect(
      (await ada.appClient.from("notes").insert([
        { id: 1, owner: ADA, body: "first", photo: firstUpload.data!.id },
        { id: 2, owner: ADA, body: "second", photo: secondUpload.data!.id },
      ])).status,
    ).toBe(200);

    const inserted = await ada.appClient
      .from("note_copies")
      .insert({ id: 1, source_note_id: 1 })
      .select("id, source_note_id, photo")
      .single();
    expect(inserted.status).toBe(200);
    const insertedPhoto = (inserted.data as { photo: OaizFile | null }).photo;
    expect(insertedPhoto).not.toBeNull();
    expect(insertedPhoto!.id).not.toBe(firstUpload.data!.id);
    expect(insertedPhoto!.name).toBe("first.png");
    expect(insertedPhoto!.readUrl).toContain(`/files/${insertedPhoto!.id}/content?token=`);

    const updated = await ada.appClient
      .from("note_copies")
      .update({ source_note_id: 2 })
      .eq("id", 1)
      .select("id, source_note_id, photo")
      .single();
    expect(updated.status).toBe(200);
    const updatedPhoto = (updated.data as { photo: OaizFile | null }).photo;
    expect(updatedPhoto).not.toBeNull();
    expect(updatedPhoto!.id).not.toBe(secondUpload.data!.id);
    expect(updatedPhoto!.id).not.toBe(insertedPhoto!.id);
    expect(updatedPhoto!.name).toBe("second.png");
    expect(updatedPhoto!.readUrl).toContain(`/files/${updatedPhoto!.id}/content?token=`);
  });

  it("aligns readUrl token expiry to 5-minute UTC windows so repeated reads in a window share one URL", async () => {
    await server.reset();
    const ada = appHandlesFor(ADA);

    const upload = await ada.appClient.files.upload(new File(["cacheable"], "photo.png", { type: "image/png" }));
    expect(upload.status).toBe(201);
    expect(
      (await ada.appClient.from("notes").insert({ id: 1, owner: ADA, body: "cached", photo: upload.data!.id })).status,
    ).toBe(200);

    // Pick a deterministic 5-minute window start in UTC: 2026-12-04T12:00:00Z.
    const windowStartMs = Date.UTC(2026, 11, 4, 12, 0, 0);
    const nowSpy = vi.spyOn(Date, "now");
    try {
      nowSpy.mockReturnValue(windowStartMs + 10_000); // 12:00:10Z
      const readA = await ada.appClient.from("notes").select("photo").eq("id", 1).single();
      expect(readA.status).toBe(200);
      const urlA = (readA.data as { photo: OaizFile }).photo.readUrl;

      nowSpy.mockReturnValue(windowStartMs + 4 * 60_000 + 59_000); // 12:04:59Z (same 5-min window)
      const readB = await ada.appClient.from("notes").select("photo").eq("id", 1).single();
      expect(readB.status).toBe(200);
      const urlB = (readB.data as { photo: OaizFile }).photo.readUrl;
      expect(urlB).toBe(urlA);

      // Crossing into 12:05:00Z advances the window and produces a fresh URL.
      nowSpy.mockReturnValue(windowStartMs + 5 * 60_000); // 12:05:00Z
      const readC = await ada.appClient.from("notes").select("photo").eq("id", 1).single();
      expect(readC.status).toBe(200);
      const urlC = (readC.data as { photo: OaizFile }).photo.readUrl;
      expect(urlC).not.toBe(urlA);

      // Token minted inside 12:00–12:05 expires at 12:15:00Z (10–15 min lifetime, never > 15 min).
      nowSpy.mockReturnValue(windowStartMs + 14 * 60_000 + 59_000); // 12:14:59Z
      const beforeExpiry = await server.handle(
        new Request(new URL(urlA, ORIGIN), {
          method: "GET",
          headers: { "sec-fetch-site": "same-origin", cookie: ada.cookie },
        }),
      );
      expect(beforeExpiry.status).toBe(200);

      nowSpy.mockReturnValue(windowStartMs + 15 * 60_000); // 12:15:00Z
      const atExpiry = await server.handle(
        new Request(new URL(urlA, ORIGIN), {
          method: "GET",
          headers: { "sec-fetch-site": "same-origin", cookie: ada.cookie },
        }),
      );
      expect(atExpiry.status).toBe(404);
    } finally {
      nowSpy.mockRestore();
    }
  });
});
