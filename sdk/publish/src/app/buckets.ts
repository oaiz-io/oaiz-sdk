import type { Client } from "../client";
import type {
  DtoGetStorageBucketObjectInput,
  DtoListStorageBucketObjectsInput,
  DtoListStorageBucketObjectsOutput,
  DtoStorageBucketObject,
} from "../models";
import { isRenewableAuthSlug } from "./auth";
import type {
  OaizFileReadOptions,
  OaizFilesTransportOptions,
  OaizFileUploadOptions,
} from "./event-files";
import { sendRaw, sendRawUpload } from "./raw-request";
import { failure, failureFrom, failureFromBody, type OaizResponse } from "./response";

const UUID_PATTERN = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

/** Metadata of one immutable object version stored in an OAIZ file bucket. */
export interface OaizBucketObject {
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
}

/** Options for listing live objects in a file bucket. */
export interface OaizBucketListOptions {
  prefix?: string;
  delimiter?: string;
  startAfter?: string;
  continuationToken?: string;
  limit?: number;
  signal?: AbortSignal;
}

/** One page of live objects and folder prefixes returned by `bucket.list()`. */
export interface OaizBucketListPage {
  items: OaizBucketObject[];
  commonPrefixes: string[];
  isTruncated: boolean;
  nextContinuationToken?: string;
}

/**
 * Selects one bucket object by live path or immutable version `objectId`.
 * A plain UUID string selects by `objectId`; any other string selects by `path`.
 */
export type OaizBucketObjectSelector =
  | string
  | { path: string; objectId?: never }
  | { objectId: string; path?: never };

/**
 * Reads, uploads, lists, downloads and deletes objects inside one OAIZ file bucket. Never throws.
 */
export class OaizBucket {
  private readonly transport: OaizFilesTransportOptions;
  private resolvedBucketId: Promise<string> | null = null;

  /** @internal */
  constructor(
    private readonly client: Client,
    private readonly nameOrId: string,
    private readonly url: string,
    private readonly headers: () => Record<string, string>,
    transport: OaizFilesTransportOptions = {},
  ) {
    this.transport = {
      send: transport.send,
      withCredentials: transport.withCredentials ?? false,
      renew: transport.renew,
    };
  }

  /**
   * Uploads one file (at most 30 MiB) to `path` inside this bucket. Replacing an existing path
   * creates a new immutable version and supersedes the previous one. Never throws.
   */
  async upload(
    path: string,
    file: Blob,
    options?: OaizFileUploadOptions,
  ): Promise<OaizResponse<OaizBucketObject>> {
    const resolved = await this.resolveBucketId(options?.signal);
    if (resolved.error !== null) return resolved;

    try {
      const form = new FormData();
      form.append("path", path);
      form.append("file", file, bucketUploadFilename(path, file, options?.name));
      const response = await sendRawUpload(
        this.url,
        { operation: "uploadStorageBucketObject", params: { bucketId: resolved.data } },
        {
          headers: this.headers(),
          body: form,
          signal: options?.signal,
          onProgress: options?.onProgress,
          withCredentials: this.transport.withCredentials,
          renew: this.transport.renew,
          send: this.transport.send,
        },
      );
      if (response.status < 200 || response.status >= 300) {
        return failureFromBody(
          response.status,
          response.statusText || `HTTP ${response.status}`,
          parseJsonSafe(response.body),
        );
      }
      const parsed = parseBucketObject(parseJsonSafe(response.body));
      if (parsed === undefined) {
        return failure(0, { message: "Unexpected upload response.", code: "", hints: [] });
      }
      return { data: parsed, error: null, count: null, status: response.status };
    } catch (cause) {
      return failureFrom(cause);
    }
  }

  /**
   * Lists live objects and optional `/` folder prefixes in UTF-8 byte order. Superseded and
   * deleted versions are omitted. Never throws.
   */
  async list(options?: OaizBucketListOptions): Promise<OaizResponse<OaizBucketListPage>> {
    const resolved = await this.resolveBucketId(options?.signal);
    if (resolved.error !== null) return resolved;

    try {
      const body: DtoListStorageBucketObjectsInput = {};
      if (options?.prefix !== undefined) body.prefix = options.prefix;
      if (options?.delimiter !== undefined) body.delimiter = options.delimiter;
      if (options?.startAfter !== undefined) body.startAfter = options.startAfter;
      if (options?.continuationToken !== undefined) body.continuationToken = options.continuationToken;
      if (options?.limit !== undefined) body.limit = options.limit;

      const page = await this.client.listStorageBucketObjects(resolved.data, body, {
        signal: options?.signal,
      });
      return { data: mapListPage(page), error: null, count: null, status: 200 };
    } catch (cause) {
      return failureFrom(cause);
    }
  }

  /**
   * Reads metadata for one object selected by live `path` or specific version `objectId`. Never throws.
   */
  async get(
    pathOrObjectId: OaizBucketObjectSelector,
    options?: OaizFileReadOptions,
  ): Promise<OaizResponse<OaizBucketObject>> {
    const resolved = await this.resolveBucketId(options?.signal);
    if (resolved.error !== null) return resolved;

    try {
      const obj = await this.client.getStorageBucketObject(
        resolved.data,
        toObjectSelector(pathOrObjectId),
        { signal: options?.signal },
      );
      return { data: mapBucketObject(obj), error: null, count: null, status: 200 };
    } catch (cause) {
      return failureFrom(cause);
    }
  }

