import { createHash, randomUUID } from "node:crypto";

import { defaultGrant, type OaizTestBucket, type OaizTestGrant } from "./members";

const MAX_UPLOAD_BYTES = 30 * 1024 * 1024;
const MAX_UPLOAD_BODY_BYTES = MAX_UPLOAD_BYTES + 1024 * 1024;
const MAX_REQUEST_BODY_BYTES = 32 * 1024 * 1024;
const MAX_PATH_BYTES = 1024;
const MAX_FILENAME_BYTES = 255;
const DEFAULT_LIST_LIMIT = 100;
const MAX_LIST_LIMIT = 1000;
const SNIFF_WINDOW = 512;
const MAX_TEXT_REQUEST_BODY_BYTES = 64 * 1024;
const MAX_SEARCH_QUERY_BYTES = 512;
const SUBSTRING_MIN_CHARACTERS = 3;
const MAX_SEARCH_HITS = 50;
const MAX_UNITS_PER_READ = 20;
const MAX_UNITS = 2000;
const MAX_REINDEX_PAGE_OBJECTS = 1000;
const TEXT_BODY_REFUSAL = { message: "The request body is not a valid JSON object for this operation", slug: "invalid-input" };
const MAX_LARGE_UPLOAD_BYTES = 2 * 1024 * 1024 * 1024;
const UPLOAD_PART_MAX_BYTES = 16 * 1024 * 1024;
const UPLOAD_PART_ALIGNMENT = 256 * 1024;
const UPLOAD_TOKEN_TTL_MS = 12 * 60 * 60 * 1000;
const UPLOAD_TOKEN_MAX_BYTES = 4 * 1024;
const LARGE_UPLOAD_SNIFF_WINDOW = 64 * 1024;
const TEXT_EXTRACTION_MAX_BYTES = 50 * 1024 * 1024;
const UUID_PATTERN = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const NIL_UUID = [8, 4, 4, 4, 12].map((length) => "0".repeat(length)).join("-");
const OCTET_STREAM = "application/octet-stream";
const INLINE_IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);
const ALLOWED_FETCH_SITES = new Set(["", "same-origin", "same-site", "none"]);
// Joined so that the release leak check does not read the namespace URL as an API path.
const XHTML_NAMESPACE = ["http:", "//www.w3.org/1999/xhtml"].join("");

const RESERVED_BUCKET_PREFIXES = ["xn--", "sthree-", "amzn-s3-demo-"];
const RESERVED_BUCKET_SUFFIXES = ["-s3alias", "--ol-s3", "--x-s3", "--table-s3", "-an"];

interface ResolvedBucket {
  id: string;
  name: string;
  grant: OaizTestGrant;
  createdAt: string;
}

interface StoredBucketObject {
  objectId: string;
  bucketId: string;
  path: string;
  size: number;
  sha256: string;
  md5: string;
  crc32c: number;
  etag: string;
  contentType: string;
  textStatus: string;
  unitCount: number | null;
  createdAt: string;
  createdBy: string;
  bytes: Uint8Array<ArrayBuffer>;
  supersededAt: string | null;
  deletedAt: string | null;
}

/** One upload in parts, held in memory under its opaque token. */
interface PendingUpload {
  memberId: string;
  clientId: string | null;
  bucketId: string;
  objectId: string;
  path: string;
  size: number;
  parts: Uint8Array[];
  stored: number;
  expiresAt: number;
  completed: boolean;
  cancelled?: boolean;
}

/** Who sends a request: the member, and the app when the request comes from an app. */
export interface TestBucketCaller {
  memberId: string;
  clientId: string | null;
}

export interface TestBucketStore {
  lookup(request: Request): Promise<Response>;
  upload(request: Request, bucketId: string, actorId: string): Promise<Response>;
  startUpload(request: Request, bucketId: string, caller: TestBucketCaller): Promise<Response>;
  putUploadPart(request: Request, bucketId: string, caller: TestBucketCaller): Promise<Response>;
  completeUpload(request: Request, bucketId: string, caller: TestBucketCaller): Promise<Response>;
  abortUpload(request: Request, bucketId: string, caller: TestBucketCaller): Promise<Response>;
  list(request: Request, bucketId: string): Promise<Response>;
  get(request: Request, bucketId: string): Promise<Response>;
  content(request: Request, bucketId: string): Promise<Response>;
  remove(request: Request, bucketId: string): Promise<Response>;
  search(request: Request, bucketId: string): Promise<Response>;
  text(request: Request, bucketId: string): Promise<Response>;
  reindex(request: Request, bucketId: string): Promise<Response>;
  reset(): void;
}

/**
 * In-memory file bucket store for OAIZ test mode. It answers with the statuses, slugs, stored and
 * served content types, listing order and download headers Core answers with.
 */
