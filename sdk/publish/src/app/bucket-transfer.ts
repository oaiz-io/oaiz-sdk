import type { DtoGetStorageBucketObjectInput } from "../models";
import { isRenewableAuthSlug } from "./auth";
import type { OaizFilesTransportOptions, OaizFileUploadOptions } from "./event-files";
import { sendRaw, sendRawUpload, type RawUploadResponse } from "./raw-request";
import { failure, failureFrom, failureFromBody, type OaizResponse } from "./response";

/** Files up to this size upload in one request; larger files upload in parts. */
export const BUCKET_SINGLE_UPLOAD_MAX_BYTES = 30 * 1024 * 1024;
/** The largest file a bucket accepts. */
export const BUCKET_UPLOAD_MAX_BYTES = 2 * 1024 * 1024 * 1024;
/** Objects download in ranges of this size, staying below the 32 MiB HTTP/1.1 response limit including headers. */
export const BUCKET_DOWNLOAD_RANGE_BYTES = 16 * 1024 * 1024;

const MAX_ATTEMPTS_PER_OFFSET = 5;
const MAX_COMPLETE_ATTEMPTS = 4;
const ABORT_TIMEOUT_MS = 2000;
const RETRY_DELAYS_MS = [1000, 2000, 4000, 8000];

export type BucketUploadAbortOutcome = "cancelled" | "committed";

export interface OaizBucketUploadOptions extends OaizFileUploadOptions {
  /** Called when the client selects the resumable protocol, before its first request. */
  onResumableUpload?: () => void;
}

