import { useLayoutEffect, useRef, type ReactNode } from 'react';

import {
  waitsForUpload,
  type FormFiles,
  type FormFileUpload,
} from '../hooks/form-files';
import {
  effectiveFileAccept,
  effectiveMaxFileBytes,
  effectiveMaxFileCount,
  FORM_FILE_KINDS,
  formFileAccept,
  formFileFormatNames,
  formFileMediaType,
  isAcceptedFileKind,
  isMissingFile,
  parseFileValues,
  type FormFileCounts,
  type FormFileKind,
  type FormFileRefusal,
  type FormFileValue,
  type FormItem,
} from '../lib/form-logic';
import { formatFileSize } from '../lib/format';
import {
  AttachmentList,
  FileUpload,
  type Attachment,
  type AttachmentLabels,
} from './file-upload';

type FileRules = Pick<FormItem, 'accept' | 'maxBytes' | 'maxCount'>;

export interface FormFileFieldMessages extends AttachmentLabels {
  chooseFile: string;
  chooseFiles: string;
  dropFile: string;
  dropFiles: string;
  /** Name for a file that is gone and whose name Core does not have. */
  unnamedFile: string;
  /** The question's types, number and size, such as "PDF or image, up to 3 files, 10 MB each." */
  rules: (item: FileRules) => string;
  /** The types that can be uploaded, or their exact formats. */
  typeNotAllowed: (item: FileRules, exactFormats: boolean) => string;
  /** For a file of an accepted type whose content was refused. */
  contentNotAccepted: string;
  /** The same for a text file, which is refused for its encoding or for markup. */
  textNotAccepted: string;
  fileEmpty: string;
  /** Beside `rules` of a photo question when the answer names nobody. */
  photoDetails: string;
  /** The same for a question that takes other files. */
  documentAuthor: string;
  /** For a photo that Core refused because its details cannot be removed. */
  photoDetailsNotRemovable: string;
  /** For a file that Core refused because the form has taken its files for the day. */
  fileDailyLimit: string;
}

function kindNames(
  item: FileRules,
  names: Readonly<Record<FormFileKind, string>>,
): string[] {
  const accepted = effectiveFileAccept(item);
  return FORM_FILE_KINDS.filter((kind) => accepted.includes(kind)).map(
    (kind) => names[kind],
  );
}