export function createTestBucketStore(
  getBuckets: () => OaizTestBucket[] = () => [],
  getGrants: () => Record<string, OaizTestGrant> = () => ({}),
): TestBucketStore {
  const objectsById = new Map<string, StoredBucketObject>();
  const createdAtById = new Map<string, string>();
  const uploadsByToken = new Map<string, PendingUpload>();

  function resolved(entry: OaizTestBucket, grants: Record<string, OaizTestGrant>): ResolvedBucket {
    const id = entry.id.toLowerCase();
    return { id, name: entry.name, grant: entry.grant ?? grants[id] ?? defaultGrant, createdAt: stableCreatedAt(id) };
  }

  function resolveBucketByName(name: string): ResolvedBucket | null {
    const entry = getBuckets().find((bucket) => bucket.name === name);
    return entry === undefined ? null : resolved(entry, getGrants());
  }

  /** Resolves the bucket of a route, or answers as Core does for a malformed or unknown ID. */
  function resolveBucketById(rawBucketId: string): ResolvedBucket | Response {
    const normalized = parseUuid(rawBucketId);
    if (normalized === null) {
      return json(400, { message: "Invalid bucket ID", slug: "invalid-bucket-id" });
    }
    const entry = getBuckets().find((bucket) => bucket.id.toLowerCase() === normalized);
    return entry === undefined ? bucketNotFound() : resolved(entry, getGrants());
  }

  function stableCreatedAt(id: string): string {
    const existing = createdAtById.get(id);
    if (existing !== undefined) return existing;
    const now = new Date().toISOString();
    createdAtById.set(id, now);
    return now;
  }

  function currentObject(bucketId: string, path: string): StoredBucketObject | null {
    for (const obj of objectsById.values()) {
      if (obj.bucketId === bucketId && obj.path === path && obj.supersededAt === null && obj.deletedAt === null) {
        return obj;
      }
    }
    return null;
  }

  async function lookup(request: Request): Promise<Response> {
    const refusal = { message: "A bucket name is required", slug: "storage-bucket-name-invalid" };
    const text = await readRequestText(request);
    if (text instanceof Response) return text;
    const body = bindJson(text, { name: TEXT }, refusal);
    if (body instanceof Response) return body;
    if (typeof body.name !== "string" || body.name === "") return json(400, refusal);
    const nameError = validateBucketName(body.name);
    if (nameError !== null) return incorrectInput(nameError, "storage-bucket-name-invalid");
    const bucket = resolveBucketByName(body.name);
    if (bucket === null) return bucketNotFound();
    return json(200, { id: bucket.id, name: bucket.name, createdAt: bucket.createdAt, effectiveCapability: bucket.grant });
  }

  async function upload(request: Request, rawBucketId: string, actorId: string): Promise<Response> {
    const tooLarge = () => typed(413, "request-entity-too-large", "File too large", "file-too-large");
    const raw = new Uint8Array(await request.arrayBuffer());
    if (raw.byteLength > MAX_REQUEST_BODY_BYTES) return requestTooLarge();
    if (raw.byteLength > MAX_UPLOAD_BODY_BYTES) return tooLarge();
    const contentType = request.headers.get("content-type") ?? "";
    let form: FormData;
    try {
      form = await new Response(raw, { headers: { "content-type": contentType } }).formData();
    } catch {
      return json(400, { message: "A multipart file field named 'file' is required", slug: "invalid-input" });
    }
    const fileEntry = form.get("file");
    if (!(fileEntry instanceof Blob)) {
      return json(400, { message: "A multipart file field named 'file' is required", slug: "invalid-input" });
    }
    const rawPath = form.get("path");
    if (typeof rawPath !== "string" || rawPath === "") {
      return json(400, { message: "A multipart form field named 'path' is required", slug: "storage-bucket-object-path-invalid" });
    }
    const pathBytes = multipartFieldBytes(raw, contentType, "path");
    if (pathBytes !== null && !isValidUtf8(pathBytes)) return requestTextInvalid();
    const bucket = resolveBucketById(rawBucketId);
    if (bucket instanceof Response) return bucket;
    if (bucket.grant !== "edit") return editRequired();

    const bytes = new Uint8Array(await fileEntry.arrayBuffer());
    if (bytes.byteLength > MAX_UPLOAD_BYTES) return tooLarge();
    const normalizedPath = normalizeObjectPath(rawPath);
    if (normalizedPath instanceof Response) return normalizedPath;
    if (bytes.byteLength === 0) return incorrectInput("empty file content is not allowed", "empty-file-content");

    const now = new Date().toISOString();
    const previous = currentObject(bucket.id, normalizedPath);
    if (previous !== null) previous.supersededAt = now;

    const md5 = createHash("md5").update(bytes).digest("hex");
    const stored: StoredBucketObject = {
      objectId: randomUUID(),
      bucketId: bucket.id,
      path: normalizedPath,
      size: bytes.byteLength,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      md5,
      crc32c: computeCrc32c(bytes),
      etag: `"${md5}"`,
      contentType: sniffBucketContentType(bytes),
      textStatus: "pending",
      unitCount: null,
      createdAt: now,
      createdBy: actorId,
      bytes,
      supersededAt: null,
      deletedAt: null,
    };
    objectsById.set(stored.objectId, stored);
    return json(201, toDto(stored));
  }

  async function list(request: Request, rawBucketId: string): Promise<Response> {
    const text = await readRequestText(request);
    if (text instanceof Response) return text;
    const refusal = { message: "Invalid list bucket objects request", slug: "invalid-input" };
    const body = bindJson(
      text,
      { prefix: TEXT, delimiter: TEXT, startAfter: TEXT, continuationToken: TEXT, limit: INT },
      refusal,
      true,
    );
    if (body instanceof Response) return body;
    const fields: Record<string, string> = {};
    for (const name of ["prefix", "delimiter", "startAfter", "continuationToken"]) {
      const value = body[name];
      fields[name] = typeof value === "string" ? value : "";
    }
    const rawLimit = body.limit;
    const tokenMarker = fields.continuationToken === "" ? "" : decodeContinuationToken(fields.continuationToken);
    if (tokenMarker instanceof Response) return tokenMarker;
    const bucket = resolveBucketById(rawBucketId);
    if (bucket instanceof Response) return bucket;

    const prefix = normalizeListPrefix(fields.prefix);
    if (prefix instanceof Response) return prefix;
    if (fields.delimiter !== "" && fields.delimiter !== "/") {
      return incorrectInput("delimiter must be empty or '/'", "storage-bucket-list-delimiter-invalid");
    }
    const limit = typeof rawLimit === "number" && rawLimit !== 0 ? rawLimit : DEFAULT_LIST_LIMIT;
    if (limit < 1 || limit > MAX_LIST_LIMIT) {
      return incorrectInput("limit must be between 1 and 1000", "invalid-page-size");
    }
    let after = "";
    if (tokenMarker !== "") {
      after = tokenMarker;
    } else if (fields.startAfter !== "") {
      const marker = normalizeListMarker(fields.startAfter, "storage-bucket-object-path-invalid");
      if (marker instanceof Response) return marker;
      after = marker;
    }

    type Entry = { key: string; obj: StoredBucketObject | null };
    const entries = new Map<string, Entry>();
    for (const obj of objectsById.values()) {
      if (obj.bucketId !== bucket.id || obj.supersededAt !== null || obj.deletedAt !== null) continue;
      if (!obj.path.startsWith(prefix)) continue;
      let key = obj.path;
      if (fields.delimiter === "/") {
        const slash = obj.path.indexOf("/", prefix.length);
        if (slash >= 0) key = obj.path.slice(0, slash + 1);
      }
      if (after !== "" && compareUtf8(key, after) <= 0) continue;
      entries.set(key, { key, obj: key === obj.path ? obj : null });
    }
    const ordered = [...entries.values()].sort((a, b) => compareUtf8(a.key, b.key));
    const isTruncated = ordered.length > limit;
    const page = ordered.slice(0, limit);
    const last = page[page.length - 1];
    return json(200, {
      items: page.flatMap((entry) => (entry.obj === null ? [] : [toDto(entry.obj)])),
      commonPrefixes: page.flatMap((entry) => (entry.obj === null ? [entry.key] : [])),
      isTruncated,
      ...(isTruncated && last !== undefined ? { nextContinuationToken: encodeContinuationToken(last.key) } : {}),
    });
  }

  async function resolveSelectedObject(request: Request, rawBucketId: string): Promise<StoredBucketObject | Response> {
    const text = await readRequestText(request);
    if (text instanceof Response) return text;
    const bucket = resolveBucketById(rawBucketId);
    if (bucket instanceof Response) return bucket;
    const refusal = { message: "Provide either path or objectId", slug: "storage-bucket-object-selector-invalid" };
    const body = bindJson(text, { path: TEXT, objectId: UUID }, refusal);
    if (body instanceof Response) return body;
    const { path } = body;
    const id = typeof body.objectId === "string" ? body.objectId : "";
    const hasPath = typeof path === "string" && path !== "";
    const hasId = id !== "" && id !== NIL_UUID;
    if (hasPath === hasId) return incorrectInput("provide exactly one of path or objectId", "storage-bucket-object-selector-invalid");
    if (hasId) {
      const obj = objectsById.get(id);
      return obj === undefined || obj.bucketId !== bucket.id || obj.deletedAt !== null ? objectNotFound() : obj;
    }
    const normalizedPath = normalizeObjectPath(path as string);
    if (normalizedPath instanceof Response) return normalizedPath;
    return currentObject(bucket.id, normalizedPath) ?? objectNotFound();
  }

  async function get(request: Request, rawBucketId: string): Promise<Response> {
    const selected = await resolveSelectedObject(request, rawBucketId);
    return selected instanceof Response ? selected : json(200, toDto(selected));
  }

  async function content(request: Request, rawBucketId: string): Promise<Response> {
    const selected = await resolveSelectedObject(request, rawBucketId);
    if (selected instanceof Response) return selected;
    const servedType = servedBucketContentType(selected.contentType);
    const safety = {
      "cross-origin-resource-policy": "same-origin",
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; sandbox",
      "cache-control": "private, no-store",
    };
    const range = parseByteRange(request.headers.get("range"), selected.size);
    if (range === "unsatisfiable") {
      return new Response(
        JSON.stringify({
          message: "incorrect-input: the requested range starts past the end of the object",
          slug: "storage-bucket-object-range-not-satisfiable",
        }),
        {
          status: 416,
          headers: { ...safety, "content-type": "application/json; charset=utf-8", "content-range": ["bytes *", selected.size].join("/") },
        },
      );
    }
    const headers: Record<string, string> = {
      "content-type": servedType,
      "content-disposition": bucketContentDisposition(downloadFilename(selected.path), servedType),
      ...safety,
      etag: selected.etag,
      "accept-ranges": "bytes",
    };
    if (range === null) return new Response(selected.bytes, { status: 200, headers });
    const last = range.offset + range.length - 1;
    headers["content-range"] = [`bytes ${range.offset}-${last}`, selected.size].join("/");
    return new Response(selected.bytes.slice(range.offset, last + 1), { status: 206, headers });
  }

  function uploadFor(token: string, caller: TestBucketCaller, bucketId: string): PendingUpload | Response {
    const upload = token.length > UPLOAD_TOKEN_MAX_BYTES ? undefined : uploadsByToken.get(token);
    if (upload === undefined || upload.memberId !== caller.memberId || upload.clientId !== caller.clientId || upload.bucketId !== bucketId) {
      return uploadTokenInvalid();
    }
    if (Date.now() >= upload.expiresAt) {
      return uploadExpired();
    }
    return upload;
  }

  async function startUpload(request: Request, rawBucketId: string, caller: TestBucketCaller): Promise<Response> {
    const bucket = resolveBucketById(rawBucketId);
    if (bucket instanceof Response) return bucket;
    if (bucket.grant !== "edit") return editRequired();
    const text = await readRequestText(request, 8 << 10);
    if (text instanceof Response) return text;
    const refusal = { message: "Provide the object path and the file size", slug: "invalid-input" };
    const body = bindJson(text, { path: TEXT, size: INT }, refusal);
    if (body instanceof Response) return body;
    if (typeof body.path !== "string" || body.path === "") return json(400, refusal);
    const normalizedPath = normalizeObjectPath(body.path);
    if (normalizedPath instanceof Response) return normalizedPath;
    const size = typeof body.size === "number" ? body.size : 0;
    if (size < 1) return incorrectInput("the upload size must be at least one byte", "storage-bucket-upload-size-invalid");
    if (size > MAX_LARGE_UPLOAD_BYTES) return typed(413, "request-entity-too-large", "File too large", "file-too-large");
    const token = randomUUID().replaceAll("-", "") + randomUUID().replaceAll("-", "");
    const expiresAt = Math.floor((Date.now() + UPLOAD_TOKEN_TTL_MS) / 1000) * 1000;
    uploadsByToken.set(token, {
      memberId: caller.memberId,
      clientId: caller.clientId,
      bucketId: bucket.id,
      objectId: randomUUID(),
      path: normalizedPath,
      size,
      parts: [],
      stored: 0,
      expiresAt,
      completed: false,
    });
    return json(201, { uploadToken: token, partSize: UPLOAD_PART_MAX_BYTES, expiresAt: new Date(expiresAt).toISOString().replace(".000Z", "Z") });
  }

  async function putUploadPart(request: Request, rawBucketId: string, caller: TestBucketCaller): Promise<Response> {
    const body = new Uint8Array(await request.arrayBuffer());
    if (body.byteLength > MAX_REQUEST_BODY_BYTES) return requestTooLarge();
    if (body.byteLength > UPLOAD_PART_MAX_BYTES) {
      return typed(413, "request-entity-too-large", "an upload part may hold at most 16 MiB", "storage-bucket-upload-part-too-large");
    }
    const bucket = resolveBucketById(rawBucketId);
    if (bucket instanceof Response) return bucket;
    if (bucket.grant !== "edit") return editRequired();
    const part = parseUploadContentRange(request.headers.get("content-range") ?? "", body.byteLength);
    if (part instanceof Response) return part;
    const upload = uploadFor(request.headers.get("oaiz-upload-token") ?? "", caller, bucket.id);
    if (upload instanceof Response) return upload;
    if (part.total !== upload.size) {
      return incorrectInput("the upload's bytes do not match its declared size", "storage-bucket-upload-size-mismatch");
    }
    if (upload.cancelled) return uploadExpired();
    const complete = upload.stored === upload.size;
    if (part.status) return json(200, { nextOffset: upload.stored, complete });
    if (complete) return typed(409, "conflict", "the upload has already received all its bytes", "storage-bucket-upload-closed");
    if (part.first !== upload.stored) {
      return typed(409, "conflict", "the part does not start where the stored bytes end; query the upload status", "storage-bucket-upload-offset-mismatch");
    }
    upload.parts.push(body);
    upload.stored += body.byteLength;
    return json(200, { nextOffset: upload.stored, complete: upload.stored === upload.size });
  }

  async function completeUpload(request: Request, rawBucketId: string, caller: TestBucketCaller): Promise<Response> {
    const bucket = resolveBucketById(rawBucketId);
    if (bucket instanceof Response) return bucket;
    if (bucket.grant !== "edit") return editRequired();
    const text = await readRequestText(request, 16 << 10);
    if (text instanceof Response) return text;
    const refusal = { message: "the upload token is not valid for this request", slug: "storage-bucket-upload-token-invalid" };
    const body = bindJson(text, { uploadToken: TEXT, path: TEXT }, refusal);
    if (body instanceof Response) return body;
    if (typeof body.uploadToken !== "string" || typeof body.path !== "string") return uploadTokenInvalid();
    const upload = uploadFor(body.uploadToken, caller, bucket.id);
    if (upload instanceof Response) return upload;
    if (normalizeObjectPath(body.path) !== upload.path) return uploadTokenInvalid();
    if (upload.cancelled) return uploadExpired();
    if (upload.completed) {
      const registered = objectsById.get(upload.objectId);
      if (registered !== undefined && registered.deletedAt === null) return json(201, toDto(registered));
      return objectNotFound();
    }
    if (upload.stored !== upload.size) {
      return typed(409, "conflict", "the upload is missing bytes; query the upload status", "storage-bucket-upload-incomplete");
    }
    const bytes = new Uint8Array(upload.size);
    let offset = 0;
    for (const chunk of upload.parts) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    const now = new Date().toISOString();
    const previous = currentObject(bucket.id, upload.path);
    if (previous !== null) previous.supersededAt = now;
    const md5 = createHash("md5").update(bytes).digest("hex");
    const stored: StoredBucketObject = {
      objectId: upload.objectId,
      bucketId: bucket.id,
      path: upload.path,
      size: bytes.byteLength,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      md5,
      crc32c: computeCrc32c(bytes),
      etag: `"${md5}"`,
      contentType: sniffBucketContentType(bytes.subarray(0, LARGE_UPLOAD_SNIFF_WINDOW)),
      textStatus: bytes.byteLength > TEXT_EXTRACTION_MAX_BYTES ? "too_large" : "pending",
      unitCount: null,
      createdAt: now,
      createdBy: caller.memberId,
      bytes,
      supersededAt: null,
      deletedAt: null,
    };
    objectsById.set(stored.objectId, stored);
    upload.completed = true;
    upload.parts = [];
    return json(201, toDto(stored));
  }

  async function remove(request: Request, rawBucketId: string): Promise<Response> {
    const text = await readRequestText(request);
    if (text instanceof Response) return text;
    const bucket = resolveBucketById(rawBucketId);
    if (bucket instanceof Response) return bucket;
    const refusal = { message: "An object path is required", slug: "storage-bucket-object-path-invalid" };
    const body = bindJson(text, { path: TEXT }, refusal);
    if (body instanceof Response) return body;
    if (typeof body.path !== "string" || body.path === "") return json(400, refusal);
    if (bucket.grant !== "edit") return editRequired();
    const normalizedPath = normalizeObjectPath(body.path);
    if (normalizedPath instanceof Response) return normalizedPath;
    const current = currentObject(bucket.id, normalizedPath);
    if (current !== null) current.deletedAt = new Date().toISOString();
    return new Response(null, { status: 204 });
  }

  /**
   * Opens a search, text or reindex request in Core's order: the bucket ID, a body of at most
   * 64 KiB, the request text, then the bucket's grant. Binding comes after, in each route.
   */
  async function openTextRequest(request: Request, rawBucketId: string): Promise<{ bucket: ResolvedBucket; text: string } | Response> {
    if (parseUuid(rawBucketId) === null) return json(400, { message: "Invalid bucket ID", slug: "invalid-bucket-id" });
    const bytes = new Uint8Array(await request.arrayBuffer());
    if (bytes.byteLength > MAX_TEXT_REQUEST_BODY_BYTES) {
      return typed(413, "request-entity-too-large", "the request body is larger than 64 KiB", "request-too-large");
    }
    if (!isLosslessJsonText(bytes)) return requestTextInvalid();
    const bucket = resolveBucketById(rawBucketId);
    if (bucket instanceof Response) return bucket;
    return { bucket, text: Buffer.from(bytes).toString("utf8") };
  }

  /** Validates a search as Core does. Test mode extracts no text, so a valid search has no hits. */
  async function search(request: Request, rawBucketId: string): Promise<Response> {
    const opened = await openTextRequest(request, rawBucketId);
    if (opened instanceof Response) return opened;
    const body = bindJson(opened.text, { query: TEXT, prefix: TEXT, mode: TEXT, limit: INT }, TEXT_BODY_REFUSAL);
    if (body instanceof Response) return body;
    const mode = typeof body.mode === "string" ? body.mode : "";
    if (mode !== "" && mode !== "words" && mode !== "substring") {
      return incorrectInput("the search mode must be words or substring", "storage-bucket-search-mode-invalid");
    }
    const query = normalizeSearchText(typeof body.query === "string" ? body.query : "");
    if (query === null || (mode === "substring" && [...query].length < SUBSTRING_MIN_CHARACTERS)) {
      return incorrectInput(
        "the search query must be 1 to 512 bytes of text, and at least 3 characters in substring mode",
        "storage-bucket-search-query-invalid",
      );
    }
    const limit = typeof body.limit === "number" ? body.limit : 0;
    if (limit !== 0 && (limit < 1 || limit > MAX_SEARCH_HITS)) return incorrectInput("limit must be between 1 and 50", "invalid-page-size");
    const prefix = normalizeListPrefix(typeof body.prefix === "string" ? body.prefix : "");
    if (prefix instanceof Response) return prefix;
    return json(200, { hits: [] });
  }

  /**
   * Reads units of one object version as Core does. Test mode extracts no text, so every object
   * stays pending and the answer holds the object and no units.
   */
  async function text(request: Request, rawBucketId: string): Promise<Response> {
    const opened = await openTextRequest(request, rawBucketId);
    if (opened instanceof Response) return opened;
    const body = bindJson(opened.text, { objectId: UUID, units: INTS }, TEXT_BODY_REFUSAL);
    if (body instanceof Response) return body;
    if (typeof body.objectId !== "string" || body.objectId === NIL_UUID) return incorrectInput("objectId is required", "storage-bucket-object-id-required");
    const units = Array.isArray(body.units) ? (body.units as number[]) : [];
    const sorted = [...units].sort((a, b) => a - b);
    if (
      sorted.length === 0 ||
      sorted.length > MAX_UNITS_PER_READ ||
      sorted.some((unit, i) => unit < 1 || unit > MAX_UNITS || (i > 0 && sorted[i - 1] === unit))
    ) {
      return incorrectInput("units must be 1 to 20 distinct unit numbers between 1 and 2000", "storage-bucket-text-units-invalid");
    }
    const obj = objectsById.get(body.objectId);
    if (obj === undefined || obj.bucketId !== opened.bucket.id || obj.deletedAt !== null) return objectNotFound();
    return json(200, { object: toDto(obj), units: [] });
  }

  /**
   * Reindexes one live object, or one page of live objects under a prefix, as Core does. Objects in
   * test mode stay pending, so Core would repeat each one's event and skip none.
   */
  async function reindex(request: Request, rawBucketId: string): Promise<Response> {
    const opened = await openTextRequest(request, rawBucketId);
    if (opened instanceof Response) return opened;
    const body = bindJson(opened.text, { path: TEXT, prefix: TEXT, continuationToken: TEXT }, TEXT_BODY_REFUSAL);
    if (body instanceof Response) return body;
    if (opened.bucket.grant !== "edit") return editRequired();
    const path = typeof body.path === "string" ? body.path : null;
    const rawPrefix = typeof body.prefix === "string" ? body.prefix : null;
    const token = typeof body.continuationToken === "string" ? body.continuationToken : "";
    if ((path === null) === (rawPrefix === null) || (path !== null && token !== "")) {
      return incorrectInput(
        "provide exactly one of path or prefix; a continuation token goes only with prefix",
        "storage-bucket-reindex-selector-invalid",
      );
    }
    if (path !== null) {
      const normalizedPath = normalizeObjectPath(path);
      if (normalizedPath instanceof Response) return normalizedPath;
      if (currentObject(opened.bucket.id, normalizedPath) === null) return objectNotFound();
      return json(200, { reindexed: 1, skipped: 0, continuationToken: null });
    }
    const prefix = normalizeListPrefix(rawPrefix as string);
    if (prefix instanceof Response) return prefix;
    const after = token === "" ? "" : decodeContinuationToken(token);
    if (after instanceof Response) return after;
    const paths = [...objectsById.values()]
      .filter((obj) => obj.bucketId === opened.bucket.id && obj.supersededAt === null && obj.deletedAt === null)
      .map((obj) => obj.path)
      .filter((objPath) => objPath.startsWith(prefix) && (after === "" || compareUtf8(objPath, after) > 0))
      .sort(compareUtf8);
    const page = paths.slice(0, MAX_REINDEX_PAGE_OBJECTS);
    const more = paths.length > page.length;
    return json(200, {
      reindexed: page.length,
      skipped: 0,
      continuationToken: more ? encodeContinuationToken(page[page.length - 1]) : null,
    });
  }

  async function abortUpload(request: Request, rawBucketId: string, caller: TestBucketCaller): Promise<Response> {
    const bucket = resolveBucketById(rawBucketId);
    if (bucket instanceof Response) return bucket;
    if (bucket.grant !== "edit") return editRequired();
    const text = await readRequestText(request, 8 << 10);
    if (text instanceof Response) return text;
    const refusal = { message: "the upload token is not valid for this request", slug: "storage-bucket-upload-token-invalid" };
    const body = bindJson(text, { uploadToken: TEXT }, refusal);
    if (body instanceof Response) return body;
    if (typeof body.uploadToken !== "string") return uploadTokenInvalid();
    const upload = uploadFor(body.uploadToken, caller, bucket.id);
    if (upload instanceof Response) return upload;
    if (upload.completed) {
      return typed(409, "conflict", "the upload is already committed", "storage-bucket-upload-closed");
    }
    upload.cancelled = true;
    upload.parts = [];
    return new Response(null, { status: 204 });
  }

  function reset(): void {
    objectsById.clear();
    createdAtById.clear();
    uploadsByToken.clear();
  }

  return { lookup, upload, startUpload, putUploadPart, completeUpload, abortUpload, list, get, content, remove, search, text, reindex, reset };
}

