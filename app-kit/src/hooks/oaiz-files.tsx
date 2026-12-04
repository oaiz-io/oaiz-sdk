import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { OaizError, OaizResponse } from '@oaiz/sdk';

export const DEFAULT_MAX_FILES = 50;
export const DEFAULT_MAX_FILE_SIZE = 30 * 1024 * 1024;
export const DEFAULT_UPLOAD_CONCURRENCY = 3;

export type UploadedRunFile = {
  fileId: string;
  name: string;
  contentType: string;
  size: number;
};

/** Metadata and short-lived read URL of a file stored on a managed database row. */
export type DatabaseFile = {
  id: string;
  name: string;
  contentType: string;
  size: number;
  readUrl: string;
};

/** A database file cell (with `readUrl`) or a reference carrying only `id`. */
export type DatabaseFileRef = {
  id: string;
  readUrl?: string;
};

export type FileUploadProgress = {
  loaded: number;
  total: number;
};

export type FileUploadRequestOptions = {
  name?: string;
  onProgress?: (progress: FileUploadProgress) => void;
  signal?: AbortSignal;
};

export type RunFileRef =
  | { fileId: string; executionUuid?: string; eventUuid?: never }
  | { fileId: string; eventUuid?: string; executionUuid?: never };

export type FileReadRequestOptions = {
  signal?: AbortSignal;
};

export type RunFileDownloadRef = RunFileRef & { name?: string };

export type DatabaseFileDownloadOptions = FileReadRequestOptions & {
  name?: string;
};

export type DatabaseFileDownloadTarget =
  | DatabaseFile
  | { id: string; name?: string; readUrl?: string }
  | string;

/** Structural client interface matching `@oaiz/sdk`'s `oaiz.eventFiles`. */
export interface OaizFilesClient {
  upload(
    file: Blob,
    options?: FileUploadRequestOptions,
  ): Promise<OaizResponse<UploadedRunFile>>;
  blob(
    ref: RunFileRef,
    options?: FileReadRequestOptions,
  ): Promise<OaizResponse<Blob>>;
  download(
    ref: RunFileDownloadRef,
    options?: FileReadRequestOptions,
  ): Promise<OaizResponse<null>>;
}

/** Structural client interface matching `@oaiz/sdk`'s `oaiz.files` / `oaiz.database(id).files`. */
export interface OaizDatabaseFilesClient {
  upload(
    file: Blob,
    options?: FileUploadRequestOptions,
  ): Promise<OaizResponse<DatabaseFile>>;
  get(
    id: string,
    options?: FileReadRequestOptions,
  ): Promise<OaizResponse<DatabaseFile>>;
  download(
    file: DatabaseFileDownloadTarget,
    options?: DatabaseFileDownloadOptions,
  ): Promise<OaizResponse<null>>;
}

export type FileUploadClient =
  | Pick<OaizFilesClient, 'upload'>
  | Pick<OaizDatabaseFilesClient, 'upload'>;

export type FileUploadStatus =
  | 'queued'
  | 'uploading'
  | 'uploaded'
  | 'error'
  | 'refused';

export type FileUploadItem = {
  id: string;
  name: string;
  size: number;
  mimeType?: string;
  status: FileUploadStatus;
  progress?: number;
  error?: string;
  fileId?: string;
  file?: DatabaseFile;
};

export type FileRef = { fileId: string };

export type UseFileUploadsOptions = {
  files: FileUploadClient;
  maxFiles?: number;
  maxSize?: number;
  accept?: string;
  concurrency?: number;
};

export type UseFileUploadsResult = {
  items: FileUploadItem[];
  fileRefs: FileRef[];
  ready: boolean;
  add: (picked: readonly File[] | FileList) => void;
  retry: (id: string) => void;
  cancel: (id: string) => void;
  remove: (id: string) => void;
};

export type UseFileUrlState = {
  url: string | null;
  error: OaizError | null;
  onError: () => void;
};

const MSG_MAX_SERVER_SIZE = 'Max 30 MB';
const MSG_TYPE_NOT_SUPPORTED = 'This file type is not supported';
const MSG_DATABASE_SIZE_LIMIT = 'Database size limit reached';
const MSG_EDIT_REQUIRED = 'Edit access is required to upload files';
const MSG_EMPTY_FILE = 'Empty files cannot be uploaded';
const MSG_UPLOAD_FAILED = 'Upload failed';

