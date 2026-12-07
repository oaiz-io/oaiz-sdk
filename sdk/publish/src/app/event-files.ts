import type { Client, GetQueryFileParams } from "../client";
import type { CommandUploadFileResponse } from "../models";
import { sendRaw, sendRawUpload, type RawRequest, type RawTransport } from "./raw-request";
import { failure, failureFrom, failureFromBody, type OaizResponse } from "./response";

/** Metadata of a file uploaded for use in a run or event. */
export interface OaizUploadedFile {
  fileId: string;
  name: string;
  contentType: string;
  size: number;
}

/** Upload progress reported while sending a file. */
export interface OaizUploadProgress {
  loaded: number;
  total: number;
}

/** Options for uploading a file. */
export interface OaizFileUploadOptions {
  /** Override the filename sent in the multipart upload; defaults to `file.name` when present or `"file"`. */
  name?: string;
  /** Called with transfer progress in a browser environment. */
  onProgress?: (progress: OaizUploadProgress) => void;
  /** Aborts an in-flight upload; the returned promise resolves with `status: 0`. */
  signal?: AbortSignal;
}

/**
 * Identifies a file to read or download, optionally scoped to the run execution or event that
 * carries it. Provide at most one of `executionUuid` and `eventUuid`; omit both to read your own
 * upload.
 */
export type OaizFileRef =
  | { fileId: string; executionUuid?: string; eventUuid?: never }
  | { fileId: string; eventUuid?: string; executionUuid?: never };

/** Options for reading or downloading a file. */
export interface OaizFileReadOptions {
  signal?: AbortSignal;
}

/** File reference for `download`, with an optional filename override. */
export type OaizFileDownloadRef = OaizFileRef & { name?: string };

/** @internal */
export interface OaizFilesTransportOptions {
  send?: RawTransport;
  withCredentials?: boolean;
  renew?: () => Promise<boolean>;
  keepAuthorization?: boolean;
}

// Types a new tab may render. The tab shows a blob: URL, which runs in the app
// origin, so text formats (including HTML, XML and SVG markup) open as plain
// text and unknown types download instead.
const INLINE_OPEN_TYPES = new Set([
  "application/pdf",
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
]);
const INLINE_OPEN_MEDIA_PREFIXES = ["audio/", "video/"];
const MIME_ESSENCE = /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/;
const MIME_CHARSET_PARAM = /^charset=[a-z0-9._-]+$/;

/**
 * The blob type to open a file with in a new tab: the allowed essence plus any
 * charset parameter. Null when the file downloads instead.
 */
export function inlineOpenType(contentType: string): string | null {
  const [essencePart = "", ...params] = contentType.toLowerCase().split(";");
  const essence = essencePart.trim();
  if (!MIME_ESSENCE.test(essence)) return null;
  const charset = params
    .map((param) => param.trim())
    .find((param) => MIME_CHARSET_PARAM.test(param));
  if (isTextFormat(essence)) {
    return `text/plain;${charset ?? "charset=utf-8"}`;
  }
  const allowed =
    INLINE_OPEN_TYPES.has(essence) ||
    INLINE_OPEN_MEDIA_PREFIXES.some((prefix) => essence.startsWith(prefix));
  if (!allowed) return null;
  return charset ? `${essence};${charset}` : essence;
}

function isTextFormat(essence: string): boolean {
  return (
    essence.startsWith("text/") ||
    essence === "application/json" ||
    essence === "application/xml" ||
    essence.endsWith("+json") ||
    essence.endsWith("+xml")
  );
}

/** Uploads, reads and downloads run files with this client's credential. Never throws. */
export class OaizEventFiles {
  private readonly send: RawTransport | undefined;
  private readonly transport: OaizFilesTransportOptions;

  /** @internal */
  constructor(
    private readonly client: Client,
    private readonly url: string,
    private readonly headers: () => Record<string, string>,
    transport: OaizFilesTransportOptions = {},
  ) {
    this.send = transport.send;
    this.transport = {
      send: transport.send,
      withCredentials: transport.withCredentials ?? false,
      renew: transport.renew,
    };
  }