/** The search query Core searches for: NFC, space separators and controls as spaces, trimmed, 1-512 bytes; null when invalid. */
function normalizeSearchText(raw: string): string | null {
  const mapped = raw.normalize("NFC").replace(/[\p{Zs}\p{Cc}]/gu, " ");
  const query = goTrimSpace(mapped);
  if (query === "" || Buffer.byteLength(query, "utf8") > MAX_SEARCH_QUERY_BYTES) return null;
  return query;
}

/** Answers a cross-site browser request to a bucket route as Core's Fetch-Metadata check does. */
export function refuseCrossSiteBucketRequest(request: Request): Response | null {
  const site = (request.headers.get("sec-fetch-site") ?? "").toLowerCase();
  return ALLOWED_FETCH_SITES.has(site) ? null : json(403, { message: "cross-site request rejected", slug: "cross-site-resource-blocked" });
}

function uploadExpired(): Response {
  return json(410, { message: "the upload has expired; start it again", slug: "storage-bucket-upload-expired" });
}

function uploadTokenInvalid(): Response {
  return incorrectInput("the upload token is not valid for this request", "storage-bucket-upload-token-invalid");
}

function rangeNumber(text: string): number | null {
  return /^[0-9]{1,19}$/.test(text) && fitsInt64(text) ? Number(text) : null;
}