/** @internal */
export interface BucketTransferContext {
  url: string;
  bucketId: string;
  headers: () => Record<string, string>;
  transport: OaizFilesTransportOptions;
  /** Waits between attempts; tests replace it. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new Error("Upload aborted"));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new Error("Upload aborted"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

function slugOf(body: unknown): string {
  if (typeof body === "object" && body !== null && typeof (body as { slug?: unknown }).slug === "string") {
    return (body as { slug: string }).slug;
  }
  return "";
}

function refusal(response: RawUploadResponse): OaizResponse<never> {
  return failureFromBody(response.status, response.statusText || `HTTP ${response.status}`, parseJson(response.body));
}

async function readRaw(response: Response): Promise<RawUploadResponse> {
  return { status: response.status, statusText: response.statusText, body: await response.text() };
}

type PartsOutcome =
  | { kind: "stored" }
  | { kind: "closed" }
  | { kind: "expired" }
  | { kind: "failed"; response: OaizResponse<never>; preserveUpload?: true };

function preCommitRefusal(status: number, slug: string): boolean {
  switch (status) {
    case 400: return slug === "storage-bucket-upload-token-invalid" || slug === "storage-bucket-upload-size-mismatch" || slug === "empty-file-content";
    case 403: return slug === "file-store-feature-not-enabled" || slug === "storage-bucket-edit-required";
    case 404: return slug === "storage-bucket-access-denied";
    case 409: return slug === "storage-bucket-upload-incomplete";
    case 413:
      switch (slug) {
        case "file-too-large":
        case "request-too-large":
        case "storage-bucket-quota-exceeded":
        case "storage-organisation-file-quota-exceeded":
        case "storage-bucket-object-limit-exceeded":
          return true;
        default:
          return false;
      }
    case 415: return slug === "file-type-not-allowed";
    default: return false;
  }
}

function unconfirmedCompletion(message = "The upload may have been committed. Check the destination object before retrying."): OaizResponse<never> {
  return failure(0, {
    code: "storage-bucket-upload-completion-unconfirmed",
    message,
    hints: [],
  });
}

export async function abortBucketUpload(
  ctx: BucketTransferContext,
  uploadToken: string,
  signal?: AbortSignal,
): Promise<OaizResponse<BucketUploadAbortOutcome>> {
  try {
    const response = await readRaw(
      await sendRaw(
        ctx.url,
        { operation: "abortStorageBucketUpload", params: { bucketId: ctx.bucketId } },
        {
          headers: ctx.headers(),
          body: { uploadToken },
          signal,
          credentials: ctx.transport.withCredentials ? "include" : undefined,
        },
        ctx.transport.send,
      ),
    );
    if (response.status === 204) return { data: "cancelled", error: null, count: null, status: 204 };
    if (response.status === 409 && slugOf(parseJson(response.body)) === "storage-bucket-upload-closed") {
      return { data: "committed", error: null, count: null, status: 409 };
    }
    return refusal(response);
  } catch (cause) {
    return failureFrom(cause);
  }
}

/**
 * Uploads `file` in parts: start, parts from the offset the server holds, complete. A part that
 * fails, or answers that it does not start where the stored bytes end, is followed by a status
 * query and continues from the stored offset. An expired upload starts once more from the
 * beginning. Completion retries use the same token. Never throws.
 */
export async function uploadBucketFileInParts<T>(
  ctx: BucketTransferContext,
  path: string,
  file: Blob,
  options: OaizBucketUploadOptions | undefined,
  parseObject: (value: unknown) => T | undefined,
): Promise<OaizResponse<T>> {
  if (file.size > BUCKET_UPLOAD_MAX_BYTES) {
    return failure(413, { message: "File too large", code: "file-too-large", hints: [] });
  }
  const sleep = ctx.sleep ?? defaultSleep;
  let pendingToken: string | undefined;
  let reported = 0;
  const report = (loaded: number) => {
    if (loaded > reported) {
      reported = loaded;
      options?.onProgress?.({ loaded, total: file.size });
    }
  };

  const complete = async (token: string, signal?: AbortSignal) => readRaw(await sendRaw(
    ctx.url,
    { operation: "completeStorageBucketUpload", params: { bucketId: ctx.bucketId } },
    {
      headers: ctx.headers(),
      body: { uploadToken: token, path },
      signal,
      credentials: ctx.transport.withCredentials ? "include" : undefined,
    },
    ctx.transport.send,
  ));

  const completed = (response: RawUploadResponse): OaizResponse<T> | undefined => {
    if (response.status !== 201) return;
    const data = parseObject(parseJson(response.body));
    if (data === undefined) return;
    report(file.size);
    return { data, error: null, count: null, status: 201 };
  };

  const release = async (token: string): Promise<OaizResponse<T> | undefined> => {
    const outcome = await abortBucketUpload(ctx, token, AbortSignal.timeout(ABORT_TIMEOUT_MS));
    if (outcome.data !== "committed") return;

    // Read back the committed version by its original token. The live path may now name another version.
    const response = await complete(token, AbortSignal.timeout(ABORT_TIMEOUT_MS)).catch(() => undefined);
    const confirmed = response && completed(response);
    return confirmed ?? failure(409, {
      code: "storage-bucket-upload-already-committed",
      message: "The upload was committed. Check the destination object.",
      hints: [],
    });
  };

  const run = async (): Promise<OaizResponse<T>> => {
    options?.onResumableUpload?.();
    for (let attempt = 0; attempt < 2; attempt++) {
      if (pendingToken !== undefined) {
        const token = pendingToken;
        pendingToken = undefined;
        const confirmed = await release(token);
        if (confirmed) return confirmed;
      }
      let started: OaizResponse<string>;
      try {
        started = await startUpload(ctx, path, file.size, options?.signal);
      } catch (cause) {
        if (attempt === 0 && !options?.signal?.aborted) continue;
        return failureFrom(cause);
      }
      if (started.error !== null) {
        if (attempt === 0 && started.status >= 500) continue;
        return started;
      }
      const token = started.data;
      pendingToken = token;

      let parts = await sendParts(ctx, token, file, 0, options?.signal, report, sleep);
      if (parts.kind === "expired") continue;
      if (parts.kind === "failed") {
        if (parts.preserveUpload) pendingToken = undefined;
        return parts.response;
      }

      let restart = false;
      // A closed upload may already have registered its object.
      let unconfirmed = parts.kind === "closed";
      if (unconfirmed) pendingToken = undefined;
      for (let completeAttempt = 0; completeAttempt < MAX_COMPLETE_ATTEMPTS; completeAttempt++) {
        const response = await complete(token, options?.signal).catch(() => undefined);
        if (response?.status === 201) {
          pendingToken = undefined;
          return completed(response) ?? unconfirmedCompletion();
        }
        const slug = response === undefined ? "" : slugOf(parseJson(response.body));
        if (!unconfirmed && response?.status === 410 && slug === "storage-bucket-upload-expired") {
          pendingToken = undefined;
          restart = true;
          break;
        }
        if (!unconfirmed && response !== undefined && preCommitRefusal(response.status, slug)) {
          if (slug !== "storage-bucket-upload-incomplete") return refusal(response);
          const status = await queryStatus(ctx, token, file.size, options?.signal);
          if (status.kind !== "offset") return status.kind === "expired" ? failure(410, { message: "The upload expired.", code: "storage-bucket-upload-expired", hints: [] }) : status.response;
          parts = await sendParts(ctx, token, file, status.offset, options?.signal, report, sleep);
          if (parts.kind === "expired") {
            restart = true;
            break;
          }
          if (parts.kind === "failed") {
            if (parts.preserveUpload) pendingToken = undefined;
            return parts.response;
          }
          if (parts.kind === "closed") {
            unconfirmed = true;
            pendingToken = undefined;
          }
          if (completeAttempt === MAX_COMPLETE_ATTEMPTS - 1) return unconfirmed ? unconfirmedCompletion() : refusal(response);
          continue;
        }
        pendingToken = undefined;
        unconfirmed = true;
        const retryable = response === undefined || response.status >= 500 || response.status === 408 ||
          (response.status === 409 && slug === "storage-bucket-upload-complete-in-progress");
        if (options?.signal?.aborted || !retryable || completeAttempt === MAX_COMPLETE_ATTEMPTS - 1) return unconfirmedCompletion();
        const waited = await sleep(RETRY_DELAYS_MS[completeAttempt], options?.signal).then(() => true, () => false);
        if (!waited) return unconfirmedCompletion();
      }
      if (!restart) break;
    }
    return failure(410, { message: "The upload could not be completed; start it again.", code: "storage-bucket-upload-expired", hints: [] });
  };

  const result = await run().catch(failureFrom);
  if (pendingToken === undefined) return result;
  return (await release(pendingToken).catch(failureFrom)) ?? result;
}

async function startUpload(
  ctx: BucketTransferContext,
  path: string,
  size: number,
  signal: AbortSignal | undefined,
): Promise<OaizResponse<string>> {
  const response = await readRaw(
    await sendRaw(
      ctx.url,
      { operation: "startStorageBucketUpload", params: { bucketId: ctx.bucketId } },
      {
        headers: ctx.headers(),
        body: { path, size },
        signal,
        credentials: ctx.transport.withCredentials ? "include" : undefined,
      },
      ctx.transport.send,
    ),
  );
  if (response.status !== 201) return refusal(response);
  const parsed = parseJson(response.body) as { uploadToken?: unknown } | undefined;
  if (typeof parsed?.uploadToken !== "string") {
    return failure(0, { message: "Unexpected upload response.", code: "", hints: [] });
  }
  return { data: parsed.uploadToken, error: null, count: null, status: 201 };
}

function uploadOffset(value: unknown, size: number): number | undefined {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0 || value > size) return undefined;
  return value;
}

