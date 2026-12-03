import type { OaizError } from "./response";

/**
 * Base class for typed file errors returned as `response.error` when OAIZ refuses a file upload,
 * read, or attachment. Every SDK call resolves to `OaizResponse<T>` and never throws these.
 */
export class OaizFileError extends Error implements OaizError {
  override message!: string;
  readonly code: string;
  readonly hints: string[];
  readonly status: number;

  constructor(status: number, message: string, code: string, hints: string[] = []) {
    super(message);
    Object.setPrototypeOf(this, new.target.prototype);
    // Error.message is non-enumerable by default; keep it enumerable so structured logs and spreads preserve it.
    Object.defineProperty(this, "message", {
      value: message,
      enumerable: true,
      writable: true,
      configurable: true,
    });
    this.code = code;
    this.hints = [...hints];
    this.status = status;
  }
}
OaizFileError.prototype.name = "OaizFileError";

/** Returned on 413 `file-too-large` when an upload exceeds the 30 MiB file size limit. */
export class FileTooLargeError extends OaizFileError {
  constructor(message: string, hints: string[] = [], status = 413) {
    super(status, message, "file-too-large", hints);
  }
}
FileTooLargeError.prototype.name = "FileTooLargeError";

/** Returned on 415 `file-type-not-allowed` when an uploaded file's detected type is not accepted. */
export class FileTypeNotAllowedError extends OaizFileError {
  constructor(message: string, hints: string[] = [], status = 415) {
    super(status, message, "file-type-not-allowed", hints);
  }
}
FileTypeNotAllowedError.prototype.name = "FileTypeNotAllowedError";

/** Returned on 400 `too-many-files` when a publish or run request names more than 50 files. */
export class TooManyFilesError extends OaizFileError {
  constructor(message: string, hints: string[] = [], status = 400) {
    super(status, message, "too-many-files", hints);
  }
}
TooManyFilesError.prototype.name = "TooManyFilesError";

/** Returned on 422 `file-not-attachable` when a request names files the caller cannot attach. */
export class FileNotAttachableError extends OaizFileError {
  readonly fileIds: string[];

  constructor(message: string, fileIds: string[] = [], hints: string[] = [], status = 422) {
    super(status, message, "file-not-attachable", hints);
    this.fileIds = [...fileIds];
  }
}
FileNotAttachableError.prototype.name = "FileNotAttachableError";

/** Returned on 404 `file-not-found` when a file does not exist, has expired, or is not readable by the caller. */
export class FileNotAvailableError extends OaizFileError {
  constructor(message: string, hints: string[] = [], status = 404) {
    super(status, message, "file-not-found", hints);
  }
}
FileNotAvailableError.prototype.name = "FileNotAvailableError";

/** Wraps a refusal in its matching `OaizFileError` subclass when `error.code` names a file refusal. */
export function fileErrorFor(status: number, error: OaizError, uuids?: readonly string[]): OaizError {
  if (error instanceof OaizFileError) return error;
  switch (error.code) {
    case "file-too-large":
      return new FileTooLargeError(error.message, error.hints, status);
    case "file-type-not-allowed":
      return new FileTypeNotAllowedError(error.message, error.hints, status);
    case "too-many-files":
      return new TooManyFilesError(error.message, error.hints, status);
    case "file-not-attachable":
      return new FileNotAttachableError(error.message, uuids ? [...uuids] : [], error.hints, status);
    case "file-not-found":
      return new FileNotAvailableError(error.message, error.hints, status);
    default:
      return error;
  }
}

/** Returns a copy of `error` with `message`, preserving any `OaizFileError` subclass and `fileIds`. */
export function withErrorMessage(error: OaizError, message: string): OaizError {
  if (error instanceof FileNotAttachableError) {
    return new FileNotAttachableError(message, error.fileIds, error.hints, error.status);
  }
  if (error instanceof OaizFileError) {
    const rebuilt = fileErrorFor(error.status, { message, code: error.code, hints: error.hints });
    return rebuilt instanceof OaizFileError
      ? rebuilt
      : new OaizFileError(error.status, message, error.code, error.hints);
  }
  return { ...error, message };
}