  /**
   * Downloads the raw bytes of one object selected by live `path` or specific version `objectId`
   * as a `Blob`. Never throws.
   */
  async download(
    pathOrObjectId: OaizBucketObjectSelector,
    options?: OaizFileReadOptions,
  ): Promise<OaizResponse<Blob>> {
    const resolved = await this.resolveBucketId(options?.signal);
    if (resolved.error !== null) return resolved;

    const selector = toObjectSelector(pathOrObjectId);
    const sendOnce = () =>
      sendRaw(
        this.url,
        { operation: "getStorageBucketObjectContent", params: { bucketId: resolved.data } },
        {
          headers: this.headers(),
          body: selector,
          signal: options?.signal,
          credentials: this.transport.withCredentials ? "include" : undefined,
        },
        this.transport.send,
      );

    try {
      let response = await sendOnce();
      if (!response.ok) {
        const refusal = await response.json().catch(() => undefined);
        if (
          response.status === 401 &&
          this.transport.renew &&
          isRenewableAuthSlug(extractErrorSlug(refusal)) &&
          (await this.transport.renew())
        ) {
          response = await sendOnce();
          if (!response.ok) {
            const retryRefusal = await response.json().catch(() => undefined);
            return failureFromBody(
              response.status,
              response.statusText || `HTTP ${response.status}`,
              retryRefusal,
            );
          }
        } else {
          return failureFromBody(
            response.status,
            response.statusText || `HTTP ${response.status}`,
            refusal,
          );
        }
      }
      const bytes = await response.arrayBuffer();
      const contentType = response.headers.get("content-type") ?? "application/octet-stream";
      return {
        data: new Blob([bytes], { type: contentType }),
        error: null,
        count: null,
        status: response.status,
      };
    } catch (cause) {
      return failureFrom(cause);
    }
  }

  /**
   * Marks the current live object at `path` as deleted. Deleting a missing path succeeds. Never throws.
   */
  async remove(path: string, options?: OaizFileReadOptions): Promise<OaizResponse<null>> {
    const resolved = await this.resolveBucketId(options?.signal);
    if (resolved.error !== null) return resolved;

    try {
      await this.client.deleteStorageBucketObject(resolved.data, { path }, { signal: options?.signal });
      return { data: null, error: null, count: null, status: 204 };
    } catch (cause) {
      return failureFrom(cause);
    }
  }

  private async resolveBucketId(signal?: AbortSignal): Promise<OaizResponse<string>> {
    if (UUID_PATTERN.test(this.nameOrId)) {
      return { data: this.nameOrId, error: null, count: null, status: 200 };
    }
    if (this.resolvedBucketId === null) {
      this.resolvedBucketId = this.client.lookupStorageBucket({ name: this.nameOrId }, { signal })
        .then((summary) => {
          if (!summary.id) throw new Error("Bucket lookup returned no id.");
          return summary.id;
        })
        .catch((err) => {
          this.resolvedBucketId = null;
          throw err;
        });
    }
    try {
      const id = await this.resolvedBucketId;
      return { data: id, error: null, count: null, status: 200 };
    } catch (cause) {
      return failureFrom(cause);
    }
  }
}

function toObjectSelector(target: OaizBucketObjectSelector): DtoGetStorageBucketObjectInput {
  if (typeof target === "string") {
    if (UUID_PATTERN.test(target)) {
      return { objectId: target };
    }
    return { path: target };
  }
  if ("objectId" in target && target.objectId !== undefined) {
    return { objectId: target.objectId };
  }
  return { path: target.path };
}

function bucketUploadFilename(path: string, file: Blob, override?: string): string {
  if (override && override.trim() !== "") return override;
  const candidate = (file as { name?: unknown }).name;
  if (typeof candidate === "string" && candidate.trim() !== "") return candidate;
  const lastSlash = path.lastIndexOf("/");
  const segment = lastSlash >= 0 ? path.slice(lastSlash + 1) : path;
  return segment.trim() !== "" ? segment : "file";
}

function mapBucketObject(raw: Partial<DtoStorageBucketObject>): OaizBucketObject {
  return {
    objectId: raw.objectId ?? "",
    bucketId: raw.bucketId ?? "",
    path: raw.path ?? "",
    size: raw.size ?? 0,
    sha256: raw.sha256 ?? "",
    md5: raw.md5 ?? "",
    crc32c: raw.crc32c ?? 0,
    etag: raw.etag ?? "",
    contentType: raw.contentType ?? "",
    textStatus: raw.textStatus ?? "",
    unitCount: raw.unitCount ?? null,
    createdAt: raw.createdAt ?? "",
    createdBy: raw.createdBy ?? "",
  };
}

function mapListPage(raw: DtoListStorageBucketObjectsOutput): OaizBucketListPage {
  return {
    items: (raw.items ?? []).map(mapBucketObject),
    commonPrefixes: raw.commonPrefixes ?? [],
    isTruncated: raw.isTruncated ?? false,
    ...(raw.nextContinuationToken !== undefined ? { nextContinuationToken: raw.nextContinuationToken } : {}),
  };
}

function parseBucketObject(value: unknown): OaizBucketObject | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const record = value as Record<string, unknown>;
  if (typeof record.objectId !== "string" || typeof record.path !== "string") return undefined;
  return mapBucketObject(record as Partial<DtoStorageBucketObject>);
}

function parseJsonSafe(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

function extractErrorSlug(body: unknown): string | undefined {
  if (typeof body !== "object" || body === null) return undefined;
  const slug = (body as { slug?: unknown }).slug;
  return typeof slug === "string" ? slug : undefined;
}