type StatusOutcome = { kind: "offset"; offset: number } | { kind: "expired" } | { kind: "failed"; response: OaizResponse<never> };

async function queryStatus(
  ctx: BucketTransferContext,
  token: string,
  size: number,
  signal: AbortSignal | undefined,
): Promise<StatusOutcome> {
  let response: RawUploadResponse;
  try {
    response = await readRaw(
      await sendRaw(
        ctx.url,
        { operation: "putStorageBucketUploadPart", params: { bucketId: ctx.bucketId } },
        {
          headers: { ...ctx.headers(), "Content-Range": ["bytes *", size].join("/"), "Oaiz-Upload-Token": token },
          signal,
          credentials: ctx.transport.withCredentials ? "include" : undefined,
        },
        ctx.transport.send,
      ),
    );
  } catch (cause) {
    if (signal?.aborted) throw cause;
    return { kind: "failed", response: failureFrom(cause) };
  }
  if (response.status === 410) return { kind: "expired" };
  if (response.status !== 200) return { kind: "failed", response: refusal(response) };
  const parsed = parseJson(response.body) as { nextOffset?: unknown } | undefined;
  const offset = uploadOffset(parsed?.nextOffset, size);
  if (offset === undefined) {
    return { kind: "failed", response: failure(0, { message: "Unexpected upload response.", code: "", hints: [] }) };
  }
  return { kind: "offset", offset };
}