function formatSizeLimit(bytes: number): string {
  const mb = 1024 * 1024;
  if (bytes >= mb) {
    const value = bytes / mb;
    return `Max ${Number.isInteger(value) ? value : Number(value.toFixed(1))} MB`;
  }
  if (bytes >= 1024) {
    const value = bytes / 1024;
    return `Max ${Number.isInteger(value) ? value : Number(value.toFixed(1))} KB`;
  }
  return `Max ${bytes} B`;
}

function formatCountLimit(maxFiles: number): string {
  return maxFiles === 1 ? 'Up to 1 file' : `Up to ${maxFiles} files`;
}

function matchesAccept(file: File, accept: string): boolean {
  const entries = accept
    .split(',')
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);
  if (entries.length === 0) return true;
  const name = file.name.toLowerCase();
  const type = file.type.toLowerCase();
  return entries.some((entry) =>
    entry === '*/*'
      ? true
      : entry.startsWith('.')
        ? name.endsWith(entry)
        : entry.endsWith('/*')
          ? type.startsWith(entry.slice(0, -1))
          : type === entry,
  );
}

type UploadEntry = {
  item: FileUploadItem;
  file: File;
};

function isDatabaseFile(
  value: UploadedRunFile | DatabaseFile,
): value is DatabaseFile {
  return (
    'id' in value &&
    typeof value.id === 'string' &&
    'readUrl' in value &&
    typeof value.readUrl === 'string'
  );
}

function isDatabaseFileRef(
  ref: RunFileRef | DatabaseFileRef | null | undefined,
): ref is DatabaseFileRef {
  return ref != null && 'id' in ref && typeof ref.id === 'string';
}

function isDatabaseFilesClient(
  files: Pick<OaizFilesClient, 'blob'> | Pick<OaizDatabaseFilesClient, 'get'>,
): files is Pick<OaizDatabaseFilesClient, 'get'> {
  return 'get' in files && typeof files.get === 'function';
}

/**
 * Manages a bounded upload queue for database files (`oaiz.files` / `oaiz.database(id).files`)
 * or run files (`oaiz.eventFiles`).
 * For database files, save each uploaded item's `file` (or `file.id`) on a row.
 * For run files, pass `fileRefs` to `events.publish` or `runs.start` and never save a run file ID on a row.
 */