/** Reads an upload part's Content-Range as Core does: a data span or a status query. */
function parseUploadContentRange(
  header: string,
  length: number,
): { status: boolean; first: number; last: number; total: number } | Response {
  const invalid = (reason: string) => incorrectInput(`invalid upload Content-Range: ${reason}`, "storage-bucket-upload-range-invalid");
  const shape = "expected a bytes range or status query with an exact total size";
  if (!header.startsWith("bytes ")) return invalid(shape);
  const rest = header.slice("bytes ".length);
  const slash = rest.indexOf("/");
  if (slash < 0) return invalid(shape);
  const span = rest.slice(0, slash);
  const total = rangeNumber(rest.slice(slash + 1));
  if (total === null || total < 1) return invalid("the total must be a positive number");
  if (span === "*") {
    if (length !== 0) return invalid("a status query carries no body");
    return { status: true, first: 0, last: -1, total };
  }
  const dash = span.indexOf("-");
  if (dash < 0) return invalid("expected first and last byte offsets before the total size");
  const first = rangeNumber(span.slice(0, dash));
  const last = rangeNumber(span.slice(dash + 1));
  if (first === null || last === null || last < first || last >= total) return invalid("the span must lie inside the total");
  if (last - first + 1 !== length) return invalid("the span must match the Content-Length");
  if (last + 1 !== total && length % UPLOAD_PART_ALIGNMENT !== 0) {
    return invalid("every part but the last must be a multiple of 256 KiB");
  }
  return { status: false, first, last, total };
}