async function checkClosedUpload(
  ctx: BucketTransferContext,
  token: string,
  size: number,
  signal: AbortSignal | undefined,
  sleep: (ms: number, signal?: AbortSignal) => Promise<void>,
): Promise<PartsOutcome> {
  for (let attempt = 0; attempt < MAX_ATTEMPTS_PER_OFFSET; attempt++) {
    const status = await queryStatus(ctx, token, size, signal).catch(() => undefined);
    if (status?.kind === "expired") return status;
    if (status?.kind === "offset" && status.offset === size) return { kind: "closed" };
    if (attempt === MAX_ATTEMPTS_PER_OFFSET - 1 || signal?.aborted) break;
    const waited = await sleep(RETRY_DELAYS_MS[attempt], signal).then(() => true, () => false);
    if (!waited) break;
  }
  return {
    kind: "failed",
    preserveUpload: true,
    response: unconfirmedCompletion("OAIZ reported the upload closed but could not confirm the stored byte count. Check the destination object before retrying."),
  };
}

async function sendParts(
  ctx: BucketTransferContext,
  token: string,
  file: Blob,
  from: number,
  signal: AbortSignal | undefined,
  report: (loaded: number) => void,
  sleep: (ms: number, signal?: AbortSignal) => Promise<void>,
): Promise<PartsOutcome> {
  const partSize = 16 * 1024 * 1024;
  let offset = from;
  let attempts = 0;
  while (offset < file.size) {
    const end = Math.min(offset + partSize, file.size);
    const first = offset;
    let response: RawUploadResponse | undefined;
    try {
      response = await sendRawUpload(
        ctx.url,
        { operation: "putStorageBucketUploadPart", params: { bucketId: ctx.bucketId } },
        {
          headers: { ...ctx.headers(), "Content-Range": [`bytes ${first}-${end - 1}`, file.size].join("/"), "Oaiz-Upload-Token": token },
          body: file.slice(first, end),
          signal,
          onProgress: (progress) => report(first + progress.loaded),
          withCredentials: ctx.transport.withCredentials,
          keepAuthorization: ctx.transport.keepAuthorization,
          renew: ctx.transport.renew,
          send: ctx.transport.send,
        },
      );
    } catch (cause) {
      if (signal?.aborted) throw cause;
    }
    if (response?.status === 200) {
      const parsed = parseJson(response.body) as { nextOffset?: unknown } | undefined;
      const next = uploadOffset(parsed?.nextOffset, file.size);
      if (next === undefined || next < offset) {
        return { kind: "failed", response: failure(0, { message: "Unexpected upload response.", code: "", hints: [] }) };
      }
      if (next > offset) {
        offset = next;
        attempts = 0;
        report(offset);
        continue;
      }
      response = undefined;
    }
    if (response?.status === 410) return { kind: "expired" };
    const slug = response === undefined ? "" : slugOf(parseJson(response.body));
    if (response?.status === 409 && slug === "storage-bucket-upload-closed") {
      return checkClosedUpload(ctx, token, file.size, signal, sleep);
    }
    const retryable = response === undefined || response.status >= 500 || slug === "storage-bucket-upload-offset-mismatch";
    if (response !== undefined && !retryable) return { kind: "failed", response: refusal(response) };
    attempts++;
    if (attempts >= MAX_ATTEMPTS_PER_OFFSET) {
      return {
        kind: "failed",
        response: response === undefined ? failure(0, { message: "Upload failed.", code: "", hints: [] }) : refusal(response),
      };
    }
    if (slug !== "storage-bucket-upload-offset-mismatch") {
      await sleep(RETRY_DELAYS_MS[Math.min(attempts - 1, RETRY_DELAYS_MS.length - 1)], signal);
    }
    const status = await queryStatus(ctx, token, file.size, signal);
    if (status.kind === "expired") return { kind: "expired" };
    if (status.kind === "offset" && status.offset > offset) {
      offset = status.offset;
      attempts = 0;
      report(offset);
    }
  }
  return { kind: "stored" };
}

