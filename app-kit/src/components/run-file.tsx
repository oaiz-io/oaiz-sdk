import { useRef, useState } from 'react';
import {
  Download,
  ExternalLink,
  File,
  FileAudio,
  FileImage,
  FileSpreadsheet,
  FileText,
  FileVideo,
} from 'lucide-react';
import {
  useFileUrl,
  type OaizFilesClient,
  type RunFileRef,
} from '../hooks/oaiz-files';
import { cn } from '../lib/utils';
import { Button } from './ui/button';
import { Skeleton } from './ui/skeleton';
import { Text } from './ui/text';

export type RunFileDescriptor = RunFileRef & {
  name: string;
  contentType: string;
  size: number;
};

export type RunFileKind = 'image' | 'open' | 'download';

const INLINE_IMAGE_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
]);

// SVG and HTML markup can carry scripts; never render them inline or open them in the app origin.
const DOWNLOAD_ONLY_TYPES = new Set([
  'image/svg+xml',
  'text/html',
  'application/xhtml+xml',
]);

const MIME_ESSENCE = /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/;

/**
 * Classifies how `RunFile` presents one MIME type:
 * - `'image'`: PNG, JPEG, WebP and GIF render inline through `useFileUrl`.
 * - `'open'`: PDF, safe text, audio and video open in a new tab on a `blob:` URL.
 * - `'download'`: every other type, SVG and HTML included, only downloads.
 */
export function runFileKind(contentType: string): RunFileKind {
  const essence = contentType.split(';', 1)[0]?.trim().toLowerCase() ?? '';
  if (!MIME_ESSENCE.test(essence)) return 'download';
  if (INLINE_IMAGE_TYPES.has(essence)) return 'image';
  if (DOWNLOAD_ONLY_TYPES.has(essence)) return 'download';
  if (
    essence === 'application/pdf' ||
    essence.startsWith('text/') ||
    essence === 'application/json' ||
    essence === 'application/xml' ||
    essence.endsWith('+json') ||
    essence.endsWith('+xml') ||
    essence.startsWith('audio/') ||
    essence.startsWith('video/')
  ) {
    return 'open';
  }
  return 'download';
}

export type RunFileLabels = {
  open: string;
  opening: string;
  openFile: (name: string) => string;
  download: string;
  downloading: string;
  downloadFile: (name: string) => string;
  loadingPreview: string;
  unavailable: string;
  loadFailed: string;
  downloadFailed: string;
};

const runFileDefaults: RunFileLabels = {
  open: 'Open',
  opening: 'Opening…',
  openFile: (name) => `Open ${name}`,
  download: 'Download',
  downloading: 'Downloading…',
  downloadFile: (name) => `Download ${name}`,
  loadingPreview: 'Loading preview…',
  unavailable:
    'This file is no longer available. Run files are kept for 90 days.',
  loadFailed: 'Could not load this file.',
  downloadFailed: 'Download failed. Try again.',
};

export type RunFileProps = {
  files: Pick<OaizFilesClient, 'blob' | 'download'>;
  file: RunFileDescriptor;
  labels?: Partial<RunFileLabels>;
  locale?: string;
  className?: string;
};

function formatFileSize(bytes: number, locale?: string): string {
  const format = (value: number, unit: string) =>
    `${new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(value)} ${unit}`;
  if (bytes < 1024) return `${new Intl.NumberFormat(locale).format(bytes)} B`;
  if (bytes < 1024 * 1024) return format(bytes / 1024, 'KB');
  if (bytes < 1024 * 1024 * 1024) return format(bytes / (1024 * 1024), 'MB');
  return format(bytes / (1024 * 1024 * 1024), 'GB');
}

function fileIconFor(contentType: string) {
  const essence = contentType.split(';', 1)[0]?.trim().toLowerCase() ?? '';
  if (essence.startsWith('image/')) return FileImage;
  if (essence.startsWith('video/')) return FileVideo;
  if (essence.startsWith('audio/')) return FileAudio;
  if (
    essence === 'text/csv' ||
    essence.includes('spreadsheet') ||
    essence.includes('excel')
  ) {
    return FileSpreadsheet;
  }
  if (essence === 'application/pdf' || essence.startsWith('text/')) {
    return FileText;
  }
  return File;
}

type ActionStatus = {
  key: string;
  unavailable: boolean;
  error: string | null;
  imageBroken: boolean;
};

/**
 * Displays one run file: inline image for PNG/JPEG/WebP/GIF, Open for PDF/text/audio/video,
 * Download for other types, and an expiry notice when the file is no longer available.
 */
