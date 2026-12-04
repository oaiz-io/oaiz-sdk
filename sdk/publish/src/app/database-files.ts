import type { Client } from "../client";
import type { DtoStorageDatabaseFile } from "../models";
import {
  browserDownloadContext,
  downloadUnavailable,
  inlineOpenType,
  triggerBlobDownload,
  uploadMultipart,
  type OaizFileReadOptions,
  type OaizFilesTransportOptions,
  type OaizFileUploadOptions,
} from "./event-files";
import { sendRaw } from "./raw-request";
import { failure, failureFrom, failureFromBody, type OaizResponse } from "./response";

/** Metadata and short-lived read URL of a file stored on a managed database row. */
export interface OaizFile {
  id: string;
  name: string;
  contentType: string;
  size: number;
  readUrl: string;
}

/** Value accepted when writing an `oaiz_file` column: a file ID string or an object carrying `id`. */
export type OaizFileInput = string | { id: string };

/** Options for downloading a database file in a browser. */
export interface OaizDatabaseFileDownloadOptions extends OaizFileReadOptions {
  /** Override the downloaded filename; defaults to the file's `name` or `id`. */
  name?: string;
}

/** A database file cell, a partial reference with `id`, or a file ID string passed to `download`. */
export type OaizDatabaseFileDownloadTarget =
  | OaizFile
  | { id: string; name?: string; readUrl?: string }
  | string;

const APP_API_PREFIX = "/__oaiz/api";
const CONTENT_PATH = /^\/storage\/databases\/([^/]+)\/files\/([^/]+)\/content$/;

/**
 * Uploads, refreshes and downloads files stored on rows of one managed database. Never throws.
 */
export class OaizDatabaseFiles {
  private readonly database: () => string;
  private readonly transport: OaizFilesTransportOptions;

  /** @internal */
  constructor(
    private readonly client: Client,
    database: string | (() => string),
    private readonly url: string,
    private readonly headers: () => Record<string, string>,
    transport: OaizFilesTransportOptions = {},
  ) {
    this.database = typeof database === "function" ? database : () => database;
    this.transport = {
      send: transport.send,
      withCredentials: transport.withCredentials ?? false,
      renew: transport.renew,
    };
  }

  /**
   * Uploads one file (at most 30 MiB) to the selected database as an unattached upload owned by the
   * caller. Save the returned `OaizFile` (or its `id`) onto a row in an `oaiz_file` column. Never throws.
   */
  async upload(file: Blob, options?: OaizFileUploadOptions): Promise<OaizResponse<OaizFile>> {
    let databaseId: string;
    try {
      databaseId = this.database();
    } catch (cause) {
      return failureFrom(cause);
    }
    const response = await uploadMultipart<unknown>(
      this.url,
      { operation: "uploadStorageDatabaseFile", params: { id: databaseId } },
      file,
      this.headers(),
      this.transport,
      options,
    );
    if (response.error !== null) return response;
    const uploaded = parseDatabaseFileObject(response.data);
    if (uploaded === undefined) {
      return failure(0, { message: "Unexpected upload response.", code: "", hints: [] });
    }
    return {
      data: this.mapFile(uploaded),
      error: null,
      count: null,
      status: response.status,
    };
  }

  /**
   * Reads metadata and a fresh caller-bound `readUrl` for a file visible to the caller under the
   * database's row policies. Answers 404 (`FileNotAvailableError`) when the file does not exist or
   * is hidden. Never throws.
   */
  async get(id: string, options?: OaizFileReadOptions): Promise<OaizResponse<OaizFile>> {
    try {
      const databaseId = this.database();
      const file = await this.client.getStorageDatabaseFile(id, databaseId, { signal: options?.signal });
      const parsed = parseDatabaseFileObject(file);
      if (parsed === undefined) {
        return failure(0, { message: "Unexpected file response.", code: "", hints: [] });
      }
      return { data: this.mapFile(parsed), error: null, count: null, status: 200 };
    } catch (cause) {
      return failureFrom(cause);
    }
  }

