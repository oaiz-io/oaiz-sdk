import { ApiError } from "../errors";
import type { DtoHttpError, DtoStorageLinkProblem } from "../models";
import { fileErrorFor } from "./file-errors";

/** Why OAIZ refused a request, or why no answer arrived. `code` names the reason in a stable form, such as `auth-signed-out`. */
export interface OaizError {
  message: string;
  code: string;
  hints: string[];
}

/**
 * Every builder resolves to this; it never throws. `status` is 0 when no answer arrived.
 * `linkProblems` is only on a record read with links that could not all be read: why, by the name
 * the link has in `data`. That link is null in every row.
 */
export type OaizResponse<T> =
  | {
      data: T;
      error: null;
      count: number | null;
      status: number;
      linkProblems?: Record<string, DtoStorageLinkProblem>;
    }
  | { data: null; error: OaizError; count: null; status: number; linkProblems?: undefined };

/** The code OAIZ answers for a request it cannot read, used for a request the builder refuses to send. */
export const REQUEST_INVALID_CODE = "storage-table-request-invalid";

export function failure(
  status: number,
  error: OaizError,
  uuids?: readonly string[],
): OaizResponse<never> {
  return { data: null, error: fileErrorFor(status, error, uuids), count: null, status };
}

/** Maps a parsed HTTP error body to a typed `OaizResponse` refusal. */
export function failureFromBody(
  status: number,
  fallbackMessage: string,
  body: unknown,
): OaizResponse<never> {
  const parsed = isHttpError(body) ? body : undefined;
  const raw = typeof body === "object" && body !== null ? (body as Record<string, unknown>) : undefined;
  return failure(
    status,
    {
      message: parsed?.message ?? fallbackMessage,
      code: typeof raw?.slug === "string" ? raw.slug : "",
      hints: stringArray(raw?.hints) ?? [],
    },
    stringArray(raw?.uuids),
  );
}

/** Maps a refusal from OAIZ to its status and code, and anything else to status 0. */
export function failureFrom(cause: unknown): OaizResponse<never> {
  if (cause instanceof ApiError) {
    return failureFromBody(cause.status, cause.message, cause.body);
  }
  const message = cause instanceof Error ? cause.message : String(cause);
  return failure(0, { message, code: "", hints: [] });
}

function isHttpError(body: unknown): body is DtoHttpError {
  return (
    typeof body === "object" &&
    body !== null &&
    typeof (body as { message?: unknown }).message === "string"
  );
}

function stringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.filter((item): item is string => typeof item === "string");
}