/**
 * Downloads one object in ranges, pinned to the version the first range served: a path's later
 * ranges read the `objectId` it resolves to, and a change of ETag between them starts again.
 * Never throws.
 */
export async function downloadBucketObjectInRanges(
  ctx: BucketTransferContext,
  selector: DtoGetStorageBucketObjectInput,
  resolveObjectId: (path: string) => Promise<OaizResponse<{ objectId: string; etag: string }>>,
  signal: AbortSignal | undefined,
): Promise<OaizResponse<Blob>> {
  try {
    const first = await fetchRange(ctx, selector, 0, signal);
    if (first.error !== null) return first;
    const { total, etag, contentType } = first.data;
    const parts: ArrayBuffer[] = [first.data.bytes];
    let received = first.data.bytes.byteLength;
    if (received < total) {
      let pinned = selector;
      if (!selector.objectId && selector.path) {
        const resolved = await resolveObjectId(selector.path);
        if (resolved.error !== null) return resolved;
        if (resolved.data.etag !== etag) {
          return failure(409, { message: "The object changed while it downloaded; download it again.", code: "storage-bucket-object-changed", hints: [] });
        }
        pinned = { objectId: resolved.data.objectId };
      }
      while (received < total) {
        const next = await fetchRange(ctx, pinned, received, signal);
        if (next.error !== null) return next;
        if (next.data.total !== total || next.data.etag !== etag || next.data.contentType !== contentType) {
          return failure(409, { message: "The object changed while it downloaded; download it again.", code: "storage-bucket-object-changed", hints: [] });
        }
        parts.push(next.data.bytes);
        received += next.data.bytes.byteLength;
      }
    }
    return { data: new Blob(parts, { type: contentType }), error: null, count: null, status: 200 };
  } catch (cause) {
    return failureFrom(cause);
  }
}

interface RangeChunk {
  bytes: ArrayBuffer;
  total: number;
  etag: string;
  contentType: string;
}

async function fetchRange(
  ctx: BucketTransferContext,
  selector: DtoGetStorageBucketObjectInput,
  offset: number,
  signal: AbortSignal | undefined,
): Promise<OaizResponse<RangeChunk>> {
  const sendOnce = () =>
    sendRaw(
      ctx.url,
      { operation: "getStorageBucketObjectContent", params: { bucketId: ctx.bucketId } },
      {
        headers: { ...ctx.headers(), Range: `bytes=${offset}-${offset + BUCKET_DOWNLOAD_RANGE_BYTES - 1}` },
        body: selector,
        signal,
        credentials: ctx.transport.withCredentials ? "include" : undefined,
      },
      ctx.transport.send,
    );
  let response = await sendOnce();
  if (response.status === 401 && ctx.transport.renew) {
    const refused = await response.json().catch(() => undefined);
    if (!isRenewableAuthSlug(slugOf(refused)) || !(await ctx.transport.renew())) {
      return failureFromBody(401, response.statusText || "HTTP 401", refused);
    }
    response = await sendOnce();
  }
  if (response.status !== 206 && response.status !== 200) {
    const refused = await response.json().catch(() => undefined);
    return failureFromBody(response.status, response.statusText || `HTTP ${response.status}`, refused);
  }
  const bytes = await response.arrayBuffer();
  const contentType = response.headers.get("content-type") ?? "application/octet-stream";
  const etag = response.headers.get("etag") ?? "";
  const unexpected = () => failure(0, { message: "Unexpected download response.", code: "", hints: [] });
  if (response.status === 200) {
    if (offset !== 0) return unexpected();
    return { data: { bytes, total: bytes.byteLength, etag, contentType }, error: null, count: null, status: 200 };
  }
  const match = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(response.headers.get("content-range") ?? "");
  if (match === null || Number(match[1]) !== offset) return unexpected();
  const last = Number(match[2]);
  const total = Number(match[3]);
  if (!Number.isSafeInteger(total) || last >= total || last < offset || last - offset + 1 !== bytes.byteLength) {
    return unexpected();
  }
  return { data: { bytes, total, etag, contentType }, error: null, count: null, status: 206 };
}