  /**
   * Downloads one database file in a browser by reading its bytes through `readUrl`, clicking a
   * temporary `<a download>` element on a `blob:` URL, and revoking the URL immediately afterward.
   * Outside a DOM, resolves with error code `download-unavailable`. Never throws.
   */
  async download(
    file: OaizDatabaseFileDownloadTarget,
    options?: OaizDatabaseFileDownloadOptions,
  ): Promise<OaizResponse<null>> {
    const dom = browserDownloadContext();
    if (dom === null) return downloadUnavailable();
    if (options?.signal?.aborted) {
      return failureFrom(options.signal.reason ?? new Error("Download aborted"));
    }

    let readUrl: string;
    let filename: string;
    if (typeof file === "string") {
      const metadata = await this.get(file, { signal: options?.signal });
      if (metadata.error !== null) return metadata;
      readUrl = metadata.data.readUrl;
      filename = options?.name || metadata.data.name || metadata.data.id;
    } else if (!file.readUrl) {
      const metadata = await this.get(file.id, { signal: options?.signal });
      if (metadata.error !== null) return metadata;
      readUrl = metadata.data.readUrl;
      filename = options?.name || file.name || metadata.data.name || metadata.data.id;
    } else {
      try {
        this.database();
      } catch (cause) {
        return failureFrom(cause);
      }
      readUrl = file.readUrl;
      filename = options?.name || file.name || file.id;
    }

    const parsed = parseDatabaseFileReadUrl(this.url, readUrl);
    if (parsed === null) {
      return failure(0, {
        message: "File readUrl does not belong to this OAIZ client.",
        code: "file-read-url-invalid",
        hints: [],
      });
    }

    try {
      const response = await sendRaw(
        this.url,
        {
          operation: "getStorageDatabaseFileContent",
          params: { id: parsed.id, fileId: parsed.fileId },
          query: parsed.query,
        },
        { headers: this.headers(), signal: options?.signal },
        this.transport.send,
      );
      if (!response.ok) {
        const refusal = await response.json().catch(() => undefined);
        return failureFromBody(response.status, response.statusText || `HTTP ${response.status}`, refusal);
      }
      const contentType = response.headers.get("content-type") ?? "";
      const safeType = inlineOpenType(contentType) ?? "application/octet-stream";
      const bytes = await response.arrayBuffer();
      if (options?.signal?.aborted) {
        return failureFrom(options.signal.reason ?? new Error("Download aborted"));
      }
      return triggerBlobDownload(dom, new Blob([bytes], { type: safeType }), filename || "file", response.status);
    } catch (cause) {
      return failureFrom(cause);
    }
  }

  private mapFile(file: DtoStorageDatabaseFile): OaizFile {
    return {
      id: file.fileId,
      name: file.filename,
      contentType: file.contentType,
      size: file.size,
      readUrl: this.resolveReadUrl(file.readUrl),
    };
  }

  /** Prefixes root-relative read URLs with the API base URL in key mode; leaves app-host URLs root-relative. */
  private resolveReadUrl(readUrl: string): string {
    if (this.transport.withCredentials) return readUrl;
    if (!readUrl.startsWith("/") || readUrl.startsWith("//")) return readUrl;
    const base = this.url.replace(/\/+$/, "");
    return base === "" ? readUrl : `${base}${readUrl}`;
  }
}

function parseDatabaseFileReadUrl(
  baseUrl: string,
  readUrl: string,
): { id: string; fileId: string; query?: URLSearchParams } | null {
  const normalizedBase = baseUrl.replace(/\/+$/, "");
  let relative: string;
  if (normalizedBase !== "" && readUrl.startsWith(`${normalizedBase}/`)) {
    relative = readUrl.slice(normalizedBase.length);
  } else if (
    readUrl.startsWith(`${APP_API_PREFIX}/`) &&
    (normalizedBase === APP_API_PREFIX || normalizedBase.endsWith(APP_API_PREFIX))
  ) {
    relative = readUrl.slice(APP_API_PREFIX.length);
  } else if (readUrl.startsWith("/") && !readUrl.startsWith("//")) {
    relative = readUrl;
  } else {
    return null;
  }
  const hashIndex = relative.indexOf("#");
  const withoutHash = hashIndex >= 0 ? relative.slice(0, hashIndex) : relative;
  const queryIndex = withoutHash.indexOf("?");
  const pathname = queryIndex >= 0 ? withoutHash.slice(0, queryIndex) : withoutHash;
  const search = queryIndex >= 0 ? withoutHash.slice(queryIndex + 1) : "";
  const match = CONTENT_PATH.exec(pathname);
  if (!match) return null;
  let id: string;
  let fileId: string;
  try {
    id = decodeURIComponent(match[1]);
    fileId = decodeURIComponent(match[2]);
  } catch {
    return null;
  }
  if (!isSafePathSegment(id) || !isSafePathSegment(fileId)) return null;
  const query = search !== "" ? new URLSearchParams(search) : undefined;
  return { id, fileId, query };
}

function isSafePathSegment(segment: string): boolean {
  return (
    segment.length > 0 &&
    segment !== "." &&
    segment !== ".." &&
    !segment.includes("/") &&
    !segment.includes("\\") &&
    !/[\u0000-\u001f\u007f]/.test(segment)
  );
}

function parseDatabaseFileObject(parsed: unknown): DtoStorageDatabaseFile | undefined {
  if (typeof parsed !== "object" || parsed === null) return undefined;
  const candidate = parsed as Partial<DtoStorageDatabaseFile>;
  if (
    typeof candidate.fileId !== "string" ||
    candidate.fileId.length === 0 ||
    typeof candidate.filename !== "string" ||
    typeof candidate.contentType !== "string" ||
    typeof candidate.size !== "number" ||
    !Number.isFinite(candidate.size) ||
    candidate.size < 0 ||
    typeof candidate.readUrl !== "string" ||
    candidate.readUrl.length === 0
  ) {
    return undefined;
  }
  return {
    fileId: candidate.fileId,
    filename: candidate.filename,
    contentType: candidate.contentType,
    size: candidate.size,
    readUrl: candidate.readUrl,
  };
}
