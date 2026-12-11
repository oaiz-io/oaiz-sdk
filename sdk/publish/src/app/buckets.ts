import type { Client } from "../client";
import type {
  DtoGetStorageBucketObjectInput,
  DtoListStorageBucketObjectsInput,
  DtoListStorageBucketObjectsOutput,
  DtoReindexStorageBucketObjectsInput,
  DtoSearchStorageBucketInput,
  DtoStorageBucketObject,
  DtoStorageBucketObjectText,
  DtoStorageBucketTextReason,
  DtoStorageBucketSearchHit,
} from "../models";
import type {
  OaizFileReadOptions,
  OaizFilesTransportOptions,
} from "./event-files";
import {
  BUCKET_SINGLE_UPLOAD_MAX_BYTES,
  type BucketTransferContext,
  type BucketUploadAbortOutcome,
  type OaizBucketUploadOptions,
  abortBucketUpload,
  downloadBucketObjectInRanges,
  uploadBucketFileInParts,
} from "./bucket-transfer";
import { sendRawUpload } from "./raw-request";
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
  textReason?: DtoStorageBucketTextReason;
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

/** Options for searching the text of a file bucket. */
export interface OaizBucketSearchOptions {
  /** Only objects whose path starts with this prefix are searched. */
  prefix?: string;
  /** `words` (default) matches Swedish and English words and their stems; `substring` matches anywhere. */
  mode?: "words" | "substring";
  /** Most hits to return, 1-50; 10 when left out. */
  limit?: number;
  signal?: AbortSignal;
}

/** One matched range of a hit's snippet, in UTF-16 code units, as JavaScript strings index. */
export interface OaizBucketSearchHighlight {
  start: number;
  length: number;
}

/** One text unit of one live object that matches a search. */
export interface OaizBucketSearchHit {
  bucketId: string;
  path: string;
  objectId: string;
  etag: string;
  /** SHA-256 of the object version's bytes. */
  sha256: string;
  /** Number of the matching unit (page, slide, block of sheet rows or section), from 1. */
  unit: number;
  label: string;
  /** Where the unit's text came from, such as `text_layer`. */
  source: string;
  /** Plain-text excerpt of the unit around the match. The snippet is plain text; render it as text. */
  snippet: string;
  /** Matched ranges of `snippet`; only the best 20 hits carry them. */
  highlights: OaizBucketSearchHighlight[];
}

/** The text of one unit of one object version. */
export interface OaizBucketTextUnit {
  unit: number;
  label: string;
  /** Where the unit's text came from, such as `text_layer`. */
  source: string;
  /** SHA-256 of the bytes of the object version the unit was read from. */
  sha256: string;
  text: string;
}

/** One object version and the units of its text that `bucket.text()` read. */
export interface OaizBucketObjectText {
  object: OaizBucketObject;
  /** Fixed reason explaining why text extraction failed or why OCR is pending, partial, or stopped; otherwise `""`. */
  textReason: string;
  /** What one unit is (`page`, `slide`, `sheetRows` or `section`) once the text is indexed; otherwise `""`. */
  unitKind: string;
  units: OaizBucketTextUnit[];
}

/** The live objects `bucket.reindex()` extracts again: one path, or a prefix one page at a time. */
export type OaizBucketReindexSelector =
  | { path: string; prefix?: never; continuationToken?: never }
  | { prefix: string; continuationToken?: string; path?: never };

/**
 * One reindex call: how many objects are `pending` for extraction again, how many under a prefix were
 * left as they were because their text was being extracted, and the token for the next page.
 */