function joinOr(names: readonly string[], locale: string): string {
  return new Intl.ListFormat(locale, { type: 'disjunction' }).format(names);
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

const ENGLISH_KINDS: Readonly<Record<FormFileKind, string>> = {
  pdf: 'PDF',
  image: 'image',
  word: 'Word',
  excel: 'Excel',
  powerpoint: 'PowerPoint',
  text: 'text',
};

const SWEDISH_KINDS: Readonly<Record<FormFileKind, string>> = {
  ...ENGLISH_KINDS,
  image: 'bild',
};

export const DEFAULT_FORM_FILE_FIELD_MESSAGES: FormFileFieldMessages = {
  list: 'Files',
  queued: 'Waiting to upload',
  uploading: 'Uploading…',
  uploaded: 'Uploaded',
  failed: 'The upload stopped. Try again.',
  empty: 'No files.',
  cancelText: 'Cancel',
  removeText: 'Remove',
  retryText: 'Retry',
  remove: (name) => `Remove ${name}`,
  cancel: (name) => `Cancel upload of ${name}`,
  retry: (name) => `Retry ${name}`,
  progress: (name) => `Upload progress for ${name}`,
  preview: (name) => `Preview ${name}`,
  previewLoading: 'Loading preview…',
  previewFailed: 'Preview unavailable.',
  close: 'Close',
  download: (name) => `Download ${name}`,
  downloadText: 'Download',
  downloading: 'Downloading…',
  downloadFailed: 'Download failed. Try again.',
  chooseFile: 'Choose file',
  chooseFiles: 'Choose files',
  dropFile: 'or drop a file here',
  dropFiles: 'or drop files here',
  unnamedFile: 'Unnamed file',
  rules: (item) => {
    const kinds = capitalize(joinOr(kindNames(item, ENGLISH_KINDS), 'en-GB'));
    const size = formatFileSize(effectiveMaxFileBytes(item), {
      locale: 'en',
      limit: true,
    });
    const count = effectiveMaxFileCount(item);
    return count === 1
      ? `${kinds}, 1 file, up to ${size}.`
      : `${kinds}, up to ${count} files, ${size} each.`;
  },
  typeNotAllowed: (item, exactFormats) =>
    exactFormats
      ? `You can upload these files: ${joinOr(formFileFormatNames(item), 'en-GB')}.`
      : `You can upload ${joinOr(kindNames(item, ENGLISH_KINDS), 'en-GB')} files.`,
  contentNotAccepted:
    'We could not accept this file. It may have a password, be damaged or contain macros. Save a new copy and try again.',
  textNotAccepted:
    'We could not accept this file. Save it as plain text or CSV in UTF-8 and try again.',
  fileEmpty: 'The file is empty.',
  photoDetails: 'We remove the place and camera details.',
  documentAuthor:
    "A document can hold its author's name and details about its photos.",
  photoDetailsNotRemovable:
    'We cannot remove the place and camera details from this photo. Take the photo again, or send it as PNG.',
  fileDailyLimit: 'This form cannot take more files today. Try again tomorrow.',
};

export const SWEDISH_FORM_FILE_FIELD_MESSAGES: FormFileFieldMessages = {
  list: 'Filer',
  queued: 'Väntar på uppladdning',
  uploading: 'Laddar upp…',
  uploaded: 'Uppladdad',
  failed: 'Uppladdningen avbröts. Försök igen.',
  empty: 'Inga filer.',
  cancelText: 'Avbryt',
  removeText: 'Ta bort',
  retryText: 'Försök igen',
  remove: (name) => `Ta bort ${name}`,
  cancel: (name) => `Avbryt uppladdningen av ${name}`,
  retry: (name) => `Försök igen med ${name}`,
  progress: (name) => `Uppladdning av ${name}`,
  preview: (name) => `Förhandsgranska ${name}`,
  previewLoading: 'Laddar förhandsgranskningen…',
  previewFailed: 'Förhandsgranskningen är inte tillgänglig.',
  close: 'Stäng',
  download: (name) => `Ladda ned ${name}`,
  downloadText: 'Ladda ned',
  downloading: 'Laddar ned…',
  downloadFailed: 'Nedladdningen misslyckades. Försök igen.',
  chooseFile: 'Välj fil',
  chooseFiles: 'Välj filer',
  dropFile: 'eller släpp en fil här',
  dropFiles: 'eller släpp filer här',
  unnamedFile: 'Fil utan namn',
  rules: (item) => {
    const kinds = capitalize(joinOr(kindNames(item, SWEDISH_KINDS), 'sv'));
    const size = formatFileSize(effectiveMaxFileBytes(item), {
      locale: 'sv',
      limit: true,
    });
    const count = effectiveMaxFileCount(item);
    return count === 1
      ? `${kinds}, 1 fil, högst ${size}.`
      : `${kinds}, högst ${count} filer, ${size} per fil.`;
  },
  typeNotAllowed: (item, exactFormats) =>
    exactFormats
      ? `Du kan ladda upp de här filerna: ${joinOr(formFileFormatNames(item), 'sv')}.`
      : `Du kan ladda upp filer av typen ${joinOr(kindNames(item, SWEDISH_KINDS), 'sv')}.`,
  contentNotAccepted:
    'Vi kunde inte ta emot filen. Den kan ha ett lösenord, vara skadad eller innehålla makron. Spara en ny kopia och försök igen.',
  textNotAccepted:
    'Vi kunde inte ta emot filen. Spara den som vanlig text eller CSV i UTF-8 och försök igen.',
  fileEmpty: 'Filen är tom.',
  photoDetails: 'Vi tar bort uppgifter om plats och kamera.',
  documentAuthor:
    'Ett dokument kan innehålla författarens namn och uppgifter om sina bilder.',
  photoDetailsNotRemovable:
    'Vi kan inte ta bort uppgifterna om plats och kamera från den här bilden. Ta bilden igen eller skicka den som PNG.',
  fileDailyLimit:
    'Formuläret kan inte ta emot fler filer idag. Försök igen i morgon.',
};

/** The rule text of a file question, with what a file can tell when the answer names nobody. */
export function formFileHint(
  item: FileRules,
  messages: FormFileFieldMessages,
  anonymous = false,
): string {
  const accepted = effectiveFileAccept(item);
  return [
    messages.rules(item),
    anonymous && accepted.includes('image') && messages.photoDetails,
    anonymous &&
      accepted.some((kind) => kind !== 'image') &&
      messages.documentAuthor,
  ]
    .filter(Boolean)
    .join(' ');
}

export interface FormFileFieldProps {
  id: string;
  labelledBy: string;
  describedBy?: string;
  item: FormItem;
  value: unknown;
  onChange: (files: FormFileValue[]) => void;
  onBlur?: () => void;
  /** Uploads and downloads of the answer. Without it, the field only lists its files. */
  files?: FormFiles;
  row?: { group: string; index: number };
  /** Files and waiting uploads of the whole answer, for the limits of one answer. */
  answerFiles?: Pick<FormFileCounts, 'answer' | 'answerBytes'>;
  readOnly?: boolean;
  disabled?: boolean;
  /** Text for a refused file, in the author's words when the question has them. */
  refusalNode: (
    refusal: Exclude<
      FormFileRefusal,
      {
        code: 'file_empty' | 'file_details_not_removable' | 'file_daily_limit';
      }
    >,
    typeNotAllowed: string,
  ) => ReactNode;
  missingText: string;
  messages?: Partial<FormFileFieldMessages>;
  /** Locale for the file sizes. */
  locale?: string;
  chromeLang?: string;
  chromeDir?: 'ltr' | 'rtl';
}

const UPLOAD_STATUS: Readonly<
  Record<FormFileUpload['status'], Attachment['status']>
> = {
  queued: 'queued',
  uploading: 'uploading',
  stopped: 'error',
  refused: 'refused',
};

/** The files of one question: the picker, then stored files and uploads in one list. */
export function FormFileField({
  id,
  labelledBy,
  describedBy,
  item,
  value,
  onChange,
  onBlur,
  files,
  row,
  answerFiles,
  readOnly = false,
  disabled = false,
  refusalNode,
  missingText,
  messages: messageOverrides,
  locale,
  chromeLang,
  chromeDir,
}: FormFileFieldProps) {
  const messages: FormFileFieldMessages = {
    ...DEFAULT_FORM_FILE_FIELD_MESSAGES,
    ...messageOverrides,
  };
  const container = useRef<HTMLDivElement>(null);
  const focused = useRef<Element | null>(null);
  const stored = parseFileValues(value) ?? [];
  const editable = files !== undefined && !readOnly;
  const uploads = editable
    ? files.uploads.filter(
        (upload) =>
          upload.itemKey === item.key && upload.row?.index === row?.index,
      )
    : [];
  const storedId = (index: number) => `file-${index}-${stored[index]!.fileId}`;

  function refusalText(upload: FormFileUpload): ReactNode {
    if (!upload.refusal) return undefined;
    if (upload.refusal.code === 'file_empty') return messages.fileEmpty;
    if (upload.refusal.code === 'file_details_not_removable') {
      return messages.photoDetailsNotRemovable;
    }
    if (upload.refusal.code === 'file_daily_limit') {
      return messages.fileDailyLimit;
    }
    const mediaType = formFileMediaType(item, upload.file.name);
    if (mediaType === undefined) {
      return refusalNode(
        upload.refusal,
        messages.typeNotAllowed(item, isAcceptedFileKind(item, upload.file)),
      );
    }
    return refusalNode(
      upload.refusal,
      mediaType.startsWith('text/')
        ? messages.textNotAccepted
        : messages.contentNotAccepted,
    );
  }

  const attachments: Attachment[] = [
    ...stored.map((file, index): Attachment => ({
      id: storedId(index),
      name: file.name ?? messages.unnamedFile,
      size: file.size,
      mimeType: file.mediaType,
      ...(isMissingFile(file)
        ? { status: 'refused', error: missingText }
        : editable
          ? {
              status: 'uploaded',
              downloadable: files.isStored?.(file) ?? false,
            }
          : {}),
    })),
    ...uploads.map((upload): Attachment => ({
      id: upload.id,
      name: upload.file.name,
      size: upload.file.size || undefined,
      mimeType: upload.file.type,
      status: UPLOAD_STATUS[upload.status],
      progress: upload.progress,
      error: refusalText(upload),
    })),
  ];

  /** Keeps keyboard focus in the field when the pressed button goes away. */
  function focusPicker() {
    container.current?.querySelector<HTMLElement>('button')?.focus();
  }

  // An upload that ends takes its Cancel button away without a key press.
  useLayoutEffect(() => {
    if (!focused.current || focused.current.isConnected) return;
    focused.current = null;
    focusPicker();
  });

  function remove(attachmentId: string) {
    const index = stored.findIndex((_, at) => storedId(at) === attachmentId);
    if (index >= 0) onChange(stored.filter((_, at) => at !== index));
    else files?.remove(attachmentId);
    focusPicker();
  }

  const download = files?.download;
  const single = effectiveMaxFileCount(item) === 1;
  const canEdit = editable && !disabled;
  const fieldCount = stored.length + uploads.filter(waitsForUpload).length;

  return (
    <div
      ref={container}
      id={id}
      role="group"
      aria-labelledby={labelledBy}
      aria-describedby={describedBy}
      lang={chromeLang}
      dir={chromeDir}
      tabIndex={-1}
      onFocus={(event) => {
        focused.current = event.target;
        if (event.target === event.currentTarget) focusPicker();
      }}
      onBlur={(event) => {
        focused.current = null;
        // The native picker takes focus from the window, not from the field.
        if (
          event.currentTarget.contains(event.relatedTarget) ||
          event.currentTarget.contains(document.activeElement) ||
          files?.isPending(item.key, row?.index)
        ) {
          return;
        }
        onBlur?.();
      }}
      className="flex min-w-0 flex-col gap-inline outline-none"
    >
      {editable && (
        <FileUpload
          labelledBy={labelledBy}
          describedBy={describedBy}
          unchecked
          accept={formFileAccept(item)}
          multiple={!single}
          disabled={disabled}
          labels={{
            choose: single ? messages.chooseFile : messages.chooseFiles,
            drop: single ? messages.dropFile : messages.dropFiles,
          }}
          onFiles={(picked) =>
            files.add(item, { itemKey: item.key, row }, picked, {
              field: fieldCount,
              answer: answerFiles?.answer ?? fieldCount,
              answerBytes: answerFiles?.answerBytes ?? 0,
            })
          }
        />
      )}
      {(attachments.length > 0 || !editable) && (
        <AttachmentList
          attachments={attachments}
          labels={messages}
          locale={locale}
          onRemove={canEdit ? remove : undefined}
          onCancel={canEdit ? remove : undefined}
          onRetry={
            canEdit
              ? (uploadId) => {
                  files.retry(uploadId);
                  focusPicker();
                }
              : undefined
          }
          onDownload={
            download
              ? (attachmentId) => {
                  const file = stored.find(
                    (_, at) => storedId(at) === attachmentId,
                  );
                  return file ? download(file) : Promise.resolve();
                }
              : undefined
          }
        />
      )}
    </div>
  );
}
