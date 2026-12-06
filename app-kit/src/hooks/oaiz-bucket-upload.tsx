import { useCallback, useEffect, useMemo, useReducer, useRef } from 'react';

/** Largest file one bucket upload accepts; the client sends a file over its single-request limit in parts. */
export const BUCKET_UPLOAD_MAX_FILE_BYTES = 2048 * 1024 * 1024;
export const BUCKET_UPLOAD_CONCURRENCY = 3;
export const BUCKET_STATUS_CONCURRENCY = 4;
const STATUS_PAGE_SIZE = 1000;
/** Text statuses that OAIZ still changes on its own; every other status is final until a re-index. */
export const UNSETTLED_TEXT_STATUSES: readonly string[] = [
  'pending',
  'extracting',
];

/** The fields of an uploaded bucket object version that the hook reads. */
export type BucketObject = {
  objectId: string;
  bucketId: string;
  path: string;
  size: number;
  etag: string;
  contentType: string;
  textStatus: string;
  textReason?: string;
  unitCount: number | null;
};

/** Bytes uploaded of one file, or of every file in the hook; `loaded` never goes back during one upload. */
export type BucketUploadProgress = {
  loaded: number;
  total: number;
};

export type BucketUploadRequestOptions = {
  name?: string;
  onProgress?: (progress: BucketUploadProgress) => void;
  signal?: AbortSignal;
  onResumableUpload?: () => void;
};

/** The answer of one bucket request: the object, or why OAIZ refused it (`code` is a stable slug). */
export type BucketUploadResponse =
  | { data: BucketObject; error: null; status: number }
  | { data: null; error: { code: string; message: string }; status: number };

/** Structural client interface matching `@oaiz/sdk`'s `oaiz.bucket(nameOrId)`. */
export interface BucketUploadClient {
  upload(
    path: string,
    file: Blob,
    options?: BucketUploadRequestOptions,
  ): Promise<BucketUploadResponse>;
  list?(options: {
    prefix: string;
    limit: number;
    continuationToken?: string;
    signal?: AbortSignal;
  }): Promise<
    | { data: { items: BucketObject[]; nextContinuationToken?: string }; error: null }
    | { data: null; error: { code: string; message: string } }
  >;
  get(
    selector: { objectId: string },
    options?: { signal?: AbortSignal },
  ): Promise<BucketUploadResponse>;
}

/** A picked file, placed by its folder path (`webkitRelativePath`) or its name, or a file with an explicit path. */
export type BucketUploadEntry = File | { file: File; path: string };

export type BucketUploadStatus =
  | 'queued'
  | 'uploading'
  | 'uploaded'
  | 'check'
  | 'error'
  | 'refused';

export type BucketUploadItem = {
  id: string;
  /** The bucket ID supplied when queued or returned by a successful upload. */
  bucketId?: string;
  /** The object path in the bucket: the prefix and the file's relative path. */
  path: string;
  name: string;
  size: number;
  mimeType?: string;
  status: BucketUploadStatus;
  progress: BucketUploadProgress;
  /** Percent of `progress`, for progress bars. */
  percent?: number;
  object?: BucketObject;
  textStatus?: string;
  textReason?: string;
  /** Text can be searched while OCR continues. */
  searchable?: boolean;
  /** Text extraction and any OCR work have reached a final outcome. */
  ocrSettled?: boolean;
  error?: string;
};

export type UseBucketUploadOptions = {
  bucket: BucketUploadClient;
  /** The ID of `bucket`, for identifying its items before upload completes. */
  bucketId?: string;
  /** The folder the files go in, such as `rooms/<id>/`; a missing trailing `/` is added. */
  prefix?: string;
  /** Largest file to send; a value above `BUCKET_UPLOAD_MAX_FILE_BYTES` counts as that limit. */
  maxSize?: number;
  /** Uploads at once; a value above `BUCKET_UPLOAD_CONCURRENCY` counts as that limit. */
  concurrency?: number;
};