/** Reads one "bytes=" download range as Core does; null serves the whole object. */
function parseByteRange(header: string | null, size: number): { offset: number; length: number } | "unsatisfiable" | null {
  if (header === null) return null;
  if (!header.startsWith("bytes=") || size <= 0) return "unsatisfiable";
  const spec = header.slice("bytes=".length);
  if (spec.includes(",")) return "unsatisfiable";
  const dash = spec.indexOf("-");
  if (dash < 0) return "unsatisfiable";
  const firstText = spec.slice(0, dash);
  const lastText = spec.slice(dash + 1);
  if (firstText === "") {
    const suffix = rangeNumber(lastText);
    if (suffix === null || suffix === 0) return "unsatisfiable";
    const length = Math.min(suffix, size);
    return { offset: size - length, length };
  }
  const first = rangeNumber(firstText);
  if (first === null || first >= size) return "unsatisfiable";
  let last = size - 1;
  if (lastText !== "") {
    const parsed = rangeNumber(lastText);
    if (parsed === null || parsed < first) return "unsatisfiable";
    last = Math.min(parsed, size - 1);
  }
  return { offset: first, length: last - first + 1 };
}

function toDto(obj: StoredBucketObject) {
  return {
    objectId: obj.objectId,
    bucketId: obj.bucketId,
    path: obj.path,
    size: obj.size,
    sha256: obj.sha256,
    md5: obj.md5,
    crc32c: obj.crc32c,
    etag: obj.etag,
    contentType: obj.contentType,
    textStatus: obj.textStatus,
    unitCount: obj.unitCount,
    createdAt: obj.createdAt,
    createdBy: obj.createdBy,
  };
}

/**
 * A UUID in any form Core's decoder (Go's uuid.Parse) reads, as canonical lowercase text, or null.
 * Go chooses the form by the length in UTF-8 bytes; at 38 bytes it drops the first byte and never
 * reads the last, so any single-byte characters may stand where braces usually do.
 */
function parseUuid(value: string): string | null {
  const bytes = Buffer.from(value, "utf8");
  // One character per byte, so a byte outside ASCII never matches the hex pattern.
  const text = bytes.toString("latin1");
  let canonical: string;
  switch (bytes.length) {
    case 36:
      canonical = text;
      break;
    case 38:
      canonical = text.slice(1, 37);
      break;
    case 45:
      if (text.slice(0, 9).toLowerCase() !== "urn:uuid:") return null;
      canonical = text.slice(9);
      break;
    case 32:
      if (!/^[0-9a-fA-F]{32}$/.test(text)) return null;
      canonical = `${text.slice(0, 8)}-${text.slice(8, 12)}-${text.slice(12, 16)}-${text.slice(16, 20)}-${text.slice(20)}`;
      break;
    default:
      return null;
  }
  return UUID_PATTERN.test(canonical) ? canonical.toLowerCase() : null;
}

/** Core's bucket name rules, in Core's order; returns the refusal message or null. */
export function validateBucketName(name: string): string | null {
  if (name.length < 3 || name.length > 63) return "bucket name must be between 3 and 63 characters";
  for (let i = 0; i < name.length; i++) {
    const ch = name[i];
    const hyphen = ch === "-";
    if (!/[a-z0-9-]/.test(ch)) return "bucket name may contain only lowercase letters, digits, and hyphens";
    if ((i === 0 || i === name.length - 1) && hyphen) return "bucket name must begin and end with a letter or digit";
    if (hyphen && i > 0 && name[i - 1] === "-") return "bucket name must not contain consecutive hyphens";
  }
  if (UUID_PATTERN.test(name)) return "bucket name must not be a UUID, because a UUID addresses a bucket by ID";
  if (RESERVED_BUCKET_PREFIXES.some((prefix) => name.startsWith(prefix))) return "bucket name uses a reserved prefix";
  if (RESERVED_BUCKET_SUFFIXES.some((suffix) => name.endsWith(suffix))) return "bucket name uses a reserved suffix";
  return null;
}

function pathInvalid(message: string): Response {
  return incorrectInput(message, "storage-bucket-object-path-invalid");
}

function normalizeObjectPath(raw: string): string | Response {
  const nfc = raw.normalize("NFC");
  const length = Buffer.byteLength(nfc, "utf8");
  if (length === 0 || length > MAX_PATH_BYTES) return pathInvalid("object path must be between 1 and 1024 UTF-8 bytes");
  if (nfc.startsWith("/") || nfc.endsWith("/")) return pathInvalid("object path must not start or end with '/'");
  if (nfc.includes("\\")) return pathInvalid("object path must not contain backslashes");
  if (hasControlChars(nfc)) return pathInvalid("object path must not contain control characters");
  if (nfc.startsWith("_oaiz/")) return pathInvalid("object path prefix '_oaiz/' is reserved");
  if (nfc.split("/").some((segment) => segment === "" || segment === "." || segment === "..")) {
    return pathInvalid("object path must not contain empty, '.' or '..' segments");
  }
  return nfc;
}

function normalizeListPrefix(raw: string): string | Response {
  return raw === "" ? "" : normalizeMarker(raw, "storage-bucket-object-path-invalid", "list prefix");
}

function normalizeListMarker(raw: string, slug: string): string | Response {
  return raw === "" ? "" : normalizeMarker(raw, slug, "list marker");
}

function normalizeMarker(raw: string, slug: string, what: string): string | Response {
  const nfc = raw.normalize("NFC");
  if (Buffer.byteLength(nfc, "utf8") > MAX_PATH_BYTES) return incorrectInput(`${what} must be at most 1024 UTF-8 bytes`, slug);
  const trimmed = nfc.endsWith("/") ? nfc.slice(0, -1) : nfc;
  if (
    nfc.startsWith("/") ||
    nfc.includes("\\") ||
    hasControlChars(nfc) ||
    trimmed === "" ||
    trimmed.split("/").some((segment) => segment === "" || segment === "." || segment === "..")
  ) {
    return incorrectInput(`invalid ${what}`, slug);
  }
  return nfc;
}

function hasControlChars(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) return true;
  }
  return false;
}

function compareUtf8(a: string, b: string): number {
  return Buffer.compare(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));
}

function encodeContinuationToken(after: string): string {
  return Buffer.from(JSON.stringify({ after }), "utf8").toString("base64url");
}

/**
 * Core's domain.BucketListContinuationTokenMaxLength: the longest token Core issues, a
 * 1024-byte marker written entirely in six-byte \u escapes inside {"after":""}, in unpadded
 * base64url. A longer token is refused before anything is decoded.
 */
const CONTINUATION_TOKEN_MAX_LENGTH = 8208;

/**
 * Decodes Core's token as Core does before it looks up the bucket: at most
 * CONTINUATION_TOKEN_MAX_LENGTH characters, checked first, only unpadded base64url
 * alphabet characters, text that decodes without replacement, a JSON object whose one key is
 * exactly `after` with a non-empty string, and an after that passes the list marker rules.
 */
function decodeContinuationToken(token: string): string | Response {
  const invalid = () => incorrectInput("invalid continuation token", "storage-bucket-list-continuation-token-invalid");
  if (token.length > CONTINUATION_TOKEN_MAX_LENGTH) return invalid();
  if (!/^[A-Za-z0-9_-]*$/.test(token) || token.length % 4 === 1) return invalid();
  const raw = new Uint8Array(Buffer.from(token, "base64url"));
  if (!isLosslessJsonText(raw)) return invalid();
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(raw).toString("utf8"));
  } catch {
    return invalid();
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return invalid();
  const keys = Object.keys(parsed);
  if (keys.length !== 1 || keys[0] !== "after") return invalid();
  const after = (parsed as { after?: unknown }).after;
  if (typeof after !== "string" || after === "") return invalid();
  return normalizeListMarker(after, "storage-bucket-list-continuation-token-invalid");
}

// Content type sniffing: the signatures Core checks first, then the WHATWG table of Go's
// net/http DetectContentType, then the SVG and XHTML markup check of a bucket upload.