export function useFileUploads({
  files,
  maxFiles = DEFAULT_MAX_FILES,
  maxSize = DEFAULT_MAX_FILE_SIZE,
  accept,
  concurrency = DEFAULT_UPLOAD_CONCURRENCY,
}: UseFileUploadsOptions): UseFileUploadsResult {
  const [items, setItems] = useState<FileUploadItem[]>([]);
  const entriesRef = useRef<UploadEntry[]>([]);
  const controllersRef = useRef<Map<string, AbortController>>(new Map());
  const nextIdRef = useRef(0);
  const unmountedRef = useRef(false);
  const optionsRef = useRef({ files, maxFiles, maxSize, accept, concurrency });
  optionsRef.current = { files, maxFiles, maxSize, accept, concurrency };

  const sync = useCallback(() => {
    if (unmountedRef.current) return;
    setItems(entriesRef.current.map((entry) => entry.item));
  }, []);

  const pumpRef = useRef<() => void>(() => {});

  const startUpload = useCallback(
    (entry: UploadEntry) => {
      const id = entry.item.id;
      const controller = new AbortController();
      controllersRef.current.set(id, controller);
      entry.item = {
        ...entry.item,
        status: 'uploading',
        progress: 0,
        error: undefined,
      };

      void Promise.resolve()
        .then(
          (): Promise<
            OaizResponse<UploadedRunFile> | OaizResponse<DatabaseFile>
          > =>
            optionsRef.current.files.upload(entry.file, {
              signal: controller.signal,
              onProgress: ({ loaded, total }) => {
                if (
                  unmountedRef.current ||
                  controllersRef.current.get(id) !== controller
                ) {
                  return;
                }
                const target = entriesRef.current.find(
                  (current) => current.item.id === id,
                );
                if (!target || target.item.status !== 'uploading') return;
                const progress =
                  total > 0
                    ? Math.min(100, Math.max(0, Math.round((loaded / total) * 100)))
                    : undefined;
                if (target.item.progress === progress) return;
                target.item = { ...target.item, progress };
                sync();
              },
            }),
        )
        .then(
          (response) => {
            if (controllersRef.current.get(id) !== controller) return;
            controllersRef.current.delete(id);
            if (unmountedRef.current) return;

            const index = entriesRef.current.findIndex(
              (current) => current.item.id === id,
            );
            if (index === -1) {
              pumpRef.current();
              return;
            }
            const target = entriesRef.current[index]!;

            if (response.error === null) {
              const uploaded = response.data;
              const uploadedId = isDatabaseFile(uploaded)
                ? uploaded.id
                : uploaded.fileId;
              const duplicate = entriesRef.current.some(
                (other) =>
                  other.item.id !== id &&
                  other.item.status === 'uploaded' &&
                  other.item.fileId === uploadedId,
              );
              if (duplicate) {
                entriesRef.current.splice(index, 1);
              } else {
                target.item = {
                  ...target.item,
                  status: 'uploaded',
                  fileId: uploadedId,
                  file: isDatabaseFile(uploaded) ? uploaded : undefined,
                  size: uploaded.size,
                  mimeType: uploaded.contentType || target.item.mimeType,
                  progress: 100,
                  error: undefined,
                };
              }
            } else if (!controller.signal.aborted) {
              const code = response.error.code;
              if (response.status === 413 || code === 'file-too-large') {
                target.item = {
                  ...target.item,
                  status: 'refused',
                  progress: undefined,
                  error: MSG_MAX_SERVER_SIZE,
                };
              } else if (
                response.status === 415 ||
                code === 'file-type-not-allowed'
              ) {
                target.item = {
                  ...target.item,
                  status: 'refused',
                  progress: undefined,
                  error: MSG_TYPE_NOT_SUPPORTED,
                };
              } else if (code === 'storage-database-size-limit-exceeded') {
                target.item = {
                  ...target.item,
                  status: 'refused',
                  progress: undefined,
                  error: MSG_DATABASE_SIZE_LIMIT,
                };
              } else if (code === 'storage-database-edit-required') {
                target.item = {
                  ...target.item,
                  status: 'refused',
                  progress: undefined,
                  error: MSG_EDIT_REQUIRED,
                };
              } else if (code === 'empty-file-content') {
                target.item = {
                  ...target.item,
                  status: 'refused',
                  progress: undefined,
                  error: MSG_EMPTY_FILE,
                };
              } else {
                target.item = {
                  ...target.item,
                  status: 'error',
                  progress: undefined,
                  error: MSG_UPLOAD_FAILED,
                };
              }
            }

            pumpRef.current();
            sync();
          },
          () => {
            if (controllersRef.current.get(id) !== controller) return;
            controllersRef.current.delete(id);
            if (unmountedRef.current || controller.signal.aborted) return;

            const target = entriesRef.current.find(
              (current) => current.item.id === id,
            );
            if (target) {
              target.item = {
                ...target.item,
                status: 'error',
                progress: undefined,
                error: MSG_UPLOAD_FAILED,
              };
            }
            pumpRef.current();
            sync();
          },
        );
    },
    [sync],
  );

  pumpRef.current = () => {
    if (unmountedRef.current) return;
    const rawConcurrency = optionsRef.current.concurrency;
    const limit = Number.isFinite(rawConcurrency)
      ? Math.max(1, Math.floor(rawConcurrency))
      : DEFAULT_UPLOAD_CONCURRENCY;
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
    };
  }, []);

  const add = useCallback(
    (picked: readonly File[] | FileList) => {
      const list = Array.from(picked);
      if (list.length === 0) return;

      const {
        maxFiles: limitFiles,
        maxSize: limitSize,
        accept: accepted,
      } = optionsRef.current;

      let keptCount = entriesRef.current.filter(
        (entry) => entry.item.status !== 'refused',
      ).length;

      for (const file of list) {
        const id = `upload-${++nextIdRef.current}`;
        const base: Omit<FileUploadItem, 'status'> = {
          id,
          name: file.name,
          size: file.size,
          mimeType: file.type || undefined,
        };

        if (file.size > limitSize) {
          entriesRef.current.push({
            file,
            item: {
              ...base,
              status: 'refused',
              error: formatSizeLimit(limitSize),
            },
          });
        } else if (accepted && !matchesAccept(file, accepted)) {
          entriesRef.current.push({
            file,
            item: {
              ...base,
              status: 'refused',
              error: MSG_TYPE_NOT_SUPPORTED,
            },
          });
        } else if (keptCount >= limitFiles) {
          entriesRef.current.push({
            file,
            item: {
              ...base,
              status: 'refused',
              error: formatCountLimit(limitFiles),
            },
          });
        } else {
          keptCount += 1;
          entriesRef.current.push({
            file,
            item: {
              ...base,
              status: 'queued',
            },
          });
        }
      }

      pumpRef.current();
      sync();
    },
    [sync],
  );

  const drop = useCallback(
    (id: string) => {
      const controller = controllersRef.current.get(id);
      if (controller) {
        controllersRef.current.delete(id);
        controller.abort();
      }
      const next = entriesRef.current.filter((entry) => entry.item.id !== id);
      if (next.length === entriesRef.current.length) return;
      entriesRef.current = next;
      pumpRef.current();
      sync();
    },
    [sync],
  );

  const retry = useCallback(
    (id: string) => {
      const target = entriesRef.current.find((entry) => entry.item.id === id);
      if (!target || target.item.status !== 'error') return;
      target.item = {
        ...target.item,
        status: 'queued',
        progress: undefined,
        error: undefined,
      };
      pumpRef.current();
      sync();
    },
    [sync],
  );

  const fileRefs = useMemo<FileRef[]>(
    () =>
      items
        .filter(
          (item): item is FileUploadItem & { fileId: string } =>
            item.status === 'uploaded' && typeof item.fileId === 'string',
        )
        .map((item) => ({ fileId: item.fileId })),
    [items],
  );

  const ready = items.every((item) => item.status === 'uploaded');

  return {
    items,
    fileRefs,
    ready,
    add,
    retry,
    cancel: drop,
    remove: drop,
  };
}