export type UseBucketUploadResult = {
  /** Ordered snapshot. Changed entries are replaced and unchanged entries retain their identity. */
  items: BucketUploadItem[];
  /** Bytes sent and bytes to send over every file that is not refused. */
  progress: BucketUploadProgress;
  /** No file is queued or uploading. */
  settled: boolean;
  /** Every file is uploaded and its text and OCR work are final. */
  textSettled: boolean;
  /**
   * Queues the files and resolves, once each has its first outcome, with one result per file in
   * order, as `Promise.allSettled` does. A later `retry` shows in `items`, not in this result.
   */
  add: (
    entries: Iterable<BucketUploadEntry> | FileList,
  ) => Promise<PromiseSettledResult<BucketObject>[]>;
  retry: (id: string) => void;
  cancel: (id: string) => void;
  remove: (id: string) => void;
  /** Refreshes text and OCR metadata for uploaded files still being processed. */
  refresh: () => Promise<void>;
};

const MSG_MAX_SIZE = formatSizeLimit(BUCKET_UPLOAD_MAX_FILE_BYTES);
const MSG_TYPE_NOT_SUPPORTED = 'This file type is not supported';
const MSG_BUCKET_FULL = 'Bucket storage limit reached';
const MSG_EDIT_REQUIRED = 'Edit access is required to upload files';
const MSG_PATH_INVALID = 'This file path is not allowed';
const MSG_EMPTY_FILE = 'Empty files cannot be uploaded';
const MSG_BUCKET_UNAVAILABLE = 'The bucket is not available';
const MSG_UPLOAD_FAILED = 'Upload failed';
const MSG_CANCELLED = 'Upload cancelled';
const COMPLETION_TO_CHECK = new Map([
  ['storage-bucket-upload-completion-unconfirmed', 'The upload may have been committed. Check the destination object before retrying.'],
  ['storage-bucket-upload-already-committed', 'The upload was committed. Check the destination object.'],
]);
const MSG_PATH_DUPLICATE = 'Another file in this upload has the same path';

/** The refusal of a later file in one `add` whose path an earlier file in it already takes. */
const PATH_DUPLICATE = 'bucket-upload-path-duplicate';

const REFUSALS: Record<string, string> = {
  'file-too-large': MSG_MAX_SIZE,
  'file-type-not-allowed': MSG_TYPE_NOT_SUPPORTED,
  'storage-bucket-quota-exceeded': MSG_BUCKET_FULL,
  'storage-organisation-file-quota-exceeded': MSG_BUCKET_FULL,
  'storage-bucket-object-limit-exceeded': MSG_BUCKET_FULL,
  'storage-bucket-edit-required': MSG_EDIT_REQUIRED,
  'storage-bucket-object-path-invalid': MSG_PATH_INVALID,
  'storage-bucket-request-text-invalid': MSG_PATH_INVALID,
  'empty-file-content': MSG_EMPTY_FILE,
  'storage-bucket-access-denied': MSG_BUCKET_UNAVAILABLE,
  'file-store-feature-not-enabled': MSG_BUCKET_UNAVAILABLE,
  [PATH_DUPLICATE]: MSG_PATH_DUPLICATE,
};

function refusalFor(status: number, code: string): string | undefined {
  const known = REFUSALS[code];
  if (known) return known;
  if (status === 413) return MSG_MAX_SIZE;
  if (status === 415) return MSG_TYPE_NOT_SUPPORTED;
  if (status === 403 || status === 404) return MSG_BUCKET_UNAVAILABLE;
  return undefined;
}

function formatSizeLimit(bytes: number): string {
  const mb = 1024 * 1024;
  const gb = 1024 * mb;
  if (bytes >= gb) return `Max ${Number((bytes / gb).toFixed(1))} GB`;
  const value = bytes / mb;
  return bytes >= mb
    ? `Max ${Number.isInteger(value) ? value : Number(value.toFixed(1))} MB`
    : `Max ${bytes} B`;
}

function folderOf(prefix: string | undefined): string {
  const trimmed = (prefix ?? '').replace(/^\/+/, '');
  return trimmed === '' || trimmed.endsWith('/') ? trimmed : `${trimmed}/`;
}

function relativePath(entry: BucketUploadEntry): { file: File; path: string } {
  if (entry instanceof File) {
    const relative = entry.webkitRelativePath || entry.name;
    return { file: entry, path: relative.replace(/^\/+/, '') };
  }
  return { file: entry.file, path: entry.path.replace(/^\/+/, '') };
}