export function RunFile({
  files,
  file,
  labels: suppliedLabels,
  locale,
  className,
}: RunFileProps) {
  const labels = { ...runFileDefaults, ...suppliedLabels };
  const kind = runFileKind(file.contentType);
  const executionUuid =
    'executionUuid' in file ? file.executionUuid : undefined;
  const eventUuid = 'eventUuid' in file ? file.eventUuid : undefined;
  const fileKey = `${file.fileId}\0${executionUuid ?? ''}\0${eventUuid ?? ''}`;
  const ref: RunFileRef =
    executionUuid !== undefined
      ? { fileId: file.fileId, executionUuid }
      : eventUuid !== undefined
        ? { fileId: file.fileId, eventUuid }
        : { fileId: file.fileId };

  const preview = useFileUrl(files, kind === 'image' ? ref : null);
  const [opening, setOpening] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [status, setStatus] = useState<ActionStatus>({
    key: fileKey,
    unavailable: false,
    error: null,
    imageBroken: false,
  });
  const busy = useRef(false);

  const activeStatus =
    status.key === fileKey
      ? status
      : { key: fileKey, unavailable: false, error: null, imageBroken: false };

  const unavailable =
    activeStatus.unavailable || preview.error?.code === 'file-not-found';
  const loadError =
    !unavailable && preview.error !== null
      ? preview.error.message || labels.loadFailed
      : !unavailable && activeStatus.imageBroken
        ? labels.loadFailed
        : activeStatus.error;

  const Icon = fileIconFor(file.contentType);

  async function handleDownload() {
    if (busy.current) return;
    busy.current = true;
    setDownloading(true);
    setStatus({
      key: fileKey,
      unavailable: false,
      error: null,
      imageBroken: activeStatus.imageBroken,
    });
    try {
      const answer = await files.download({ ...ref, name: file.name });
      if (answer.error !== null) {
        if (answer.error.code === 'file-not-found') {
          setStatus({
            key: fileKey,
            unavailable: true,
            error: null,
            imageBroken: false,
          });
        } else {
          setStatus({
            key: fileKey,
            unavailable: false,
            error: answer.error.message || labels.downloadFailed,
            imageBroken: activeStatus.imageBroken,
          });
        }
      }
    } catch {
      setStatus({
        key: fileKey,
        unavailable: false,
        error: labels.downloadFailed,
        imageBroken: activeStatus.imageBroken,
      });
    } finally {
      busy.current = false;
      setDownloading(false);
    }
  }

  async function handleOpen() {
    if (busy.current) return;
    // Open synchronously so the user gesture is preserved; clear opener to isolate the tab.
    const newTab = window.open('', '_blank');
    if (!newTab) {
      await handleDownload();
      return;
    }
    newTab.opener = null;
    busy.current = true;
    setOpening(true);
    setStatus({
      key: fileKey,
      unavailable: false,
      error: null,
      imageBroken: false,
    });
    let objectUrl: string | null = null;
    try {
      const answer = await files.blob(ref);
      if (answer.error !== null) {
        if (!newTab.closed) newTab.close();
        if (answer.error.code === 'file-not-found') {
          setStatus({
            key: fileKey,
            unavailable: true,
            error: null,
            imageBroken: false,
          });
        } else {
          setStatus({
            key: fileKey,
            unavailable: false,
            error: answer.error.message || labels.loadFailed,
            imageBroken: false,
          });
        }
        return;
      }
      objectUrl = URL.createObjectURL(answer.data);
      if (newTab.closed) {
        URL.revokeObjectURL(objectUrl);
        objectUrl = null;
        return;
      }
      newTab.location.href = objectUrl;
      const openedUrl = objectUrl;
      objectUrl = null;
      window.setTimeout(() => {
        URL.revokeObjectURL(openedUrl);
      }, 60_000);
    } catch {
      if (objectUrl !== null) {
        URL.revokeObjectURL(objectUrl);
      }
      if (!newTab.closed) newTab.close();
      setStatus({
        key: fileKey,
        unavailable: false,
        error: labels.loadFailed,
        imageBroken: false,
      });
    } finally {
      busy.current = false;
      setOpening(false);
    }
  }

  return (
    <div
      className={cn(
        'flex min-w-0 flex-col gap-inline rounded-md border bg-card p-inset',
        className,
      )}
    >
      <div className="flex min-w-0 flex-wrap items-center gap-inline">
        <Icon
          aria-hidden="true"
          className="size-5 shrink-0 text-muted-foreground"
        />
        <div className="flex min-w-0 flex-1 flex-col">
          <Text size="sm" weight="medium" className="break-words">
            {file.name}
          </Text>
          <Text as="span" size="xs" variant="muted">
            {formatFileSize(file.size, locale)}
          </Text>
        </div>
        {!unavailable && (
          <div className="flex shrink-0 flex-wrap gap-1">
            {kind === 'open' && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={opening || downloading}
                aria-label={labels.openFile(file.name)}
                onClick={() => void handleOpen()}
              >
                <ExternalLink aria-hidden="true" />
                {opening ? labels.opening : labels.open}
              </Button>
            )}
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={downloading || opening}
              aria-label={labels.downloadFile(file.name)}
              onClick={() => void handleDownload()}
            >
              <Download aria-hidden="true" />
              {downloading ? labels.downloading : labels.download}
            </Button>
          </div>
        )}
      </div>
      {kind === 'image' && !unavailable && !activeStatus.imageBroken && (
        preview.url ? (
          <img
            src={preview.url}
            alt={file.name}
            className="max-h-80 w-full rounded-sm object-contain"
            onError={() =>
              setStatus({
                key: fileKey,
                unavailable: false,
                error: null,
                imageBroken: true,
              })
            }
          />
        ) : preview.error === null ? (
          <Skeleton
            aria-label={labels.loadingPreview}
            className="h-40 w-full rounded-sm"
          />
        ) : null
      )}
      {unavailable && (
        <Text size="sm" variant="muted" role="status">
          {labels.unavailable}
        </Text>
      )}
      {loadError && (
        <Text size="sm" variant="destructive" role="alert">
          {loadError}
        </Text>
      )}
    </div>
  );
}
