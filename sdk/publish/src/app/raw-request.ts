import { isRenewableAuthSlug } from "./auth";

/**
 * The operations the app client sends directly instead of through the generated client: streams,
 * whose body the generated client buffers, a keepalive request, file uploads and upload parts that
 * report progress through XHR, and file content that stays a Blob.
 */
export const rawOperations = {
  createWorkflowRunStream: { method: "POST", path: "/ingest/workflows/{workflowUuid}/runs/stream" },
  streamActionExecutionEvents: { method: "GET", path: "/ingest/action/log/{uuid}/events" },
  followOaizChatThread: { method: "GET", path: "/ingest/oaiz-chat/{connectionId}/threads/{threadId}/events" },
  createAppChatMessage: { method: "POST", path: "/internalagents/chat/apps/{appUuid}/messages" },
  createAppChatApproval: {
    method: "POST",
    path: "/internalagents/chat/apps/{appUuid}/sessions/{sessionId}/approvals/{toolCallId}",
  },
  deleteAppLiveVoiceSession: { method: "DELETE", path: "/internalagents/chat/apps/{appUuid}/voice/sessions/{id}" },
  uploadQueryFile: { method: "POST", path: "/query/files" },
  getQueryFileContent: { method: "GET", path: "/query/files/{fileId}/content" },
  uploadStorageDatabaseFile: { method: "POST", path: "/storage/databases/{id}/files" },
  getStorageDatabaseFileContent: { method: "GET", path: "/storage/databases/{id}/files/{fileId}/content" },
  uploadStorageBucketObject: { method: "POST", path: "/storage/buckets/{bucketId}/objects/upload" },
  getStorageBucketObjectContent: { method: "POST", path: "/storage/buckets/{bucketId}/objects/content" },
  startStorageBucketUpload: { method: "POST", path: "/storage/buckets/{bucketId}/uploads/start" },
  putStorageBucketUploadPart: { method: "PUT", path: "/storage/buckets/{bucketId}/uploads/part" },
  completeStorageBucketUpload: { method: "POST", path: "/storage/buckets/{bucketId}/uploads/complete" },
  abortStorageBucketUpload: { method: "POST", path: "/storage/buckets/{bucketId}/uploads/abort" },
} as const;

type RawOperations = typeof rawOperations;
type PathParameters<Path> = Path extends `${string}{${infer Name}}${infer Rest}` ? Name | PathParameters<Rest> : never;

/** One request of a raw operation, with a value for each of its path parameters. */
export type RawRequest = {
  [Operation in keyof RawOperations]: {
    operation: Operation;
    params: Record<PathParameters<RawOperations[Operation]["path"]>, string>;
    query?: URLSearchParams;
  };
}[keyof RawOperations];

/** Transport function matching the standard Fetch signature. */
export type RawTransport = typeof fetch;

export interface RawRequestInit {
  headers: Record<string, string>;
  body?: unknown;
  signal?: AbortSignal;
  keepalive?: boolean;
  credentials?: RequestCredentials;
}

export interface RawUploadInit {
  headers: Record<string, string>;
  /** A multipart form, or the raw bytes of one upload part. */
  body: FormData | Blob;
  signal?: AbortSignal;
  onProgress?: (progress: { loaded: number; total: number }) => void;
  /** Sends host session cookies and omits any Authorization header (app client). */
  withCredentials?: boolean;
  /**
   * Keeps an Authorization header next to the cookies. A first-party page sets it, because its
   * session headers carry a support credential the cookies do not.
   */
  keepAuthorization?: boolean;
  /** Shared app-session renewal, invoked once on a renewable 401 before resending once. */
  renew?: () => Promise<boolean>;
  /** Transport used outside a browser where XMLHttpRequest is unavailable. */
  send?: RawTransport;
}

export interface RawUploadResponse {
  status: number;
  statusText: string;
  body: string;
}

function rawRequestUrl(url: string, request: RawRequest): string {
  const { path } = rawOperations[request.operation];
  const params: Record<string, string> = request.params;
  const search = request.query?.toString() ?? "";
  return (
    url.replace(/\/+$/, "") +
    path.replace(/\{(\w+)\}/g, (_, name: string) => encodeURIComponent(params[name])) +
    (search === "" ? "" : `?${search}`)
  );
}

/**
 * Sends one raw request to the API at `url` with `send`. Encodes other bodies as JSON; passes
 * `FormData` and `Blob` bodies through without setting a JSON Content-Type header.
 */
