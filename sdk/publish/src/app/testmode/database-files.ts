import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";

import type { TestDatabase } from "./database";
import type { JsonObject, JsonValue } from "./json";
import { databaseEditRequiredError, fileCellInvalidError, RowsRefusal } from "./rows/errors";
import { documentFailure, prelude, step, type RowsCaller } from "./rows/execute";

const MAX_UPLOAD_BYTES = 30 * 1024 * 1024;
const MULTIPART_OVERHEAD_BYTES = 1024 * 1024;
const TOKEN_LIFETIME_SECONDS = 15 * 60;
const TOKEN_WINDOW_SECONDS = 5 * 60;
const APP_API_PREFIX = "/__oaiz/api";
const VALID_IMAGE_SIZES = new Set(["256", "1024"]);
const INLINE_IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);
const UUID_PATTERN = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

interface StoredDatabaseObject {
  filename: string;
  contentType: string;
  size: number;
  sha256: string;
  bytes: Uint8Array<ArrayBuffer>;
}

interface TokenPayload {
  d: string;
  f: string;
  o: string;
  s: string;
  e: number;
}

interface VerifiedReadToken {
  objectKey: string;
  expiresAt: number;
}

interface CellMetadata {
  id: string;
  name: string;
  contentType: string;
  size: number;
  objectKey: string;
}

export interface TestDatabaseFileStore {
  upload(
    request: Request,
    databaseId: string,
    database: TestDatabase,
    caller: RowsCaller,
    sessionId: string,
  ): Promise<Response>;
  getMetadata(
    databaseId: string,
    fileId: string,
    database: TestDatabase,
    caller: RowsCaller,
    sessionId: string,
  ): Promise<Response>;
  getContent(
    request: Request,
    databaseId: string,
    fileId: string,
    sessionId: string,
  ): Response;
  hydrateRows(
    rows: JsonValue[],
    filePaths: string[][],
    databaseId: string,
    sessionId: string,
  ): void;
  reset(): void;
}

/**
 * In-memory object store and session-bound read token signer for managed database row files in
 * test mode. Pairs with the database's `oaiz_private.oaiz_files` registry in PGlite.
 */