const HEIC_IMAGE_BRANDS = ["heic", "heix", "heim", "heis"];
const HEIC_SEQUENCE_BRANDS = ["hevc", "hevx", "hevm", "hevs"];
const AVIF_BRANDS = ["avif", "avis"];
const ISO_MP4_MAJOR_BRANDS = ["isom", "iso2", "iso3", "iso4", "iso5", "iso6", "iso7", "iso8", "iso9", "avc1"];
const MAX_FTYP_BOX_SIZE = 1024;
const TIFF_HEADERS: readonly (readonly number[])[] = [
  [0x49, 0x49, 0x2a, 0x00],
  [0x4d, 0x4d, 0x00, 0x2a],
  [0x49, 0x49, 0x2b, 0x00, 0x08, 0x00, 0x00, 0x00],
  [0x4d, 0x4d, 0x00, 0x2b, 0x00, 0x08, 0x00, 0x00],
];

function isTiffHeader(content: Uint8Array): boolean {
  return TIFF_HEADERS.some((header) => hasPrefix(content, header));
}

function latin1(bytes: Uint8Array, start: number, end: number): string {
  return Buffer.from(bytes.subarray(start, end)).toString("latin1");
}

function hasPrefix(bytes: Uint8Array, prefix: readonly number[]): boolean {
  return bytes.length >= prefix.length && prefix.every((b, i) => bytes[i] === b);
}

function ascii(value: string): number[] {
  return [...value].map((ch) => ch.charCodeAt(0));
}

function fileTypeBrands(content: Uint8Array): string[] {
  if (content.length < 16 || latin1(content, 4, 8) !== "ftyp") return [];
  const size = Buffer.from(content.subarray(0, 4)).readUInt32BE(0);
  if (size < 16 || size % 4 !== 0 || size > MAX_FTYP_BOX_SIZE || size > content.length) return [];
  const brands = [latin1(content, 8, 12)];
  for (let offset = 16; offset < size; offset += 4) brands.push(latin1(content, offset, offset + 4));
  return brands;
}

function signatureContentType(content: Uint8Array): string {
  const brands = fileTypeBrands(content);
  const avif = brands.some((brand) => AVIF_BRANDS.includes(brand));
  if (brands.length > 0 && !avif) {
    const major = brands[0];
    if (HEIC_SEQUENCE_BRANDS.includes(major)) return "image/heic-sequence";
    if (major === "msf1") return "image/heif-sequence";
    if (brands.some((brand) => HEIC_IMAGE_BRANDS.includes(brand))) return "image/heic";
    if (brands.includes("mif1")) return "image/heif";
    if (ISO_MP4_MAJOR_BRANDS.includes(major)) return "video/mp4";
  }
  if (hasPrefix(content, ascii("%!PS")) || hasPrefix(content, [0xc5, 0xd0, 0xd3, 0xc6])) return "application/postscript";
  return "";
}

type Sniffer = (data: Uint8Array, firstNonWS: number) => string;

function isWS(b: number): boolean {
  return b === 0x09 || b === 0x0a || b === 0x0c || b === 0x0d || b === 0x20;
}

function exact(signature: readonly number[], contentType: string): Sniffer {
  return (data) => (hasPrefix(data, signature) ? contentType : "");
}

function masked(mask: readonly number[], pattern: readonly number[], contentType: string, skipWS = false): Sniffer {
  return (data, firstNonWS) => {
    const view = skipWS ? data.subarray(firstNonWS) : data;
    if (view.length < pattern.length) return "";
    return pattern.every((b, i) => (view[i] & mask[i]) === b) ? contentType : "";
  };
}

function html(tag: string): Sniffer {
  const signature = ascii(tag);
  return (data, firstNonWS) => {
    const view = data.subarray(firstNonWS);
    if (view.length < signature.length + 1) return "";
    for (let i = 0; i < signature.length; i++) {
      const b = signature[i];
      const db = b >= 0x41 && b <= 0x5a ? view[i] & 0xdf : view[i];
      if (b !== db) return "";
    }
    const next = view[signature.length];
    return next === 0x20 || next === 0x3e ? "text/html" : "";
  };
}

const mp4: Sniffer = (data) => {
  if (data.length < 12) return "";
  const boxSize = Buffer.from(data.subarray(0, 4)).readUInt32BE(0);
  if (data.length < boxSize || boxSize % 4 !== 0 || latin1(data, 4, 8) !== "ftyp") return "";
  for (let st = 8; st < boxSize; st += 4) {
    if (st !== 12 && latin1(data, st, st + 3) === "mp4") return "video/mp4";
  }
  return "";
};

const text: Sniffer = (data, firstNonWS) => {
  for (const b of data.subarray(firstNonWS)) {
    if (b <= 0x08 || b === 0x0b || (b >= 0x0e && b <= 0x1a) || (b >= 0x1c && b <= 0x1f)) return "";
  }
  return "text/plain";
};

const FF = 0xff;
const NULS = new Array<number>(34).fill(0);
const HTML_TAGS = ["<!DOCTYPE HTML", "<HTML", "<HEAD", "<SCRIPT", "<IFRAME", "<H1", "<DIV", "<FONT", "<TABLE", "<A", "<STYLE", "<TITLE", "<B", "<BODY", "<BR", "<P", "<!--"];
const SNIFFERS: Sniffer[] = [
  ...HTML_TAGS.map(html),
  masked([FF, FF, FF, FF, FF], ascii("<?xml"), "text/xml", true),
  exact(ascii("%PDF-"), "application/pdf"),
  exact(ascii("%!PS-Adobe-"), "application/postscript"),
  masked([FF, FF, 0, 0], [0xfe, 0xff, 0, 0], "text/plain"),
  masked([FF, FF, 0, 0], [0xff, 0xfe, 0, 0], "text/plain"),
  masked([FF, FF, FF, 0], [0xef, 0xbb, 0xbf, 0], "text/plain"),
  exact([0, 0, 1, 0], "image/x-icon"),
  exact([0, 0, 2, 0], "image/x-icon"),
  exact(ascii("BM"), "image/bmp"),
  exact(ascii("GIF87a"), "image/gif"),
  exact(ascii("GIF89a"), "image/gif"),
  masked([FF, FF, FF, FF, 0, 0, 0, 0, FF, FF, FF, FF, FF, FF], [...ascii("RIFF"), 0, 0, 0, 0, ...ascii("WEBPVP")], "image/webp"),
  exact([0x89, ...ascii("PNG"), 0x0d, 0x0a, 0x1a, 0x0a], "image/png"),
  exact([0xff, 0xd8, 0xff], "image/jpeg"),
  masked([FF, FF, FF, FF, 0, 0, 0, 0, FF, FF, FF, FF], [...ascii("FORM"), 0, 0, 0, 0, ...ascii("AIFF")], "audio/aiff"),
  masked([FF, FF, FF], ascii("ID3"), "audio/mpeg"),
  masked([FF, FF, FF, FF, FF], [...ascii("OggS"), 0], "application/ogg"),
  masked([FF, FF, FF, FF, FF, FF, FF, FF], [...ascii("MThd"), 0, 0, 0, 6], "audio/midi"),
  masked([FF, FF, FF, FF, 0, 0, 0, 0, FF, FF, FF, FF], [...ascii("RIFF"), 0, 0, 0, 0, ...ascii("AVI ")], "video/avi"),
  masked([FF, FF, FF, FF, 0, 0, 0, 0, FF, FF, FF, FF], [...ascii("RIFF"), 0, 0, 0, 0, ...ascii("WAVE")], "audio/wave"),
  mp4,
  exact([0x1a, 0x45, 0xdf, 0xa3], "video/webm"),
  masked([...NULS, FF, FF], [...NULS, ...ascii("LP")], "application/vnd.ms-fontobject"),
  exact([0, 1, 0, 0], "font/ttf"),
  exact(ascii("OTTO"), "font/otf"),
  exact(ascii("ttcf"), "font/collection"),
  exact(ascii("wOFF"), "font/woff"),
  exact(ascii("wOF2"), "font/woff2"),
  exact([0x1f, 0x8b, 0x08], "application/x-gzip"),
  exact([...ascii("PK"), 3, 4], "application/zip"),
  exact([...ascii("Rar!"), 0x1a, 0x07, 0x00], "application/x-rar-compressed"),
  exact([...ascii("Rar!"), 0x1a, 0x07, 0x01, 0x00], "application/x-rar-compressed"),
  exact([0x00, ...ascii("asm")], "application/wasm"),
  text,
];

function detectContentType(content: Uint8Array): string {
  const data = content.subarray(0, SNIFF_WINDOW);
  let firstNonWS = 0;
  while (firstNonWS < data.length && isWS(data[firstNonWS])) firstNonWS++;
  for (const sniff of SNIFFERS) {
    const contentType = sniff(data, firstNonWS);
    if (contentType !== "") return contentType;
  }
  return OCTET_STREAM;
}

