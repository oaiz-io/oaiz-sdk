import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';

import {
  classifyFormFile,
  collectLeafItems,
  effectiveMaxFileBytes,
  formFileMediaType,
  ownEntry,
  parseFileValues,
  setOwnEntry,
  type FormDefinition,
  type FormFileCounts,
  type FormFileRefusal,
  type FormFileValue,
  type FormItem,
  type FormValues,
} from '../lib/form-logic';
import { DEFAULT_UPLOAD_CONCURRENCY } from './oaiz-files';

/** Uploads one file and resolves with the entry Core stored for it. */
export type FormFileUploader = (request: {
  file: File;
  itemKey: string;
  signal: AbortSignal;
  onProgress: (progress: { loaded: number; total: number }) => void;
}) => Promise<FormFileValue>;

export type FormFileUploadErrorCode =
  | 'file_too_large'
  | 'file_type_not_allowed'
  | 'file_details_not_removable'
  | 'file_daily_limit'
  | 'file_upload_failed';

/** Why an upload ended without a file. Any other error counts as `file_upload_failed`. */
export class FormFileUploadError extends Error {
  readonly code: FormFileUploadErrorCode;

  constructor(code: FormFileUploadErrorCode) {
    super(code);
    this.name = 'FormFileUploadError';
    this.code = code;
  }
}

/** The file field that holds an upload, with its row in a repeat group. */
export interface FormFileTarget {
  itemKey: string;
  row?: { group: string; index: number };
}

export interface FormFileUpload extends FormFileTarget {
  id: string;
  file: File;
  /** A `stopped` upload waits for Retry or Remove. A `refused` file is never sent. */
  status: 'queued' | 'uploading' | 'stopped' | 'refused';
  /** 0 to 100, or undefined until the first progress. */
  progress?: number;
  refusal?: FormFileRefusal;
}

/** Uploads of one answer, held beside its values and above the renderer. */
export interface FormFiles {
  /** Uploads that are not an answer yet, in the order they were picked. */
  uploads: readonly FormFileUpload[];
  /** Whether an upload waits, runs or has stopped. A refused file does not count. */
  pending: boolean;
  /**
   * Checks the picked files and uploads the ones that pass. `counts` holds the
   * files that count toward the limits already: stored ones and uploads for
   * which `waitsForUpload` is true.
   */
  add: (
    item: FormItem,
    target: FormFileTarget,
    picked: readonly File[],
    counts: FormFileCounts,
  ) => void;
  retry: (id: string) => void;
  /** Takes an upload out of the list and stops it when it runs. */
  remove: (id: string) => void;
  /** Drops the uploads of a removed repeat row and moves those of later rows. */
  removeRow: (group: string, index: number) => void;
  /** Whether this field, or this row's field, waits for an upload. */
  isPending: (itemKey: string, rowIndex?: number) => boolean;
  download?: (file: FormFileValue) => Promise<void>;
  isStored?: (file: FormFileValue) => boolean;
  /** Whether the answer names nobody, so each file question says what a file can tell. */
  anonymous?: boolean;
  /** Stops and forgets every upload. */
  reset: () => void;
  /** Keeps the uploads whose question is still a file question in `definition`. */
  retain: (definition: FormDefinition) => void;
}

export interface UseFormFilesOptions {
  /** Without it, a file that passes the checks is only listed, as in a preview. */
  upload?: FormFileUploader;
  download?: (file: FormFileValue) => Promise<void>;
  /**
   * Whether a file is on the stored answer, so it can be downloaded while the
   * answer is edited. Without it, only a read-only answer offers downloads.
   */
  isStored?: (file: FormFileValue) => boolean;
  /** Set it when the answer names nobody. Each file question then says what a file can tell. */
  anonymous?: boolean;
  /**
   * Adds a finished file to the newest values. `editedKey` is the key of the
   * changed answer: the field, or its repeat group.
   */
  onChange: (
    update: (values: FormValues) => FormValues,
    editedKey: string,
  ) => void;
}

interface UploadEntry {
  upload: FormFileUpload;
  maxBytes: number;
  controller?: AbortController;
}

/** Whether the upload can still become a file of the answer. */
export function waitsForUpload(upload: FormFileUpload): boolean {
  return upload.status !== 'refused';
}