export function createTestDatabaseFileStore(): TestDatabaseFileStore {
  const objects = new Map<string, StoredDatabaseObject>();
  let secret = randomBytes(32);

  function mintToken(databaseId: string, fileId: string, objectId: string, sessionId: string): string {
    const nowSeconds = Math.floor(Date.now() / 1000);
    const windowStart = Math.floor(nowSeconds / TOKEN_WINDOW_SECONDS) * TOKEN_WINDOW_SECONDS;
    const encoded = Buffer.from(
      JSON.stringify({
        d: databaseId.toLowerCase(),
        f: fileId.toLowerCase(),
        o: objectId.toLowerCase(),
        s: sessionId,
        e: windowStart + TOKEN_LIFETIME_SECONDS,
      } satisfies TokenPayload),
      "utf8",
    ).toString("base64url");
    const signature = createHmac("sha256", secret).update(encoded).digest("base64url");
    return `${encoded}.${signature}`;
  }

  function verifyToken(
    token: string,
    databaseId: string,
    fileId: string,
    sessionId: string,
  ): VerifiedReadToken | undefined {
    const dot = token.indexOf(".");
    if (dot <= 0 || dot !== token.lastIndexOf(".")) return undefined;
    const encoded = token.slice(0, dot);
    const provided = token.slice(dot + 1);
    const expected = createHmac("sha256", secret).update(encoded).digest("base64url");
    const a = Buffer.from(provided, "utf8");
    const b = Buffer.from(expected, "utf8");
    if (a.length !== b.length || !timingSafeEqual(a, b)) return undefined;
    let payload: unknown;
    try {
      payload = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as unknown;
    } catch {
      return undefined;
    }
    if (typeof payload !== "object" || payload === null) return undefined;
    const candidate = payload as Partial<TokenPayload>;
    if (
      typeof candidate.d !== "string" ||
      typeof candidate.f !== "string" ||
      typeof candidate.o !== "string" ||
      typeof candidate.s !== "string" ||
      typeof candidate.e !== "number" ||
      !Number.isFinite(candidate.e)
    ) {
      return undefined;
    }
    if (Math.floor(Date.now() / 1000) >= candidate.e) return undefined;
    if (
      candidate.d !== databaseId.toLowerCase() ||
      candidate.f !== fileId.toLowerCase() ||
      candidate.s !== sessionId
    ) {
      return undefined;
    }
    if (!isNonNilUuid(candidate.o)) return undefined;
    return {
      objectKey: canonicalObjectKey(databaseId, candidate.o),
      expiresAt: candidate.e,
    };
  }

  function mintReadUrl(databaseId: string, fileId: string, objectId: string, sessionId: string): string {
    const token = mintToken(databaseId, fileId, objectId, sessionId);
    const contentPath = `/storage/databases/${encodeURIComponent(databaseId)}/files/${encodeURIComponent(fileId)}/content`;
    return `${APP_API_PREFIX}${contentPath}?token=${encodeURIComponent(token)}`;
  }

  function hydratePath(
    node: JsonObject,
    path: string[],
    databaseId: string,
    sessionId: string,
  ): void {
    if (path.length === 0) return;
    const value = node.get(path[0]);
    if (value === undefined || value === null) return;
    if (path.length === 1) {
      if (!(value instanceof Map)) {
        throw fileCellInvalidError("managed database file cell is not a JSON object");
      }
      const objectKey = value.get("objectKey");
      value.delete("objectKey");
      const rawId = value.get("id");
      const objectId = typeof objectKey === "string" ? parseObjectId(databaseId, objectKey) : undefined;
      if (typeof rawId !== "string" || !isNonNilUuid(rawId) || objectId === undefined) {
        throw fileCellInvalidError("managed database file cell metadata is incomplete");
      }
      value.set("readUrl", mintReadUrl(databaseId, rawId, objectId, sessionId));
      return;
    }
    const rest = path.slice(1);
    if (value instanceof Map) {
      hydratePath(value, rest, databaseId, sessionId);
      return;
    }
    if (Array.isArray(value)) {
      for (const element of value) {
        if (element === null) continue;
        if (!(element instanceof Map)) {
          throw fileCellInvalidError("managed database embedded row is not a JSON object");
        }
        hydratePath(element, rest, databaseId, sessionId);
      }
      return;
    }
    throw fileCellInvalidError("managed database embedded relation is not a JSON object or array");
  }

  return {
    async upload(request, databaseId, database, caller, sessionId) {
      if (caller.capability !== "edit") {
        const refusal = databaseEditRequiredError();
        return json(refusal.status, refusal.body());
      }
      const contentLength = Number(request.headers.get("content-length"));
      if (Number.isFinite(contentLength) && contentLength > MAX_UPLOAD_BYTES + MULTIPART_OVERHEAD_BYTES) {
        return json(413, { message: "File too large", slug: "file-too-large" });
      }
      let form: FormData;
      try {
        form = await request.formData();
      } catch {
        return json(400, { message: "A multipart file field named 'file' is required", slug: "invalid-input" });
      }
      const part = form.get("file");
      if (!(part instanceof Blob)) {
        return json(400, { message: "A multipart file field named 'file' is required", slug: "invalid-input" });
      }
      if (part.size > MAX_UPLOAD_BYTES) {
        return json(413, { message: "File too large", slug: "file-too-large" });
      }
      const buffer = await part.arrayBuffer();
      if (buffer.byteLength > MAX_UPLOAD_BYTES) {
        return json(413, { message: "File too large", slug: "file-too-large" });
      }
      if (buffer.byteLength === 0) {
        return json(400, { message: "empty file content is not allowed", slug: "empty-file-content" });
      }

      const bytes = new Uint8Array(buffer);
      const rawName = (part as { name?: unknown }).name;
      const filename = typeof rawName === "string" && rawName.trim().length > 0 ? sanitizeFilename(rawName) : "file";
      const contentType = part.type.trim() || "application/octet-stream";
      const sha256 = createHash("sha256").update(bytes).digest("hex");
      const fileId = randomUUID();
      const objectId = randomUUID();
      const objectKey = canonicalObjectKey(databaseId, objectId);

      try {
        await database.exclusive(async (session) => {
          await step(
            session,
            "begin isolation level read committed read write",
            [],
            "failed to prepare the bounded transaction",
          );
          try {
            await prelude(session, caller);
            try {
              await session.query(
                "SELECT oaiz_private.oaiz_register_upload($1::uuid, $2::text, $3::text, $4::bigint, $5::text, $6::text)",
                [fileId, filename, contentType, String(bytes.byteLength), sha256, objectKey],
              );
            } catch (error) {
              throw documentFailure(error);
            }
            await step(session, "COMMIT", [], "failed to complete the bounded transaction");
          } catch (error) {
            await session.query("ROLLBACK", []).catch(() => undefined);
            throw error;
          }
        });
      } catch (error) {
        if (error instanceof RowsRefusal) return json(error.status, error.body());
        throw error;
      }

      objects.set(objectKey, {
        filename,
        contentType,
        size: bytes.byteLength,
        sha256,
        bytes,
      });

      return json(201, {
        fileId,
        filename,
        contentType,
        size: bytes.byteLength,
        readUrl: mintReadUrl(databaseId, fileId, objectId, sessionId),
      });
    },

    async getMetadata(databaseId, fileId, database, caller, sessionId) {
      if (!isUuid(fileId)) {
        return json(400, { message: "Invalid file ID", slug: "invalid-file-id" });
      }
      let row: [unknown, unknown];
      try {
        row = await database.exclusive(async (session) => {
          await step(
            session,
            "begin isolation level read committed read only",
            [],
            "failed to prepare the bounded transaction",
          );
          try {
            await prelude(session, caller);
            let rows: unknown[][];
            try {
              rows = await session.query(
                "SELECT oaiz_private.oaiz_file_visible($1::uuid), oaiz_private.oaiz_file_cell($1::uuid)::text",
                [fileId],
              );
            } catch (error) {
              throw documentFailure(error);
            }
            await step(session, "COMMIT", [], "failed to commit the bounded transaction");
            return [rows[0]?.[0], rows[0]?.[1]] as [unknown, unknown];
          } catch (error) {
            await session.query("ROLLBACK", []).catch(() => undefined);
            throw error;
          }
        });
      } catch (error) {
        if (error instanceof RowsRefusal) return json(error.status, error.body());
        throw error;
      }

      const [visible, cellText] = row;
      if (visible !== true || typeof cellText !== "string") {
        return json(404, { message: "not-found: the file was not found", slug: "file-not-found" });
      }
      const cell = parseCellMetadata(cellText);
      const objectId = cell === undefined ? undefined : parseObjectId(databaseId, cell.objectKey);
      if (cell === undefined || objectId === undefined) {
        return json(500, {
          message: "external-service: managed database file cell metadata is incomplete",
          slug: "storage-database-file-cell-invalid",
        });
      }
      return json(200, {
        fileId: cell.id,
        filename: cell.name,
        contentType: cell.contentType,
        size: cell.size,
        readUrl: mintReadUrl(databaseId, cell.id, objectId, sessionId),
      });
    },

    getContent(request, databaseId, fileId, sessionId) {
      if (!isUuid(fileId)) {
        return json(400, { message: "Invalid file ID", slug: "invalid-file-id" });
      }
      const params = new URL(request.url).searchParams;
      const sizeParam = params.get("size") ?? "";
      if (sizeParam !== "" && !VALID_IMAGE_SIZES.has(sizeParam)) {
        return json(400, {
          message: "incorrect-input: size must be 256 or 1024",
          slug: "invalid-file-size-variant",
        });
      }
      const token = params.get("token") ?? "";
      const verified = token === "" ? undefined : verifyToken(token, databaseId, fileId, sessionId);
      if (verified === undefined) {
        return json(404, { message: "not-found: the file was not found", slug: "file-not-found" });
      }
      const stored = objects.get(verified.objectKey);
      if (stored === undefined) {
        return json(404, { message: "not-found: the file was not found", slug: "file-not-found" });
      }
      const etag = `"${stored.sha256}"`;
      const baseHeaders: Record<string, string> = {
        "cross-origin-resource-policy": "same-origin",
        "x-content-type-options": "nosniff",
        "content-security-policy": "default-src 'none'; sandbox",
        "cache-control": sizeParam !== "" ? "private, no-store" : "private, no-cache",
      };
      if (sizeParam === "") {
        baseHeaders.etag = etag;
        const ifNoneMatch = request.headers.get("if-none-match") ?? "";
        const matches = ifNoneMatch
          .split(",")
          .map((part) => part.trim())
          .some((part) => part === "*" || part.replace(/^W\//, "") === etag);
        if (matches) {
          return new Response(null, { status: 304, headers: baseHeaders });
        }
      }
      return new Response(stored.bytes.slice(), {
        status: 200,
        headers: {
          ...baseHeaders,
          "content-type": stored.contentType,
          "content-length": String(stored.size),
          "content-disposition": contentDisposition(stored.filename, stored.contentType),
        },
      });
    },

    hydrateRows(rows, filePaths, databaseId, sessionId) {
      for (const row of rows) {
        if (!(row instanceof Map)) {
          throw fileCellInvalidError("managed database row is not a JSON object");
        }
        for (const path of filePaths) {
          hydratePath(row, path, databaseId, sessionId);
        }
      }
    },

    reset() {
      objects.clear();
      secret = randomBytes(32);
    },
  };
}

function isUuid(value: string): boolean {
  return value.length === 36 && UUID_PATTERN.test(value);
}

function isNonNilUuid(value: string): boolean {
  return isUuid(value) && /[^0-]/.test(value);
}

function canonicalObjectKey(databaseId: string, objectId: string): string {
  return ["databases", databaseId.toLowerCase(), objectId.toLowerCase()].join("/");
}

function parseObjectId(databaseId: string, objectKey: string): string | undefined {
  const parts = objectKey.split("/");
  if (parts.length !== 3 || parts[0] !== "databases" || parts[1] !== databaseId.toLowerCase()) {
    return undefined;
  }
  if (!isNonNilUuid(parts[2])) return undefined;
  return parts[2].toLowerCase();
}

function parseCellMetadata(text: string): CellMetadata | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null) return undefined;
  const candidate = parsed as Partial<CellMetadata>;
  if (
    typeof candidate.id !== "string" ||
    !isNonNilUuid(candidate.id) ||
    typeof candidate.name !== "string" ||
    typeof candidate.contentType !== "string" ||
    typeof candidate.size !== "number" ||
    typeof candidate.objectKey !== "string"
  ) {
    return undefined;
  }
  return candidate as CellMetadata;
}

function sanitizeFilename(raw: string): string {
  const base = raw.split(/[\\/]/).pop() ?? "";
  const cleaned = base.replace(/[\u0000-\u001f\u007f"\\]/g, "").trim();
  if (cleaned.length === 0 || cleaned === "." || cleaned === "..") return "file";
  return cleaned;
}

function encodeRfc5987(value: string): string {
  return encodeURIComponent(value).replace(
    /['()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

function contentDisposition(filename: string, contentType: string): string {
  const essence = contentType.split(";")[0]?.trim().toLowerCase() ?? "";
  const disposition = INLINE_IMAGE_TYPES.has(essence) ? "inline" : "attachment";
  const clean = sanitizeFilename(filename);
  const ascii = clean.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "");
  const fallback = ascii.length > 0 ? ascii : "file";
  if (fallback === clean) {
    return `${disposition}; filename="${fallback}"`;
  }
  return `${disposition}; filename="${fallback}"; filename*=UTF-8''${encodeRfc5987(clean)}`;
}

function json(status: number, body: object): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}