type Settle = {
  resolve: (object: BucketObject) => void;
  reject: (reason: Error) => void;
};

type UploadEntry = {
  readonly bucket: BucketUploadClient;
  item: BucketUploadItem;
  file?: File;
  readonly folder: string;
  index: number;
  resumable?: boolean;
  settle?: Settle;
};

type UploadQueue = {
  items: BucketUploadItem[];
  itemsSnapshot?: BucketUploadItem[];
  entries: Map<string, UploadEntry>;
  queued: Set<UploadEntry>;
  nextQueued?: Iterator<UploadEntry>;
  unsettled: Set<UploadEntry>;
  loaded: number;
  total: number;
  textSettled: number;
};

function account(queue: UploadQueue, item: BucketUploadItem, direction: 1 | -1) {
  if (item.status !== 'refused') {
    queue.loaded += direction * item.progress.loaded;
    queue.total += direction * item.progress.total;
  }
  if (item.ocrSettled) queue.textSettled += direction;
}

function sameObject(previous: BucketObject | undefined, next: BucketObject | undefined): boolean {
  if (previous === next) return true;
  if (!previous || !next) return false;
  // The client can expose additional object metadata beyond the fields the hook reads.
  const fields: Record<string, unknown> = next;
  const previousFields = Object.entries(previous);
  return previousFields.length === Object.keys(next).length &&
    previousFields.every(([key, value]) => Object.prototype.hasOwnProperty.call(fields, key) && Object.is(value, fields[key]));
}

function sameItem(previous: BucketUploadItem, next: BucketUploadItem): boolean {
  return previous.id === next.id &&
    previous.bucketId === next.bucketId &&
    previous.path === next.path &&
    previous.name === next.name &&
    previous.size === next.size &&
    previous.mimeType === next.mimeType &&
    previous.status === next.status &&
    previous.progress.loaded === next.progress.loaded &&
    previous.progress.total === next.progress.total &&
    previous.percent === next.percent &&
    previous.textStatus === next.textStatus &&
    previous.textReason === next.textReason &&
    previous.searchable === next.searchable &&
    previous.ocrSettled === next.ocrSettled &&
    previous.error === next.error &&
    sameObject(previous.object, next.object);
}

function updateItem(queue: UploadQueue, entry: UploadEntry, item: BucketUploadItem) {
  if (sameItem(entry.item, item)) return;
  account(queue, entry.item, -1);
  entry.item = item;
  queue.items[entry.index] = item;
  queue.itemsSnapshot = undefined;
  account(queue, item, 1);
  if (item.status === 'uploaded' && !item.ocrSettled) queue.unsettled.add(entry);
  else queue.unsettled.delete(entry);
}

function textState(object: BucketObject) {
  return {
    object,
    textStatus: object.textStatus,
    textReason: object.textReason,
    searchable: object.textStatus === 'indexed' || object.textStatus === 'ocr_skipped_budget',
    ocrSettled: !UNSETTLED_TEXT_STATUSES.includes(object.textStatus) &&
      object.textReason !== 'ocr_pending',
  };
}

/**
 * Maps one progress report onto the file's bytes. A resent request reports from zero again and a
 * multipart form reports its boundaries too, so `loaded` keeps the highest value and stays within the file.
 */
function fileProgress(
  previous: BucketUploadProgress,
  size: number,
  { loaded, total }: BucketUploadProgress,
): BucketUploadProgress {
  const bytes = total > 0 ? Math.round((loaded / total) * size) : 0;
  return { loaded: Math.min(size, Math.max(previous.loaded, bytes)), total: size };
}

function percentOf(progress: BucketUploadProgress): number | undefined {
  return progress.total > 0
    ? Math.min(100, Math.max(0, Math.round((progress.loaded / progress.total) * 100)))
    : undefined;
}

/**
 * Uploads a folder of files to one bucket, under a prefix, a few at a time.
 * Each item keeps its byte progress, its upload status and the uploaded object's text status.
 * Changing the bucket affects future adds. Existing items keep the bucket client selected at add time.
 * A failed or refused file never stops the others. Text statuses change only through `refresh`.
 * Two paths that differ only inside a run of more than 30 combining characters can be one path for Storage, while the hook treats them as two and the later upload replaces the earlier one, as two separate uploads would.
 */
