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
};

export type FileRef = { fileId: string };

export type UseFileUploadsOptions = {
  files: Pick<OaizFilesClient, 'upload'>;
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
};

const MSG_MAX_SERVER_SIZE = 'Max 30 MB';
const MSG_TYPE_NOT_SUPPORTED = 'This file type is not supported';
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

/**
 * Manages a bounded upload queue for run files over `oaiz.eventFiles`.
 * Run files are kept for 90 days; pass `fileRefs` to `events.publish` or `runs.start` and never
 * save a run file ID on a database row.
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
        .then(() =>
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
              const duplicate = entriesRef.current.some(
                (other) =>
                  other.item.id !== id &&
                  other.item.status === 'uploaded' &&
                  other.item.fileId === uploaded.fileId,
              );
              if (duplicate) {
                entriesRef.current.splice(index, 1);
              } else {
                target.item = {
                  ...target.item,
                  status: 'uploaded',
                  fileId: uploaded.fileId,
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
 * Reads one run file through `oaiz.eventFiles.blob` and returns a same-origin `blob:` URL.
 * Aborts in-flight requests and revokes the URL on unmount and whenever the reference changes.
 */
export function useFileUrl(
  files: Pick<OaizFilesClient, 'blob'>,
  ref: RunFileRef | null | undefined,
): UseFileUrlState {
  const fileId = ref?.fileId;
  const executionUuid =
    ref && 'executionUuid' in ref ? ref.executionUuid : undefined;
  const eventUuid = ref && 'eventUuid' in ref ? ref.eventUuid : undefined;
  const key = fileId
    ? `${fileId}${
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

  const [record, setRecord] = useState<FileUrlRecord>(EMPTY_FILE_URL_RECORD);

  useEffect(() => {
    if (!fileId || !key) {
      setRecord((current) =>
        current.key === null ? current : EMPTY_FILE_URL_RECORD,
      );
      return;
    }
    const runId = ++runIdRef.current;
    const controller = new AbortController();
    let cancelled = false;
    let objectUrl: string | null = null;

    const requestRef: RunFileRef =
      executionUuid !== undefined
        ? { fileId, executionUuid }
        : eventUuid !== undefined
          ? { fileId, eventUuid }
          : { fileId };

    void Promise.resolve()
      .then(() => filesRef.current.blob(requestRef, { signal: controller.signal }))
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
  }, [fileId, executionUuid, eventUuid, key]);

  if (!key || record.key !== key) {
    return { url: null, error: null };
  }
  return { url: record.url, error: record.error };
}