export function sendRaw(
  url: string,
  request: RawRequest,
  init: RawRequestInit,
  send: RawTransport = globalThis.fetch,
): Promise<Response> {
  const { method } = rawOperations[request.operation];
  const headers = { ...init.headers };
  const isFormData = typeof FormData !== "undefined" && init.body instanceof FormData;
  const isBlob = typeof Blob !== "undefined" && init.body instanceof Blob;
  if (init.body !== undefined && !isFormData && !isBlob) headers["Content-Type"] = "application/json";
  return send(rawRequestUrl(url, request), {
    method,
    headers,
    body:
      init.body === undefined
        ? undefined
        : isFormData
          ? (init.body as FormData)
          : isBlob
            ? (init.body as Blob)
            : JSON.stringify(init.body),
    signal: init.signal,
    keepalive: init.keepalive,
    credentials: init.credentials,
  });
}

/**
 * Sends a multipart upload or one upload part for a raw operation. Uses XMLHttpRequest in a browser so upload
 * progress is reported, and falls back to `sendRaw` elsewhere. On an app client, a 401 with a
 * renewable session slug renews once via `init.renew` and resends once.
 */
export async function sendRawUpload(
  url: string,
  request: RawRequest,
  init: RawUploadInit,
): Promise<RawUploadResponse> {
  throwIfAborted(init.signal);
  if (typeof XMLHttpRequest === "undefined") {
    const response = await sendRaw(
      url,
      request,
      { headers: init.headers, body: init.body, signal: init.signal },
      init.send,
    );
    return { status: response.status, statusText: response.statusText, body: await response.text() };
  }

  const { method } = rawOperations[request.operation];
  const targetUrl = rawRequestUrl(url, request);
  const first = await sendXhr(method, targetUrl, init);
  if (first.status !== 401 || !init.renew || !isRenewableAuthSlug(slugFromJson(first.body))) {
    return first;
  }
  const renewed = await awaitWithAbort(init.renew(), init.signal);
  throwIfAborted(init.signal);
  if (!renewed) return first;
  return sendXhr(method, targetUrl, init);
}

function sendXhr(method: string, targetUrl: string, init: RawUploadInit): Promise<RawUploadResponse> {
  return new Promise((resolve, reject) => {
    if (init.signal?.aborted) {
      reject(abortError(init.signal));
      return;
    }
    const xhr = new XMLHttpRequest();
    const onAbort = () => xhr.abort();
    const cleanup = () => init.signal?.removeEventListener("abort", onAbort);
    init.signal?.addEventListener("abort", onAbort, { once: true });

    try {
      xhr.open(method, targetUrl, true);
      if (init.withCredentials) xhr.withCredentials = true;
      for (const [name, value] of Object.entries(init.headers)) {
        if (init.withCredentials && !init.keepAuthorization && name.toLowerCase() === "authorization") continue;
        xhr.setRequestHeader(name, value);
      }
      if (init.onProgress && xhr.upload) {
        xhr.upload.onprogress = (event: ProgressEvent) => {
          init.onProgress?.({ loaded: event.loaded, total: event.total });
        };
      }
      xhr.onload = () => {
        cleanup();
        resolve({
          status: xhr.status,
          statusText: xhr.statusText,
          body: typeof xhr.responseText === "string" ? xhr.responseText : "",
        });
      };
      xhr.onerror = () => {
        cleanup();
        reject(new TypeError("Upload failed"));
      };
      xhr.ontimeout = () => {
        cleanup();
        reject(new TypeError("Upload timed out"));
      };
      xhr.onabort = () => {
        cleanup();
        reject(abortError(init.signal));
      };
      xhr.send(init.body);
    } catch (cause) {
      cleanup();
      reject(cause);
    }
  });
}

function awaitWithAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (signal === undefined) return promise;
  if (signal.aborted) return Promise.reject(abortError(signal));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(abortError(signal));
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (cause: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(cause);
      },
    );
  });
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw abortError(signal);
}

function abortError(signal?: AbortSignal): unknown {
  return signal?.aborted && signal.reason !== undefined ? signal.reason : new Error("Upload aborted");
}

function slugFromJson(text: string): string | undefined {
  try {
    const parsed = JSON.parse(text) as unknown;
    if (typeof parsed === "object" && parsed !== null && typeof (parsed as { slug?: unknown }).slug === "string") {
      return (parsed as { slug: string }).slug;
    }
  } catch {
    // Non-JSON response body has no refusal slug.
  }
  return undefined;
}