function appendFile(
  values: FormValues,
  target: FormFileTarget,
  file: FormFileValue,
): FormValues {
  const append = (record: Readonly<Record<string, unknown>>) => {
    const next = { ...record };
    const files = parseFileValues(ownEntry(record, target.itemKey)) ?? [];
    setOwnEntry(next, target.itemKey, [...files, file]);
    return next;
  };
  if (!target.row) return append(values);
  const { group, index } = target.row;
  const rows: unknown = ownEntry(values, group);
  const row: unknown = Array.isArray(rows) ? rows[index] : undefined;
  if (row === null || typeof row !== 'object') return values;
  const nextRows = [...(rows as unknown[])];
  nextRows[index] = append(row as Record<string, unknown>);
  const next = { ...values };
  setOwnEntry(next, group, nextRows);
  return next;
}

/**
 * Uploads the files of a form answer, at most three at a time. Keep it beside
 * the answer's values, above `FormRenderer`, so a new renderer keeps running
 * uploads. Each finished file is added to the newest values in the same render
 * that takes its upload out of the list.
 */
export function useFormFiles(options: UseFormFilesOptions): FormFiles {
  const { anonymous, download, isStored } = options;
  const [uploads, setUploads] = useState<readonly FormFileUpload[]>([]);
  const entries = useRef<UploadEntry[]>([]);
  const nextId = useRef(0);
  const optionsRef = useRef(options);
  optionsRef.current = options;

  const publish = useCallback(() => {
    setUploads(entries.current.map((entry) => entry.upload));
  }, []);

  const startQueued = useCallback(() => {
    const start = (entry: UploadEntry) => {
      const controller = new AbortController();
      const { id, file, itemKey } = entry.upload;
      entry.controller = controller;
      entry.upload = { ...entry.upload, status: 'uploading' };
      const isCurrent = () =>
        !controller.signal.aborted && entry.controller === controller;

      void Promise.resolve()
        .then(() => {
          const upload = optionsRef.current.upload;
          if (!upload) throw new FormFileUploadError('file_upload_failed');
          return upload({
            file,
            itemKey,
            signal: controller.signal,
            onProgress: ({ loaded, total }) => {
              if (!isCurrent()) return;
              const progress =
                total > 0
                  ? Math.min(100, Math.max(0, Math.round((loaded / total) * 100)))
                  : undefined;
              if (entry.upload.progress === progress) return;
              entry.upload = { ...entry.upload, progress };
              publish();
            },
          });
        })
        .then(
          (value) => {
            if (!isCurrent()) return;
            const target = entry.upload;
            entries.current = entries.current.filter(
              (other) => other.upload.id !== id,
            );
            startQueued();
            // An edit handler builds its next values from the last render, so
            // the finished file must be on screen before the next event runs.
            flushSync(() => {
              optionsRef.current.onChange(
                (values) => appendFile(values, target, value),
                target.row?.group ?? target.itemKey,
              );
              publish();
            });
          },
          (error: unknown) => {
            if (!isCurrent()) return;
            entry.controller = undefined;
            const code =
              error instanceof FormFileUploadError
                ? error.code
                : 'file_upload_failed';
            entry.upload = {
              ...entry.upload,
              progress: undefined,
              ...(code === 'file_upload_failed'
                ? { status: 'stopped' }
                : {
                    status: 'refused',
                    refusal:
                      code === 'file_too_large'
                        ? { code, limit: entry.maxBytes }
                        : { code },
                  }),
            };
            startQueued();
            publish();
          },
        );
    };

    let free =
      DEFAULT_UPLOAD_CONCURRENCY -
      entries.current.filter(({ upload }) => upload.status === 'uploading')
        .length;
    for (const entry of entries.current) {
      if (free <= 0) return;
      if (entry.upload.status !== 'queued') continue;
      free -= 1;
      start(entry);
    }
  }, [publish]);

  /** Keeps the entries for which `keep` is true and stops the other ones. */
  const filterEntries = useCallback(
    (keep: (entry: UploadEntry) => boolean) => {
      const kept: UploadEntry[] = [];
      const dropped: UploadEntry[] = [];
      for (const entry of entries.current) {
        (keep(entry) ? kept : dropped).push(entry);
      }
      if (dropped.length === 0) return;
      entries.current = kept;
      for (const entry of dropped) entry.controller?.abort();
      startQueued();
    },
    [startQueued],
  );

  const add = useCallback<FormFiles['add']>(
    (item, target, picked, counted) => {
      const counts = { ...counted };
      const local: FormFileValue[] = [];
      for (const file of picked) {
        const refusal = classifyFormFile(item, file, counts);
        if (!refusal) {
          counts.field += 1;
          counts.answer += 1;
          counts.answerBytes += file.size;
        }
        if (!refusal && !optionsRef.current.upload) {
          local.push({
            fileId: crypto.randomUUID(),
            name: file.name,
            size: file.size,
            mediaType: formFileMediaType(item, file.name),
          });
          continue;
        }
        entries.current = [
          ...entries.current,
          {
            maxBytes: effectiveMaxFileBytes(item),
            upload: {
              ...target,
              id: `upload-${nextId.current++}`,
              file,
              status: refusal ? 'refused' : 'queued',
              ...(refusal ? { refusal } : {}),
            },
          },
        ];
      }
      if (local.length > 0) {
        optionsRef.current.onChange(
          (values) =>
            local.reduce(
              (next, file) => appendFile(next, target, file),
              values,
            ),
          target.row?.group ?? target.itemKey,
        );
      }
      startQueued();
      publish();
    },
    [publish, startQueued],
  );

  const retry = useCallback(
    (id: string) => {
      const entry = entries.current.find((other) => other.upload.id === id);
      if (entry?.upload.status !== 'stopped') return;
      entry.upload = { ...entry.upload, status: 'queued' };
      startQueued();
      publish();
    },
    [publish, startQueued],
  );

  const remove = useCallback(
    (id: string) => {
      filterEntries((entry) => entry.upload.id !== id);
      publish();
    },
    [filterEntries, publish],
  );

  const removeRow = useCallback(
    (group: string, index: number) => {
      filterEntries(
        ({ upload }) =>
          upload.row?.group !== group || upload.row.index !== index,
      );
      for (const entry of entries.current) {
        const { row } = entry.upload;
        if (row?.group !== group || row.index < index) continue;
        entry.upload = {
          ...entry.upload,
          row: { group, index: row.index - 1 },
        };
      }
      publish();
    },
    [filterEntries, publish],
  );

  const isPending = useCallback(
    (itemKey: string, rowIndex?: number) =>
      entries.current.some(
        ({ upload }) =>
          waitsForUpload(upload) &&
          upload.itemKey === itemKey &&
          upload.row?.index === rowIndex,
      ),
    [],
  );

  const reset = useCallback(() => {
    filterEntries(() => false);
    publish();
  }, [filterEntries, publish]);

  const retain = useCallback(
    (definition: FormDefinition) => {
      const fields = new Map<string, FormItem | undefined>();
      for (const page of definition.pages) {
        for (const item of collectLeafItems(page.items)) {
          if (item.type === 'file') fields.set(item.key, undefined);
          if (item.type !== 'group') continue;
          for (const child of collectLeafItems(item.items ?? [])) {
            if (child.type === 'file') fields.set(child.key, item);
          }
        }
      }
      filterEntries(({ upload }) => {
        if (!fields.has(upload.itemKey)) return false;
        const group = fields.get(upload.itemKey);
        if (group?.key !== upload.row?.group) return false;
        return !upload.row || upload.row.index < (group?.repeat?.max ?? 0);
      });
      publish();
    },
    [filterEntries, publish],
  );

  useEffect(
    () => () => {
      for (const entry of entries.current) entry.controller?.abort();
    },
    [],
  );

  return useMemo(
    () => ({
      uploads,
      pending: uploads.some(waitsForUpload),
      add,
      retry,
      remove,
      removeRow,
      isPending,
      ...(download ? { download } : {}),
      ...(isStored ? { isStored } : {}),
      ...(anonymous ? { anonymous } : {}),
      reset,
      retain,
    }),
    [
      uploads,
      add,
      retry,
      remove,
      removeRow,
      isPending,
      download,
      isStored,
      anonymous,
      reset,
      retain,
    ],
  );
}

/**
 * Stops the browser from opening a file that is dropped beside a drop zone,
 * because it can open the file in place of the form and its answers.
 */
export function useIgnoreStrayFileDrops(): void {
  useEffect(() => {
    const ignore = (event: DragEvent) => {
      // A drop zone has taken the event, or text is dragged into a field.
      if (event.defaultPrevented || !event.dataTransfer) return;
      if (!event.dataTransfer.types.includes('Files')) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'none';
    };
    document.addEventListener('dragover', ignore);
    document.addEventListener('drop', ignore);
    return () => {
      document.removeEventListener('dragover', ignore);
      document.removeEventListener('drop', ignore);
    };
  }, []);
}
