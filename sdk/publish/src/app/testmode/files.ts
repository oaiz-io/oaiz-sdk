import { createHash, randomUUID } from "node:crypto";

const MAX_UPLOAD_BYTES = 30 * 1024 * 1024;
const MULTIPART_OVERHEAD_BYTES = 1024 * 1024;
const MAX_EVENT_FILES = 50;
const TEST_ORG_UUID = "7e570000-0000-4000-8000-000000000001";

interface StoredFile {
  fileId: string;
  filename: string;
  contentType: string;
  size: number;
  sha256: string;
  uploadedBy: string;
  uploadedByAppUuid: string;
  createdAt: string;
  bytes: Uint8Array<ArrayBuffer>;
}

export interface TestFileStore {
  upload(request: Request, memberId: string, clientId: string): Promise<Response>;
  getMetadata(fileId: string, memberId: string, clientId: string): Response;
  getContent(fileId: string, memberId: string, clientId: string): Response;
  publishEvent(request: Request, memberId: string, clientId: string): Promise<Response>;
  reset(): void;
}

/**
 * In-memory file store for one test server. Enforces the 30 MiB upload limit, per-reference file
 * rows (each upload gets its own ID and filename), same-app caller-owned reads, and the 50-file /
 * own-upload publish checks. Does not sniff or reject MIME types.
 */
export function createTestFileStore(): TestFileStore {
  const byId = new Map<string, StoredFile>();

  function findOwned(fileId: string, memberId: string, clientId: string): StoredFile | undefined {
    const stored = byId.get(fileId.toLowerCase());
    if (
      stored === undefined ||
      stored.uploadedBy.toLowerCase() !== memberId.toLowerCase() ||
      stored.uploadedByAppUuid.toLowerCase() !== clientId.toLowerCase()
    ) {
      return undefined;
    }
    return stored;
  }

  return {
    async upload(request, memberId, clientId) {
      const contentLength = Number(request.headers.get("content-length"));
      if (Number.isFinite(contentLength) && contentLength > MAX_UPLOAD_BYTES + MULTIPART_OVERHEAD_BYTES) {
        return json(413, { message: "File too large", slug: "file-too-large" });
      }
      let form: FormData;
      try {
        form = await request.formData();
      } catch {
        return json(400, { message: "Failed to parse multipart form", slug: "invalid-input" });
      }
      const part = form.get("file");
      if (!(part instanceof Blob)) {
        return json(400, { message: "Failed to get file from form: file is required", slug: "invalid-input" });
      }
      if (part.size > MAX_UPLOAD_BYTES) {
        return json(413, { message: "File too large", slug: "file-too-large" });
      }
      const buffer = await part.arrayBuffer();
      if (buffer.byteLength > MAX_UPLOAD_BYTES) {
        return json(413, { message: "File too large", slug: "file-too-large" });
      }
      const bytes = new Uint8Array(buffer);
      const sha256 = createHash("sha256").update(bytes).digest("hex");

      const rawName = (part as { name?: unknown }).name;
      const filename = typeof rawName === "string" && rawName.length > 0 ? rawName : "file";
      const contentType = part.type || "application/octet-stream";
      const fileId = randomUUID();
      const stored: StoredFile = {
        fileId,
        filename,
        contentType,
        size: bytes.byteLength,
        sha256,
        uploadedBy: memberId,
        uploadedByAppUuid: clientId,
        createdAt: new Date().toISOString(),
        bytes,
      };
      byId.set(fileId.toLowerCase(), stored);
      return json(200, {
        fileId: stored.fileId,
        filename: stored.filename,
        contentType: stored.contentType,
        size: stored.size,
        message: "File uploaded successfully",
      });
    },

    getMetadata(fileId, memberId, clientId) {
      const stored = findOwned(fileId, memberId, clientId);
      if (stored === undefined) {
        return json(404, { message: "File not found", slug: "file-not-found" });
      }
      return json(200, {
        id: stored.fileId,
        filename: stored.filename,
        contentType: stored.contentType,
        size: stored.size,
        sha256: stored.sha256,
        organisationUuid: TEST_ORG_UUID,
        uploadedBy: stored.uploadedBy,
        uploadedByAppUuid: stored.uploadedByAppUuid,
        createdAt: stored.createdAt,
      });
    },

    getContent(fileId, memberId, clientId) {
      const stored = findOwned(fileId, memberId, clientId);
      if (stored === undefined) {
        return json(404, { message: "File not found", slug: "file-not-found" });
      }
      return new Response(stored.bytes.slice(), {
        status: 200,
        headers: {
          "content-type": stored.contentType,
          "content-length": String(stored.size),
          "cache-control": "private, no-store",
          "x-content-type-options": "nosniff",
        },
      });
    },

    async publishEvent(request, memberId, clientId) {
      let body: unknown;
      try {
        body = JSON.parse(await request.text()) as unknown;
      } catch {
        return json(400, { message: "Invalid JSON input", slug: "invalid-input" });
      }
      if (typeof body !== "object" || body === null || Array.isArray(body)) {
        return json(400, { message: "Invalid JSON input", slug: "invalid-input" });
      }
      const files = (body as { files?: unknown }).files;
      if (files !== undefined && files !== null) {
        if (!Array.isArray(files)) {
          return json(400, { message: "Invalid JSON input", slug: "invalid-input" });
        }
        if (files.length > MAX_EVENT_FILES) {
          return json(400, {
            message: `An event may carry at most ${MAX_EVENT_FILES} files`,
            slug: "too-many-files",
          });
        }
        const unattachable: string[] = [];
        const seen = new Set<string>();
        for (const item of files) {
          const fileId =
            typeof item === "object" && item !== null && typeof (item as { fileId?: unknown }).fileId === "string"
              ? (item as { fileId: string }).fileId
              : "";
          if (fileId === "") {
            return json(400, { message: "Invalid JSON input", slug: "invalid-input" });
          }
          if (findOwned(fileId, memberId, clientId) === undefined) {
            const key = fileId.toLowerCase();
            if (!seen.has(key)) {
              seen.add(key);
              unattachable.push(fileId);
            }
          }
        }
        if (unattachable.length > 0) {
          return json(422, {
            message: "One or more files cannot be attached",
            slug: "file-not-attachable",
            uuids: unattachable,
          });
        }
      }
      return json(201, { uuid: randomUUID(), message: "Event published" });
    },

    reset() {
      byId.clear();
    },
  };
}

function json(status: number, body: object): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}