export interface OaizBucketReindexResult {
  reindexed: number;
  skipped: number;
  continuationToken: string | null;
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
      keepAuthorization: transport.keepAuthorization,
    };
  }

  /**
   * Uploads one file (at most 2 GiB) to `path` inside this bucket. A file over 30 MiB is sent in
   * parts that resume after a network break; `onProgress` reports the bytes the server holds.
   * Replacing an existing path creates a new immutable version and supersedes the previous one.
   * If completion is unconfirmed, check the destination object before retrying. Never throws.
   */
  async upload(
    path: string,
    file: Blob,
    options?: OaizBucketUploadOptions,
  ): Promise<OaizResponse<OaizBucketObject>> {
    const resolved = await this.resolveBucketId(options?.signal);
    if (resolved.error !== null) return resolved;
    if (file.size > BUCKET_SINGLE_UPLOAD_MAX_BYTES) {
      return uploadBucketFileInParts(this.transferContext(resolved.data), path, file, options, parseBucketObject);
    }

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
          keepAuthorization: this.transport.keepAuthorization,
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

  /** Releases an upload started with this credential. A `committed` result means the file stays in the bucket. */
  async abortUpload(uploadToken: string, options?: { signal?: AbortSignal }): Promise<OaizResponse<BucketUploadAbortOutcome>> {
    const resolved = await this.resolveBucketId(options?.signal);
    if (resolved.error !== null) return resolved;
    return abortBucketUpload(this.transferContext(resolved.data), uploadToken, options?.signal);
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
   * as a `Blob`, in 16 MiB ranges of one version. Never throws.
   */
  async download(
    pathOrObjectId: OaizBucketObjectSelector,
    options?: OaizFileReadOptions,
  ): Promise<OaizResponse<Blob>> {
    const resolved = await this.resolveBucketId(options?.signal);
    if (resolved.error !== null) return resolved;
    return downloadBucketObjectInRanges(
      this.transferContext(resolved.data),
      toObjectSelector(pathOrObjectId),
      async (path) => {
        const found = await this.get({ path }, { signal: options?.signal });
        if (found.error !== null) return found;
        return { data: { objectId: found.data.objectId, etag: found.data.etag }, error: null, count: null, status: 200 };
      },
      options?.signal,
    );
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

  /**
   * Searches the extracted text of the bucket's live objects: Swedish and English words by
   * default, or a case-insensitive substring of at least 3 characters with `mode: "substring"`.
   * Returns at most `limit` hits (1-50, default 10), best first. The snippet is plain text; render
   * it as text. Needs View access. Never throws.
   */
  async search(query: string, options?: OaizBucketSearchOptions): Promise<OaizResponse<OaizBucketSearchHit[]>> {
    const resolved = await this.resolveBucketId(options?.signal);
    if (resolved.error !== null) return resolved;

    try {
      const body: DtoSearchStorageBucketInput = { query };
      if (options?.prefix !== undefined) body.prefix = options.prefix;
      if (options?.mode !== undefined) body.mode = options.mode;
      if (options?.limit !== undefined) body.limit = options.limit;
      const output = await this.client.searchStorageBucket(resolved.data, body, { signal: options?.signal });
      return { data: (output.hits ?? []).map(mapSearchHit), error: null, count: null, status: 200 };
    } catch (cause) {
      return failureFrom(cause);
    }
  }

  /**
   * Reads up to 20 units (pages, slides, blocks of sheet rows or sections) of one object version's
   * extracted text. Units come back only when the object is the current version at its path and
   * its `textStatus` is `indexed`; otherwise `units` is empty and the answer still holds the
   * object with its `textStatus`. A deleted object answers 404. Needs View access. Never throws.
   */
  async text(
    objectId: string,
    units: number[],
    options?: OaizFileReadOptions,
  ): Promise<OaizResponse<OaizBucketObjectText>> {
    const resolved = await this.resolveBucketId(options?.signal);
    if (resolved.error !== null) return resolved;

    try {
      const output = await this.client.getStorageBucketObjectText(
        resolved.data,
        { objectId, units },
        { signal: options?.signal },
      );
      return { data: mapObjectText(output), error: null, count: null, status: 200 };
    } catch (cause) {
      return failureFrom(cause);
    }
  }

  /**
   * Extracts the text of one live object again (`{ path }`), or of the live objects under a prefix
   * (`{ prefix }`, `""` for the whole bucket), at most 1000 per call; pass the returned
   * `continuationToken` to continue. Each object a call sends returns to `textStatus` `pending` at its
   * next text version: one bump and one event per file per call. Under a prefix, an object whose text
   * is being extracted is left as it is and counted in `skipped`; a file that stays `extracting`
   * because its run was lost is restarted by reindexing its path. Needs Edit access. Never throws.
   */
  async reindex(
    selector: OaizBucketReindexSelector,
    options?: OaizFileReadOptions,
  ): Promise<OaizResponse<OaizBucketReindexResult>> {
    const resolved = await this.resolveBucketId(options?.signal);
    if (resolved.error !== null) return resolved;

    try {
      const body: DtoReindexStorageBucketObjectsInput = {};
      if ("path" in selector && selector.path !== undefined) body.path = selector.path;
      if ("prefix" in selector && selector.prefix !== undefined) body.prefix = selector.prefix;
      if ("continuationToken" in selector && selector.continuationToken !== undefined) {
        body.continuationToken = selector.continuationToken;
      }
      const output = await this.client.reindexStorageBucketObjects(resolved.data, body, {
        signal: options?.signal,
      });
      return {
        data: {
          reindexed: output.reindexed ?? 0,
          skipped: output.skipped ?? 0,
          continuationToken: output.continuationToken ?? null,
        },
        error: null,
        count: null,
        status: 200,
      };
    } catch (cause) {
      return failureFrom(cause);
    }
  }

  private transferContext(bucketId: string): BucketTransferContext {
    return { url: this.url, bucketId, headers: this.headers, transport: this.transport };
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
    ...(raw.textReason === undefined ? {} : { textReason: raw.textReason }),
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

function mapSearchHit(raw: Partial<DtoStorageBucketSearchHit>): OaizBucketSearchHit {
  return {
    bucketId: raw.bucketId ?? "",
    path: raw.path ?? "",
    objectId: raw.objectId ?? "",
    etag: raw.etag ?? "",
    sha256: raw.sha256 ?? "",
    unit: raw.unit ?? 0,
    label: raw.label ?? "",
    source: raw.source ?? "",
    snippet: raw.snippet ?? "",
    highlights: (raw.highlights ?? []).map((highlight) => ({
      start: highlight.start ?? 0,
      length: highlight.length ?? 0,
    })),
  };
}

function mapObjectText(raw: DtoStorageBucketObjectText): OaizBucketObjectText {
  return {
    object: mapBucketObject(raw.object ?? {}),
    textReason: raw.textReason ?? "",
    unitKind: raw.unitKind ?? "",
    units: (raw.units ?? []).map((unit) => ({
      unit: unit.unit ?? 0,
      label: unit.label ?? "",
      source: unit.source ?? "",
      sha256: unit.sha256 ?? "",
      text: unit.text ?? "",
    })),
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