export function useBucketUpload({
  bucket,
  bucketId,
  prefix,
  maxSize = BUCKET_UPLOAD_MAX_FILE_BYTES,
  concurrency = BUCKET_UPLOAD_CONCURRENCY,
}: UseBucketUploadOptions): UseBucketUploadResult {
  const [, publish] = useReducer((version: number) => version + 1, 0);
  const queueRef = useRef<UploadQueue>({
    items: [],
    entries: new Map(),
    queued: new Set(),
    unsettled: new Set(),
    loaded: 0,
    total: 0,
    textSettled: 0,
  });
  const refreshRef = useRef<{ controller: AbortController; work: Promise<void> } | undefined>(undefined);
  const controllersRef = useRef<Map<string, AbortController>>(new Map());
  const nextIdRef = useRef(0);
  const unmountedRef = useRef(false);
  const optionsRef = useRef({ bucket, bucketId, prefix, maxSize, concurrency });
  optionsRef.current = { bucket, bucketId, prefix, maxSize, concurrency };

  const sync = useCallback(() => {
    if (unmountedRef.current) return;
    publish();
  }, []);

  const pumpRef = useRef<() => void>(() => {});

  const finish = useCallback(
    (entry: UploadEntry, outcome: BucketObject | Error) => {
      const settle = entry.settle;
      if (!settle) return;
      entry.settle = undefined;
      if (outcome instanceof Error) settle.reject(outcome);
      else settle.resolve(outcome);
    },
    [],
  );

  const removeEntry = useCallback((entry: UploadEntry) => {
    finish(entry, new Error(MSG_CANCELLED));
    const queue = queueRef.current;
    queue.entries.delete(entry.item.id);
    queue.queued.delete(entry);
    if (queue.queued.size === 0) queue.nextQueued = undefined;
    queue.unsettled.delete(entry);
    account(queue, entry.item, -1);
    queue.items.splice(entry.index, 1);
    queue.itemsSnapshot = undefined;
    for (let index = entry.index; index < queue.items.length; index++) {
      queue.entries.get(queue.items[index]!.id)!.index = index;
    }
  }, [finish]);

  const startUpload = useCallback(
    (entry: UploadEntry) => {
      if (!entry.file) return;
      const queue = queueRef.current;
      const id = entry.item.id;
      const controller = new AbortController();
      entry.resumable = false;
      controllersRef.current.set(id, controller);
      updateItem(queue, entry, {
        ...entry.item,
        status: 'uploading',
        progress: { loaded: 0, total: entry.item.size },
        percent: 0,
        error: undefined,
      });
      const current = () => controllersRef.current.get(id) === controller;

      void Promise.resolve()
        .then(() =>
          entry.bucket.upload(entry.item.path, entry.file!, {
            name: entry.item.name,
            signal: controller.signal,
            onResumableUpload: () => {
              if (current()) entry.resumable = true;
            },
            onProgress: (report) => {
              if (unmountedRef.current || !current()) return;
              if (entry.item.status !== 'uploading') return;
              const progress = fileProgress(entry.item.progress, entry.item.size, report);
              if (progress.loaded === entry.item.progress.loaded) return;
              updateItem(queue, entry, { ...entry.item, progress, percent: percentOf(progress) });
              sync();
            },
          }),
        )
        .then(
          (response) => {
            if (!current()) return;
            controllersRef.current.delete(id);
            if (unmountedRef.current) return;
            if (response.error === null) {
              const object = response.data;
              entry.file = undefined;
              updateItem(queue, entry, {
                ...entry.item,
                ...textState(object),
                bucketId: object.bucketId,
                status: 'uploaded',
                size: object.size,
                mimeType: object.contentType || entry.item.mimeType,
                progress: { loaded: object.size, total: object.size },
                percent: 100,
                error: undefined,
              });
              finish(entry, object);
            } else {
              const check = COMPLETION_TO_CHECK.get(response.error.code);
              if (check) {
                updateItem(queue, entry, { ...entry.item, status: 'check', percent: undefined, error: check });
                finish(entry, new Error(check));
              } else if (controller.signal.aborted) {
                removeEntry(entry);
              } else {
                const refusal = refusalFor(response.status, response.error.code);
                if (refusal) entry.file = undefined;
                updateItem(queue, entry, {
                  ...entry.item,
                  status: refusal ? 'refused' : 'error',
                  percent: undefined,
                  error: refusal ?? MSG_UPLOAD_FAILED,
                });
                finish(entry, new Error(refusal ?? MSG_UPLOAD_FAILED));
              }
            }
            pumpRef.current();
            sync();
          },
          () => {
            if (!current()) return;
            controllersRef.current.delete(id);
            if (unmountedRef.current) return;
            if (controller.signal.aborted) {
              removeEntry(entry);
            } else {
              updateItem(queue, entry, {
                ...entry.item,
                status: 'error',
                percent: undefined,
                error: MSG_UPLOAD_FAILED,
              });
              finish(entry, new Error(MSG_UPLOAD_FAILED));
            }
            pumpRef.current();
            sync();
          },
        );
    },
    [finish, removeEntry, sync],
  );

  pumpRef.current = () => {
    if (unmountedRef.current) return;
    const raw = optionsRef.current.concurrency;
    const limit = Number.isFinite(raw)
      ? Math.min(BUCKET_UPLOAD_CONCURRENCY, Math.max(1, Math.floor(raw)))
      : BUCKET_UPLOAD_CONCURRENCY;
    while (controllersRef.current.size < limit) {
      const queue = queueRef.current;
      const next = (queue.nextQueued ??= queue.queued.values()).next();
      if (next.done) {
        queue.nextQueued = undefined;
        break;
      }
      queue.queued.delete(next.value);
      startUpload(next.value);
      if (queue.queued.size === 0) queue.nextQueued = undefined;
    }
  };

  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
      for (const controller of controllersRef.current.values()) {
        controller.abort();
      }
      controllersRef.current.clear();
      refreshRef.current?.controller.abort();
      for (const entry of queueRef.current.entries.values()) {
        finish(entry, new Error(MSG_CANCELLED));
      }
    };
  }, [finish]);

  const add = useCallback(
    (entries: Iterable<BucketUploadEntry> | FileList) => {
      const queue = queueRef.current;
      const options = optionsRef.current;
      const folder = folderOf(options.prefix);
      const raw = options.maxSize;
      const limit = Number.isFinite(raw)
        ? Math.min(raw, BUCKET_UPLOAD_MAX_FILE_BYTES)
        : BUCKET_UPLOAD_MAX_FILE_BYTES;
      const taken = new Set<string>();
      const results: Promise<BucketObject>[] = [];
      for (const picked of Array.from(entries as Iterable<BucketUploadEntry>)) {
        const { file, path } = relativePath(picked);
        const entry: UploadEntry = {
          bucket: options.bucket,
          file,
          folder,
          index: queue.items.length,
          item: {
            id: `bucket-upload-${++nextIdRef.current}`,
            bucketId: options.bucketId,
            path: `${folder}${path}`,
            name: file.name,
            size: file.size,
            mimeType: file.type || undefined,
            status: 'queued',
            progress: { loaded: 0, total: file.size },
          },
        };
        results.push(
          new Promise<BucketObject>((resolve, reject) => {
            entry.settle = { resolve, reject };
          }),
        );
        const destination = entry.item.path.normalize('NFC');
        if (file.size > limit) {
          const message = formatSizeLimit(limit);
          entry.file = undefined;
          entry.item = { ...entry.item, status: 'refused', error: message };
          finish(entry, new Error(message));
        } else if (taken.has(destination)) {
          const message = REFUSALS[PATH_DUPLICATE]!;
          entry.file = undefined;
          entry.item = { ...entry.item, status: 'refused', error: message };
          finish(entry, new Error(message));
        } else {
          taken.add(destination);
          queue.queued.add(entry);
        }
        queue.entries.set(entry.item.id, entry);
        queue.items.push(entry.item);
        queue.itemsSnapshot = undefined;
        account(queue, entry.item, 1);
      }
      pumpRef.current();
      sync();
      return Promise.allSettled(results);
    },
    [finish, sync],
  );

  const drop = useCallback(
    (id: string) => {
      const target = queueRef.current.entries.get(id);
      if (!target) return;
      const controller = controllersRef.current.get(id);
      if (controller) {
        controller.abort();
        // The resumable client can still return a committed or unconfirmed completion.
        if (target.resumable) return;
        controllersRef.current.delete(id);
      }
      removeEntry(target);
      pumpRef.current();
      sync();
    },
    [removeEntry, sync],
  );

  const retry = useCallback(
    (id: string) => {
      const target = queueRef.current.entries.get(id);
      if (!target || target.item.status !== 'error') return;
      const queue = queueRef.current;
      updateItem(queue, target, {
        ...target.item,
        status: 'queued',
        progress: { loaded: 0, total: target.item.size },
        percent: undefined,
        error: undefined,
      });
      queue.queued.add(target);
      pumpRef.current();
      sync();
    },
    [sync],
  );

  const refresh = useCallback(() => {
    if (refreshRef.current) return refreshRef.current.work;
    const queue = queueRef.current;
    if (unmountedRef.current || queue.unsettled.size === 0) return Promise.resolve();

    const controller = new AbortController();
    const { signal } = controller;
    const apply = (entry: UploadEntry, object: BucketObject) => {
      if (!signal.aborted && queue.unsettled.has(entry) && entry.item.object?.objectId === object.objectId) {
        updateItem(queue, entry, { ...entry.item, ...textState(object) });
      }
    };
    const work = Promise.resolve().then(async () => {
      const entries = Array.from(queue.unsettled).sort((a, b) => a.index - b.index);
      const groups = new Map<BucketUploadClient, Map<string, UploadEntry[]>>();
      for (const entry of entries) {
        if (!entry.bucket.list) continue;
        let folders = groups.get(entry.bucket);
        if (!folders) groups.set(entry.bucket, folders = new Map());
        let group = folders.get(entry.folder);
        if (!group) folders.set(entry.folder, group = []);
        group.push(entry);
      }

      const listed = new Set<UploadEntry>();
      for (const [client, folders] of groups) {
        for (const [prefix, group] of folders) {
          if (group.length < 2) continue;
          const missing = new Map<string, UploadEntry[]>();
          for (const entry of group) {
            if (!queue.unsettled.has(entry)) continue;
            const id = entry.item.object!.objectId;
            let matches = missing.get(id);
            if (!matches) missing.set(id, matches = []);
            matches.push(entry);
          }
          let continuationToken: string | undefined;
          // Bound the pages spent on unrelated live objects in a shared prefix.
          const pages = Math.ceil(group.length / STATUS_PAGE_SIZE);
          for (let page = 0; page < pages && missing.size && !signal.aborted; page++) {
            const answer = await client.list!({ prefix, limit: STATUS_PAGE_SIZE, continuationToken, signal });
            if (answer.error !== null) break;
            for (const object of answer.data.items) {
              const matches = missing.get(object.objectId);
              if (!matches) continue;
              for (const entry of matches) {
                apply(entry, object);
                listed.add(entry);
              }
              missing.delete(object.objectId);
            }
            continuationToken = answer.data.nextContinuationToken;
            if (!continuationToken) break;
          }
        }
      }

      const remaining = entries.values();
      const worker = async () => {
        for (const entry of remaining) {
          if (signal.aborted) break;
          if (listed.has(entry) || !queue.unsettled.has(entry)) continue;
          const answer = await entry.bucket.get({ objectId: entry.item.object!.objectId }, { signal });
          if (answer.error === null) apply(entry, answer.data);
        }
      };
      const outcomes = await Promise.allSettled(
        Array.from({ length: Math.min(entries.length, BUCKET_STATUS_CONCURRENCY) }, worker),
      );
      for (const outcome of outcomes) {
        if (outcome.status === 'rejected') throw outcome.reason;
      }
    }).finally(() => {
      refreshRef.current = undefined;
      sync();
    });
    refreshRef.current = { controller, work };
    return work;
  }, [sync]);

  const queue = queueRef.current;
  const { loaded, total } = queue;
  const progress = useMemo(() => ({ loaded, total }), [loaded, total]);
  return {
    items: (queue.itemsSnapshot ??= queue.items.slice()),
    progress,
    settled: queue.queued.size === 0 && controllersRef.current.size === 0,
    textSettled: queue.textSettled === queue.items.length,
    add,
    retry,
    cancel: drop,
    remove: drop,
    refresh,
  };
}