  /**
   * Uploads one file (at most 30 MiB) and returns its reference for `events.publish` or
   * `runs.start`. Never throws.
   */
  async upload(file: Blob, options?: OaizFileUploadOptions): Promise<OaizResponse<OaizUploadedFile>> {
    const response = await uploadMultipart<unknown>(
      this.url,
      { operation: "uploadQueryFile", params: {} },
      file,
      this.headers(),
      this.transport,
      options,
    );
    if (response.error !== null) return response;
    const uploaded = parseUploadedFileObject(response.data);
    if (uploaded === undefined) {
      return failure(0, { message: "Unexpected upload response.", code: "", hints: [] });
    }
    return {
      data: uploaded,
      error: null,
      count: null,
      status: response.status,
    };
  }

  /**
   * Reads one file's bytes into a `Blob` typed for safe handling in the app origin: safe inline
   * media keep their type, text and markup become `text/plain`, and other types become
   * `application/octet-stream`. Never throws.
   */
  async blob(ref: OaizFileRef, options?: OaizFileReadOptions): Promise<OaizResponse<Blob>> {
    const parent = readParentParams(ref);
    if (parent.error !== null) return parent.error;
    try {
      const query = new URLSearchParams();
      if (parent.executionUuid !== undefined) query.set("executionUuid", parent.executionUuid);
      if (parent.eventUuid !== undefined) query.set("eventUuid", parent.eventUuid);
      const response = await sendRaw(
        this.url,
        { operation: "getQueryFileContent", params: { fileId: ref.fileId }, query },
        { headers: this.headers(), signal: options?.signal },
        this.send,
      );
      if (!response.ok) {
        const refusal = await response.json().catch(() => undefined);
        return failureFromBody(response.status, response.statusText || `HTTP ${response.status}`, refusal);
      }
      const contentType = response.headers.get("content-type") ?? "";
      const safeType = inlineOpenType(contentType) ?? "application/octet-stream";
      const bytes = await response.arrayBuffer();
      return { data: new Blob([bytes], { type: safeType }), error: null, count: null, status: response.status };
    } catch (cause) {
      return failureFrom(cause);
    }
  }

  /**
   * Downloads one file in a browser by reading its `Blob`, clicking a temporary `<a download>`
   * element on a `blob:` URL, and revoking the URL immediately afterward. Outside a DOM, resolves
   * with error code `download-unavailable`. Never throws.
   */
  async download(ref: OaizFileDownloadRef, options?: OaizFileReadOptions): Promise<OaizResponse<null>> {
    const dom = browserDownloadContext();
    if (dom === null) return downloadUnavailable();

    const content = await this.blob(ref, options);
    if (content.error !== null) return content;

    let filename = ref.name;
    if (!filename) {
      const parent = readParentParams(ref);
      if (parent.error !== null) return parent.error;
      const params: GetQueryFileParams | undefined =
        parent.executionUuid !== undefined || parent.eventUuid !== undefined
          ? { executionUuid: parent.executionUuid, eventUuid: parent.eventUuid }
          : undefined;
      try {
        const metadata = await this.client.getQueryFile(ref.fileId, params, { signal: options?.signal });
        filename = metadata.filename || ref.fileId;
      } catch (cause) {
        return failureFrom(cause);
      }
    }

    if (options?.signal?.aborted) {
      return failureFrom(options.signal.reason ?? new Error("Download aborted"));
    }

    return triggerBlobDownload(dom, content.data, filename, content.status);
  }
}

/** @internal */
export interface BrowserDownloadContext {
  document: Document;
  urlApi: typeof URL;
}

/** @internal */
export function browserDownloadContext(): BrowserDownloadContext | null {
  const doc = (globalThis as { document?: Document }).document;
  const urlApi = globalThis.URL;
  if (
    doc === undefined ||
    typeof doc.createElement !== "function" ||
    typeof urlApi?.createObjectURL !== "function" ||
    typeof urlApi?.revokeObjectURL !== "function"
  ) {
    return null;
  }
  return { document: doc, urlApi };
}