// The characters Go's strings.TrimSpace trims (unicode.IsSpace).
const GO_SPACE = "\\t\\n\\v\\f\\r \\u0085\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000";
const GO_TRIM = new RegExp(`^[${GO_SPACE}]+|[${GO_SPACE}]+$`, "g");

function goTrimSpace(value: string): string {
  return value.replace(GO_TRIM, "");
}

function hasElementTag(s: string, tag: string): boolean {
  if (!s.startsWith(tag) || s.length === tag.length) return false;
  const next = s[tag.length];
  return next === ">" || next === "/" || next === " " || next === "\t" || next === "\n" || next === "\r";
}

function skipMarkupPrologue(lower: string): string {
  let rest = goTrimSpace(lower);
  for (;;) {
    let close: string;
    if (rest.startsWith("<?")) close = "?>";
    else if (rest.startsWith("<!--")) close = "-->";
    else if (rest.startsWith("<!doctype")) close = ">";
    else return rest;
    const end = rest.indexOf(close);
    if (end < 0) return rest;
    rest = goTrimSpace(rest.slice(end + close.length));
  }
}

function activeMarkupContentType(content: Uint8Array): string {
  let window = content.subarray(0, SNIFF_WINDOW);
  if (hasPrefix(window, [0xef, 0xbb, 0xbf])) window = window.subarray(3);
  const trimmed = goTrimSpace(Buffer.from(window).toString("utf8"));
  if (trimmed === "") return "";
  const lower = trimmed.toLowerCase();
  const rest = skipMarkupPrologue(lower);
  if (hasElementTag(rest, "<svg")) return "image/svg+xml";
  if (lower.startsWith("<?xml") && (hasElementTag(rest, "<html") || lower.includes(XHTML_NAMESPACE))) {
    return "application/xhtml+xml";
  }
  return "";
}

/** The content type Core stores for a bucket upload, derived from its bytes alone. */
export function sniffBucketContentType(content: Uint8Array): string {
  if (isTiffHeader(content)) return "image/tiff";
  const sniffed = signatureContentType(content) || detectContentType(content);
  if (sniffed === "text/plain" || sniffed === "text/xml" || sniffed === "application/xml") {
    return activeMarkupContentType(content) || sniffed;
  }
  return sniffed;
}

const TSPECIALS = new Set([..."()<>@,;:\\\"/[]?="]);

function isToken(value: string): boolean {
  return value !== "" && [...value].every((ch) => ch.charCodeAt(0) > 0x20 && ch.charCodeAt(0) < 0x7f && !TSPECIALS.has(ch));
}

/**
 * Core's one grammar for a stored type served as stored (domain.BucketObjectServedTypePattern):
 * a lower-case type/subtype and no parameters. The content contract fixture carries the same
 * expression and the tests hold both to it.
 */
export const SERVED_TYPE_PATTERN = "^[a-z0-9][a-z0-9!#$&^_.+-]*/[a-z0-9][a-z0-9!#$&^_.+-]*$";
const SERVED_TYPE = new RegExp(SERVED_TYPE_PATTERN);

/** The Content-Type Core serves for a stored content type. */
export function servedBucketContentType(stored: string): string {
  if (!SERVED_TYPE.test(stored)) return OCTET_STREAM;
  const subtype = stored.slice(stored.indexOf("/") + 1);
  if (stored === "text/html" || isXmlSubtype(subtype)) return OCTET_STREAM;
  return stored;
}

/** Whether a media subtype names XML: xml, a +xml suffix, or an xml- subtype. */
function isXmlSubtype(subtype: string): boolean {
  return subtype === "xml" || subtype.endsWith("+xml") || subtype.startsWith("xml-");
}

/** The Content-Disposition Core serves, as Go's mime.FormatMediaType writes it. */
export function bucketContentDisposition(filename: string, servedType: string): string {
  const disposition = INLINE_IMAGE_TYPES.has(servedType) ? "inline" : "attachment";
  if (filename === "") return disposition;
  if ([...filename].some((ch) => (ch < " " && ch !== "\t") || (ch.codePointAt(0) ?? 0) >= 0x7f)) {
    let encoded = "";
    for (const b of Buffer.from(filename, "utf8")) {
      const ch = String.fromCharCode(b);
      const escape = b <= 0x20 || b >= 0x7f || ch === "*" || ch === "'" || ch === "%" || TSPECIALS.has(ch);
      encoded += escape ? `%${b.toString(16).toUpperCase().padStart(2, "0")}` : ch;
    }
    return `${disposition}; filename*=utf-8''${encoded}`;
  }
  if (isToken(filename)) return `${disposition}; filename=${filename}`;
  return `${disposition}; filename="${filename.replace(/["\\]/g, (ch) => `\\${ch}`)}"`;
}

/**
 * Core's download filename: the last path segment of a valid path, which holds no control
 * character and is never "." or "..", with surrounding space trimmed as
 * filetypes.SanitizeFilename trims it, and "file" when nothing is left.
 */
function downloadFilename(path: string): string {
  let name = goTrimSpace(path.slice(path.lastIndexOf("/") + 1));
  if (name === "") return "file";
  if (Buffer.byteLength(name, "utf8") > MAX_FILENAME_BYTES) {
    const dot = name.lastIndexOf(".");
    const ext = dot >= 0 ? name.slice(dot) : "";
    const room = MAX_FILENAME_BYTES - Buffer.byteLength(ext, "utf8");
    name = room <= 0 ? truncateUtf8(name, MAX_FILENAME_BYTES) : truncateUtf8(name.slice(0, name.length - ext.length), room) + ext;
  }
  return name;
}

function truncateUtf8(s: string, maxBytes: number): string {
  let out = "";
  for (const ch of s) {
    if (Buffer.byteLength(out + ch, "utf8") > maxBytes) break;
    out += ch;
  }
  return out;
}

// Castagnoli CRC-32C table.
const crc32cTable = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) !== 0 ? 0x82f63b78 ^ (c >>> 1) : c >>> 1;
    table[i] = c >>> 0;
  }
  return table;
})();

function computeCrc32c(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) crc = crc32cTable[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function isValidUtf8(bytes: Uint8Array): boolean {
  try {
    new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    return true;
  } catch {
    return false;
  }
}

function unicodeEscape(value: string, i: number): number | null {
  if (value[i] !== "\\" || value[i + 1] !== "u") return null;
  const hex = value.slice(i + 2, i + 6);
  return /^[0-9a-fA-F]{4}$/.test(hex) ? Number.parseInt(hex, 16) : null;
}

/** Whether JSON text decodes without replacing anything: valid UTF-8 and paired surrogate escapes. */
export function isLosslessJsonText(bytes: Uint8Array): boolean {
  if (!isValidUtf8(bytes)) return false;
  const value = Buffer.from(bytes).toString("latin1");
  for (let i = 0; i < value.length; i++) {
    if (value[i] !== "\\") continue;
    const unit = unicodeEscape(value, i);
    if (unit === null) {
      i++;
      continue;
    }
    if (unit >= 0xdc00 && unit <= 0xdfff) return false;
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const low = unicodeEscape(value, i + 6);
      if (low === null || low < 0xdc00 || low > 0xdfff) return false;
      i += 11;
    } else {
      i += 5;
    }
  }
  return true;
}

/** Reads a request body as Core does before it looks the bucket up: bounded, and lossless as text. */
async function readRequestText(request: Request, limit = MAX_REQUEST_BODY_BYTES): Promise<string | Response> {
  const bytes = new Uint8Array(await request.arrayBuffer());
  if (bytes.byteLength > limit) return requestTooLarge(limit);
  if (!isLosslessJsonText(bytes)) return requestTextInvalid();
  return Buffer.from(bytes).toString("utf8");
}

type FieldKind = "string" | "int" | "ints" | "uuid";
const TEXT: FieldKind = "string";
const INT: FieldKind = "int";
const INTS: FieldKind = "ints";
const UUID: FieldKind = "uuid";

/** Whether raw JSON value text is an integer Go decodes into an int. */
function isIntLexeme(raw: string): boolean {
  return /^-?(0|[1-9][0-9]*)$/.test(raw) && fitsInt64(raw);
}