type FileUrlRecord = {
  runId: number;
  key: string | null;
  url: string | null;
  error: OaizError | null;
};

const EMPTY_FILE_URL_RECORD: FileUrlRecord = {
  runId: 0,
  key: null,
  url: null,
  error: null,
};

/**
 * Resolves a display URL for a database file (`oaiz.files` / `oaiz.database(id).files`) or a run
 * file (`oaiz.eventFiles`).
 * - Database file with `readUrl`: returns `readUrl` immediately without a request, plus an
 *   `onError` handler that calls `files.get(ref.id)` once to refresh an expired token.
 * - Database file with `{ id }` only: resolves through `files.get(ref.id)` first.
 * - Run file: reads through `files.blob` and returns a same-origin `blob:` URL, revoking it on
 *   ref change or unmount.
 */
export function useFileUrl(
  files: Pick<OaizFilesClient, 'blob'>,
  ref: RunFileRef | null | undefined,
): UseFileUrlState;
export function useFileUrl(
  files: Pick<OaizDatabaseFilesClient, 'get'>,
  ref: DatabaseFileRef | null | undefined,
): UseFileUrlState;
export function useFileUrl(
  files: Pick<OaizFilesClient, 'blob'> | Pick<OaizDatabaseFilesClient, 'get'>,
  ref: RunFileRef | DatabaseFileRef | null | undefined,
): UseFileUrlState {
  const isDbRef = isDatabaseFileRef(ref);
  const dbId = isDbRef ? ref.id : undefined;
  const dbReadUrl = isDbRef && ref.readUrl ? ref.readUrl : undefined;
  const runFileId = !isDbRef ? ref?.fileId : undefined;
  const executionUuid =
    !isDbRef && ref && 'executionUuid' in ref ? ref.executionUuid : undefined;
  const eventUuid =
    !isDbRef && ref && 'eventUuid' in ref ? ref.eventUuid : undefined;

  const key = dbId
    ? `db\0${dbId}\0${dbReadUrl ?? ''}`
    : runFileId
      ? `run\0${runFileId}${
          executionUuid !== undefined
            ? `\0x:${executionUuid}`
            : eventUuid !== undefined
              ? `\0e:${eventUuid}`
              : ''
        }`
      : null;

  const filesRef = useRef(files);
  filesRef.current = files;
  const runIdRef = useRef(0);
  const currentRef = useRef({ key, dbId });
  currentRef.current = { key, dbId };
  const unmountedRef = useRef(false);
  const refreshAttemptedKeyRef = useRef<string | null>(null);
  const refreshControllerRef = useRef<AbortController | null>(null);

  const [record, setRecord] = useState<FileUrlRecord>(EMPTY_FILE_URL_RECORD);

  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
      refreshControllerRef.current?.abort();
      refreshControllerRef.current = null;
    };
  }, []);

  useEffect(() => {
    setRecord((previous) =>
      previous.key === null ? previous : EMPTY_FILE_URL_RECORD,
    );

    if (!key) {
      return () => {
        refreshControllerRef.current?.abort();
        refreshControllerRef.current = null;
        refreshAttemptedKeyRef.current = null;
      };
    }

    const runId = ++runIdRef.current;

    if (dbId) {
      if (dbReadUrl) {
        return () => {
          refreshControllerRef.current?.abort();
          refreshControllerRef.current = null;
          refreshAttemptedKeyRef.current = null;
        };
      }

      const client = filesRef.current;
      if (!isDatabaseFilesClient(client)) {
        return () => {
          refreshControllerRef.current?.abort();
          refreshControllerRef.current = null;
          refreshAttemptedKeyRef.current = null;
        };
      }

      const controller = new AbortController();
      let cancelled = false;

      void Promise.resolve()
        .then(() => client.get(dbId, { signal: controller.signal }))
        .then(
          (response) => {
            if (cancelled || controller.signal.aborted) return;
            if (response.error !== null) {
              refreshAttemptedKeyRef.current = key;
              setRecord({ runId, key, url: null, error: response.error });
              return;
            }
            setRecord({ runId, key, url: response.data.readUrl, error: null });
          },
          (cause: unknown) => {
            if (cancelled || controller.signal.aborted) return;
            refreshAttemptedKeyRef.current = key;
            setRecord({
              runId,
              key,
              url: null,
              error: {
                code: 'file-load-failed',
                message: cause instanceof Error ? cause.message : String(cause),
                hints: [],
              },
            });
          },
        );

      return () => {
        cancelled = true;
        controller.abort();
        refreshControllerRef.current?.abort();
        refreshControllerRef.current = null;
        refreshAttemptedKeyRef.current = null;
        setRecord((current) =>
          current.runId === runId ? EMPTY_FILE_URL_RECORD : current,
        );
      };
    }

    if (!runFileId || !('blob' in filesRef.current)) return;
    const controller = new AbortController();
    let cancelled = false;
    let objectUrl: string | null = null;

    const requestRef: RunFileRef =
      executionUuid !== undefined
        ? { fileId: runFileId, executionUuid }
        : eventUuid !== undefined
          ? { fileId: runFileId, eventUuid }
          : { fileId: runFileId };

    const runFilesClient = filesRef.current;
    void Promise.resolve()
      .then(() => runFilesClient.blob(requestRef, { signal: controller.signal }))
      .then(
        (response) => {
          if (cancelled || controller.signal.aborted) return;
          if (response.error !== null) {
            setRecord({ runId, key, url: null, error: response.error });
            return;
          }
          objectUrl = URL.createObjectURL(response.data);
          setRecord({ runId, key, url: objectUrl, error: null });
        },
        (cause: unknown) => {
          if (cancelled || controller.signal.aborted) return;
          setRecord({
            runId,
            key,
            url: null,
            error: {
              code: 'file-load-failed',
              message: cause instanceof Error ? cause.message : String(cause),
              hints: [],
            },
          });
        },
      );

    return () => {
      cancelled = true;
      controller.abort();
      if (objectUrl !== null) {
        URL.revokeObjectURL(objectUrl);
        objectUrl = null;
      }
      setRecord((current) =>
        current.runId === runId ? EMPTY_FILE_URL_RECORD : current,
      );
    };
  }, [dbId, dbReadUrl, runFileId, executionUuid, eventUuid, key]);

  const onError = useCallback(() => {
    const { key: activeKey, dbId: activeDbId } = currentRef.current;
    const client = filesRef.current;
    if (!activeKey || !activeDbId || !isDatabaseFilesClient(client)) return;
    if (refreshAttemptedKeyRef.current === activeKey) return;

    refreshAttemptedKeyRef.current = activeKey;
    refreshControllerRef.current?.abort();
    const controller = new AbortController();
    refreshControllerRef.current = controller;
    const runId = ++runIdRef.current;

    void Promise.resolve()
      .then(() => client.get(activeDbId, { signal: controller.signal }))
      .then(
        (response) => {
          if (
            unmountedRef.current ||
            controller.signal.aborted ||
            currentRef.current.key !== activeKey
          ) {
            return;
          }
          if (response.error !== null) {
            setRecord({ runId, key: activeKey, url: null, error: response.error });
            return;
          }
          setRecord({ runId, key: activeKey, url: response.data.readUrl, error: null });
        },
        (cause: unknown) => {
          if (
            unmountedRef.current ||
            controller.signal.aborted ||
            currentRef.current.key !== activeKey
          ) {
            return;
          }
          setRecord({
            runId,
            key: activeKey,
            url: null,
            error: {
              code: 'file-load-failed',
              message: cause instanceof Error ? cause.message : String(cause),
              hints: [],
            },
          });
        },
      );
  }, []);

  if (!key) {
    return { url: null, error: null, onError };
  }
  if (record.key === key) {
    return { url: record.url, error: record.error, onError };
  }
  if (dbReadUrl) {
    return { url: dbReadUrl, error: null, onError };
  }
  return { url: null, error: null, onError };
}