/** @internal */
export function downloadUnavailable(): OaizResponse<never> {
  return failure(0, {
    message: "Downloading a file needs a browser document.",
    code: "download-unavailable",
    hints: [],
  });
}

/** @internal */
export function triggerBlobDownload(
  dom: BrowserDownloadContext,
  blob: Blob,
  filename: string,
  status: number,
): OaizResponse<null> {
  try {
    const objectUrl = dom.urlApi.createObjectURL(blob);
    try {
      const link = dom.document.createElement("a");
      link.href = objectUrl;
      link.download = filename;
      link.rel = "noopener";
      if (dom.document.body && typeof dom.document.body.appendChild === "function") {
        link.style.display = "none";
        dom.document.body.appendChild(link);
        try {
          link.click();
        } finally {
          link.remove();
        }
      } else {
        link.click();
      }
    } finally {
      dom.urlApi.revokeObjectURL(objectUrl);
    }
    return { data: null, error: null, count: null, status };
  } catch (cause) {
    return failureFrom(cause);
  }
}

/**
 * Uploads one multipart `file` part through `sendRawUpload` and decodes its JSON response.
 * @internal
 */
export async function uploadMultipart<T>(
  url: string,
  request: RawRequest,
  file: Blob,
  headers: Record<string, string>,
  transport: OaizFilesTransportOptions,
  options?: OaizFileUploadOptions,
): Promise<OaizResponse<T>> {
  try {
    const form = new FormData();
    form.append("file", file, uploadFilename(file, options?.name));
    const response = await sendRawUpload(url, request, {
      headers,
      body: form,
      signal: options?.signal,
      onProgress: options?.onProgress,
      withCredentials: transport.withCredentials,
      renew: transport.renew,
      send: transport.send,
    });
    if (response.status < 200 || response.status >= 300) {
      return failureFromBody(
        response.status,
        response.statusText || `HTTP ${response.status}`,
        parseJsonSafe(response.body),
      );
    }
    const parsed = parseJsonSafe(response.body);
    if (parsed === undefined) {
      return failure(0, { message: "Unexpected upload response.", code: "", hints: [] });
    }
    return { data: parsed as T, error: null, count: null, status: response.status };
  } catch (cause) {
    return failureFrom(cause);
  }
}

function uploadFilename(file: Blob, override?: string): string {
  if (override) return override;
  const candidate = (file as { name?: unknown }).name;
  if (typeof candidate === "string" && candidate.length > 0) return candidate;
  return "file";
}

function readParentParams(
  ref: OaizFileRef,
): { executionUuid?: string; eventUuid?: string; error: null } | { error: OaizResponse<never> } {
  const { executionUuid, eventUuid } = ref as { executionUuid?: string; eventUuid?: string };
  if (executionUuid !== undefined && eventUuid !== undefined) {
    return {
      error: failure(0, {
        message: "Provide at most one of executionUuid and eventUuid.",
        code: "file-parent-ambiguous",
        hints: [],
      }),
    };
  }
  return { executionUuid, eventUuid, error: null };
}

function parseUploadedFileObject(parsed: unknown): OaizUploadedFile | undefined {
  if (typeof parsed !== "object" || parsed === null) return undefined;
  const candidate = parsed as Partial<CommandUploadFileResponse>;
  if (
    typeof candidate.fileId !== "string" ||
    candidate.fileId.length === 0 ||
    typeof candidate.filename !== "string" ||
    typeof candidate.contentType !== "string" ||
    typeof candidate.size !== "number" ||
    !Number.isFinite(candidate.size) ||
    candidate.size < 0
  ) {
    return undefined;
  }
  return {
    fileId: candidate.fileId,
    name: candidate.filename,
    contentType: candidate.contentType,
    size: candidate.size,
  };
}

function parseJsonSafe(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}