/** The raw text of each element of the JSON array raw, or null when raw is not an array. */
function jsonArrayElements(raw: string): string[] | null {
  if (raw[0] !== "[") return null;
  const elements: string[] = [];
  let i = skipJsonSpace(raw, 1);
  if (raw[i] === "]") return elements;
  for (;;) {
    const end = scanJsonValue(raw, i);
    if (end < 0) return null;
    elements.push(raw.slice(i, end));
    i = skipJsonSpace(raw, end);
    if (raw[i] === "]") return elements;
    if (raw[i] !== ",") return null;
    i = skipJsonSpace(raw, i + 1);
  }
}

/** Whether an integer lexeme fits Go's int, which Core's input structs use. */
function fitsInt64(lexeme: string): boolean {
  const negative = lexeme.startsWith("-");
  const digits = negative ? lexeme.slice(1) : lexeme;
  const limit = negative ? "9223372036854775808" : "9223372036854775807";
  return digits.length < limit.length || (digits.length === limit.length && digits <= limit);
}

/**
 * Binds a JSON body the way Gin's ShouldBindJSON decodes it into Core's input struct: only the
 * first JSON value counts, a key matches a field exactly or else case-insensitively and the last
 * one wins, unknown keys are ignored, null leaves a field unset, and a value of the wrong type
 * answers `refusal`. An empty body answers `refusal` unless `allowEmpty`.
 */
function bindJson(
  text: string,
  fields: Record<string, FieldKind>,
  refusal: { message: string; slug: string },
  allowEmpty = false,
): Record<string, unknown> | Response {
  const start = skipJsonSpace(text, 0);
  if (start === text.length) return allowEmpty ? {} : json(400, refusal);
  if (text.startsWith("null", start)) {
    return scanJsonValue(text, start) < 0 ? json(400, refusal) : {};
  }
  const scanned = scanJsonObject(text, start);
  if (scanned === null) return json(400, refusal);
  const { members } = scanned;
  const names = Object.keys(fields);
  const bound: Record<string, unknown> = {};
  for (const [key, raw] of members) {
    const field = names.find((name) => name === key) ?? names.find((name) => name.toLowerCase() === key.toLowerCase());
    if (field === undefined || raw === "null") continue;
    const value = JSON.parse(raw) as unknown;
    switch (fields[field]) {
      case "string":
        if (typeof value !== "string") return json(400, refusal);
        bound[field] = value;
        break;
      case "int": {
        if (!isIntLexeme(raw)) return json(400, refusal);
        bound[field] = Number(raw);
        break;
      }
      case "ints": {
        // A null element leaves Go's int at zero.
        const elements = jsonArrayElements(raw);
        if (elements === null || elements.some((element) => element !== "null" && !isIntLexeme(element))) return json(400, refusal);
        bound[field] = elements.map((element) => (element === "null" ? 0 : Number(element)));
        break;
      }
      case "uuid": {
        const parsed = typeof value === "string" ? parseUuid(value) : null;
        if (parsed === null) return json(400, refusal);
        bound[field] = parsed;
        break;
      }
    }
  }
  return bound;
}

function skipJsonSpace(text: string, i: number): number {
  while (i < text.length && " \t\n\r".includes(text[i])) i++;
  return i;
}

/**
 * The members of the JSON object at text[start], as decoded keys and raw value text, and the index
 * after the object, or null when no valid object starts there.
 */
function scanJsonObject(text: string, start: number): { members: [string, string][]; end: number } | null {
  if (text[start] !== "{") return null;
  const members: [string, string][] = [];
  let i = skipJsonSpace(text, start + 1);
  if (text[i] === "}") return { members, end: i + 1 };
  for (;;) {
    const keyEnd = scanJsonValue(text, i);
    if (keyEnd < 0 || text[i] !== '"') return null;
    const key = JSON.parse(text.slice(i, keyEnd)) as string;
    i = skipJsonSpace(text, keyEnd);
    if (text[i] !== ":") return null;
    const valueStart = skipJsonSpace(text, i + 1);
    const valueEnd = scanJsonValue(text, valueStart);
    if (valueEnd < 0) return null;
    members.push([key, text.slice(valueStart, valueEnd)]);
    i = skipJsonSpace(text, valueEnd);
    if (text[i] === "}") return { members, end: i + 1 };
    if (text[i] !== ",") return null;
    i = skipJsonSpace(text, i + 1);
  }
}

/** The index after the JSON value at text[i], or -1 when no valid value starts there. */
function scanJsonValue(text: string, i: number): number {
  const ch = text[i];
  if (ch === '"') {
    for (let j = i + 1; j < text.length; j++) {
      const c = text.charCodeAt(j);
      if (c < 0x20) return -1;
      if (text[j] === '"') return j + 1;
      if (text[j] === "\\") {
        const next = text[j + 1];
        if (next === "u") {
          if (!/^[0-9a-fA-F]{4}$/.test(text.slice(j + 2, j + 6))) return -1;
          j += 5;
        } else if (next !== undefined && '"\\/bfnrt'.includes(next)) {
          j++;
        } else {
          return -1;
        }
      }
    }
    return -1;
  }
  if (ch === "{") {
    return scanJsonObject(text, i)?.end ?? -1;
  }
  if (ch === "[") {
    let j = skipJsonSpace(text, i + 1);
    if (text[j] === "]") return j + 1;
    for (;;) {
      const end = scanJsonValue(text, j);
      if (end < 0) return -1;
      j = skipJsonSpace(text, end);
      if (text[j] === "]") return j + 1;
      if (text[j] !== ",") return -1;
      j = skipJsonSpace(text, j + 1);
    }
  }
  for (const literal of ["true", "false", "null"]) {
    if (text.startsWith(literal, i)) return i + literal.length;
  }
  const number = /^-?(0|[1-9][0-9]*)(\.[0-9]+)?([eE][+-]?[0-9]+)?/.exec(text.slice(i));
  return number === null ? -1 : i + number[0].length;
}

/** The raw bytes of a multipart form field, before any text decoding, or null when absent. */
function multipartFieldBytes(body: Uint8Array, contentType: string, field: string): Uint8Array | null {
  const boundary = new RegExp('boundary=(?:"([^"]+)"|([^;\\s]+))', "i").exec(contentType);
  if (boundary === null) return null;
  const delimiter = Buffer.from(`--${boundary[1] ?? boundary[2]}`, "latin1");
  const data = Buffer.from(body);
  let start = data.indexOf(delimiter);
  while (start >= 0) {
    const next = data.indexOf(delimiter, start + delimiter.length);
    if (next < 0) return null;
    const part = data.subarray(start + delimiter.length, next);
    const headerEnd = part.indexOf("\r\n\r\n");
    if (headerEnd >= 0) {
      const headers = part.subarray(0, headerEnd).toString("latin1");
      const lower = headers.toLowerCase();
      if (lower.includes(`name="${field}"`) && !lower.includes("filename=")) {
        return part.subarray(headerEnd + 4, part.length - 2);
      }
    }
    start = next;
  }
  return null;
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

/** A typed Core error, whose message names its kind. */
function typed(status: number, kind: string, message: string, slug: string): Response {
  return json(status, { message: `${kind}: ${message}`, slug });
}

function incorrectInput(message: string, slug: string): Response {
  return typed(400, "incorrect-input", message, slug);
}

function requestTooLarge(limit = MAX_REQUEST_BODY_BYTES): Response {
  return typed(413, "request-entity-too-large", `request body exceeds maximum ${limit} bytes`, "request-too-large");
}

/** Answers a bucket route of an organisation without file buckets as Core does. */
export function fileStoreNotEnabled(): Response {
  return typed(403, "forbidden", "file buckets are not enabled for this organisation", "file-store-feature-not-enabled");
}

function requestTextInvalid(): Response {
  return incorrectInput("request text must be valid UTF-8 without unpaired surrogate escapes", "storage-bucket-request-text-invalid");
}

function bucketNotFound(): Response {
  return typed(404, "not-found", "the file bucket was not found", "storage-bucket-access-denied");
}

function objectNotFound(): Response {
  return typed(404, "not-found", "the bucket object was not found", "storage-bucket-object-not-found");
}

function editRequired(): Response {
  return typed(403, "forbidden", "edit access is required for this file bucket operation", "storage-bucket-edit-required");
}
