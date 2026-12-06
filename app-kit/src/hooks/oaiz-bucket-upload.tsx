import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

/** Largest file one bucket upload accepts; the client sends a file over its single-request limit in parts. */
export const BUCKET_UPLOAD_MAX_FILE_BYTES = 2048 * 1024 * 1024;
export const BUCKET_UPLOAD_CONCURRENCY = 3;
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
  items: BucketUploadItem[];
  /** Bytes sent and bytes to send over every file that is not refused. */
  progress: BucketUploadProgress;
  /** No file is queued or uploading. */
  settled: boolean;
  /** Every file is uploaded and no uploaded file's text status is pending or extracting. */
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
  /** Reads the current text status of every uploaded file whose status is not final. */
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
  file: File;
  resumable?: boolean;
  settle?: Settle;
};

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
  const [items, setItems] = useState<BucketUploadItem[]>([]);
  const entriesRef = useRef<UploadEntry[]>([]);
  const controllersRef = useRef<Map<string, AbortController>>(new Map());
  const nextIdRef = useRef(0);
  const unmountedRef = useRef(false);
  const optionsRef = useRef({ bucket, bucketId, prefix, maxSize, concurrency });
  optionsRef.current = { bucket, bucketId, prefix, maxSize, concurrency };

  const sync = useCallback(() => {
    if (unmountedRef.current) return;
    setItems(entriesRef.current.map((entry) => entry.item));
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
    entriesRef.current = entriesRef.current.filter((item) => item !== entry);
  }, [finish]);

  const startUpload = useCallback(
    (entry: UploadEntry) => {
      const id = entry.item.id;
      const controller = new AbortController();
      entry.resumable = false;
      controllersRef.current.set(id, controller);
      entry.item = {
        ...entry.item,
        status: 'uploading',
        progress: { loaded: 0, total: entry.file.size },
        percent: 0,
        error: undefined,
      };
      const current = () => controllersRef.current.get(id) === controller;

      void Promise.resolve()
        .then(() =>
          entry.bucket.upload(entry.item.path, entry.file, {
            name: entry.item.name,
            signal: controller.signal,
            onResumableUpload: () => {
              if (current()) entry.resumable = true;
            },
            onProgress: (report) => {
              if (unmountedRef.current || !current()) return;
              if (entry.item.status !== 'uploading') return;
              const progress = fileProgress(entry.item.progress, entry.file.size, report);
              entry.item = { ...entry.item, progress, percent: percentOf(progress) };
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
              entry.item = {
                ...entry.item,
                bucketId: object.bucketId,
                status: 'uploaded',
                size: object.size,
                mimeType: object.contentType || entry.item.mimeType,
                progress: { loaded: object.size, total: object.size },
                percent: 100,
                object,
                textStatus: object.textStatus,
                error: undefined,
              };
              finish(entry, object);
            } else {
              const check = COMPLETION_TO_CHECK.get(response.error.code);
              if (check) {
                entry.item = { ...entry.item, status: 'check', percent: undefined, error: check };
                finish(entry, new Error(check));
              } else if (controller.signal.aborted) {
                removeEntry(entry);
              } else {
                const refusal = refusalFor(response.status, response.error.code);
                entry.item = {
                  ...entry.item,
                  status: refusal ? 'refused' : 'error',
                  percent: undefined,
                  error: refusal ?? MSG_UPLOAD_FAILED,
                };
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
              entry.item = {
                ...entry.item,
                status: 'error',
                percent: undefined,
                error: MSG_UPLOAD_FAILED,
              };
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
      const next = entriesRef.current.find(
        (entry) => entry.item.status === 'queued',
      );
      if (!next) break;
      startUpload(next);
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
      for (const entry of entriesRef.current) {
        finish(entry, new Error(MSG_CANCELLED));
      }
    };
  }, [finish]);

  const add = useCallback(
    (entries: Iterable<BucketUploadEntry> | FileList) => {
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
          entry.item = { ...entry.item, status: 'refused', error: message };
          finish(entry, new Error(message));
        } else if (taken.has(destination)) {
          const message = REFUSALS[PATH_DUPLICATE]!;
          entry.item = { ...entry.item, status: 'refused', error: message };
          finish(entry, new Error(message));
        } else {
          taken.add(destination);
        }
        entriesRef.current.push(entry);
      }
      pumpRef.current();
      sync();
      return Promise.allSettled(results);
    },
    [finish, sync],
  );

  const drop = useCallback(
    (id: string) => {
      const target = entriesRef.current.find((entry) => entry.item.id === id);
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
      const target = entriesRef.current.find((entry) => entry.item.id === id);
      if (!target || target.item.status !== 'error') return;
      target.item = {
        ...target.item,
        status: 'queued',
        progress: { loaded: 0, total: target.file.size },
        percent: undefined,
        error: undefined,
      };
      pumpRef.current();
      sync();
    },
    [sync],
  );

  const refresh = useCallback(async () => {
    const unsettled = entriesRef.current.filter(
      (entry) =>
        entry.item.status === 'uploaded' &&
        entry.item.object !== undefined &&
        UNSETTLED_TEXT_STATUSES.includes(entry.item.textStatus ?? ''),
    );
    await Promise.all(
      unsettled.map(async (entry) => {
        const objectId = entry.item.object!.objectId;
        const answer = await entry.bucket.get({ objectId });
        if (answer.error !== null || unmountedRef.current) return;
        if (!entriesRef.current.includes(entry)) return;
        entry.item = {
          ...entry.item,
          object: answer.data,
          textStatus: answer.data.textStatus,
        };
      }),
    );
    sync();
  }, [sync]);

  const progress = useMemo<BucketUploadProgress>(
    () =>
      items
        .filter((item) => item.status !== 'refused')
        .reduce(
          (sum, item) => ({
            loaded: sum.loaded + item.progress.loaded,
            total: sum.total + item.progress.total,
          }),
          { loaded: 0, total: 0 },
        ),
    [items],
  );

  const settled = items.every(
    (item) => item.status !== 'queued' && item.status !== 'uploading',
  );
  const textSettled = items.every(
    (item) =>
      item.status === 'uploaded' &&
      !UNSETTLED_TEXT_STATUSES.includes(item.textStatus ?? ''),
  );

  return {
    items,
    progress,
    settled,
    textSettled,
    add,
    retry,
    cancel: drop,
    remove: drop,
    refresh,
  };
}
