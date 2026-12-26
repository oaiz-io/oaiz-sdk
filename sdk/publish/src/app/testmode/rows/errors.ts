// Mirrors the OAIZ server's errors for rows requests and function calls, and the error bodies the OAIZ server's
// HTTP server answers with.

export const slugTableRequestInvalid = "storage-table-request-invalid";
const slugTableNotFound = "storage-table-not-found";
const slugStatementTimeout = "storage-statement-timeout";
const slugCustomerSQLFailed = "storage-customer-sql-failed";
const slugCustomerSQLPermissionDenied = "storage-customer-sql-permission-denied";
const slugBoundedTransactionFailed = "storage-bounded-transaction-failed";
const slugFunctionNotFound = "storage-function-not-found";
const slugFunctionCallInvalid = "storage-function-call-invalid";
const slugFunctionResultTooLarge = "storage-function-result-too-large";
const slugDatabaseEditRequired = "storage-database-edit-required";
const slugFileNotAttachable = "file-not-attachable";
const slugFileNotFound = "file-not-found";
const slugFileCellInvalid = "storage-database-file-cell-invalid";
const slugDefinitionNotFound = "storage-definition-not-found";
const slugDefinitionReadOutsideView = "storage-definition-read-outside-view";
const slugDefinitionRecordAmbiguous = "storage-definition-record-ambiguous";
const slugDefinitionRecordKeyRequired = "storage-definition-record-key-required";
const slugDefinitionSearchQueryInvalid = "storage-definition-search-query-invalid";
const slugDefinitionSearchTooWide = "storage-definition-search-too-wide";
const slugSearchQueryTooLong = "search-query-too-long";
const slugTableFilterValueInvalid = "storage-table-filter-value-invalid";
const slugTableResponseTooLarge = "storage-table-response-too-large";

/** One field a request body got wrong, as the OAIZ server's validation answer names it. */
export interface FieldError {
  field: string;
  message: string;
}

/** A refused rows request: the status and the body the OAIZ server answers it with. */
export class RowsRefusal extends Error {
  constructor(
    readonly status: number,
    readonly slug: string,
    message: string,
    readonly errors?: FieldError[],
    readonly uuids?: string[],
  ) {
    super(message);
  }

  body(): { message: string; slug: string; errors?: FieldError[]; uuids?: string[] } {
    return {
      message: this.message,
      slug: this.slug,
      ...(this.errors ? { errors: this.errors } : {}),
      ...(this.uuids && this.uuids.length > 0 ? { uuids: this.uuids } : {}),
    };
  }
}

// A customerrors value renders as "<type>: <message>".
export function incorrectInput(message: string, slug: string): RowsRefusal {
  return new RowsRefusal(400, slug, `incorrect-input: ${message}`);
}

function forbidden(message: string, slug: string): RowsRefusal {
  return new RowsRefusal(403, slug, `forbidden: ${message}`);
}

function notFound(message: string, slug: string): RowsRefusal {
  return new RowsRefusal(404, slug, `not-found: ${message}`);
}

function externalService(message: string, slug: string): RowsRefusal {
  return new RowsRefusal(500, slug, `external-service: ${message}`);
}

/** Why a table request was refused. */
export type TableRequestErrorKind =
  | "invalid"
  | "unsupported"
  | "limit-exceeded"
  | "table-not-found"
  | "embed-path-not-found"
  | "relationship-not-found"
  | "relationship-ambiguous"
  | "singular-mismatch"
  | "invalid-body"
  | "payload-column-not-found"
  | "filter-required";

export function tableRequestError(kind: TableRequestErrorKind, message: string): RowsRefusal {
  const slug = kind === "table-not-found" ? slugTableNotFound : slugTableRequestInvalid;
  return new RowsRefusal(400, slug, `incorrect-input: ${message}`);
}

export function tableNotFoundError(table: string): RowsRefusal {
  return tableRequestError("table-not-found", `the table ${table} does not exist`);
}

/** A column that a request names and its table does not have. */
export class ColumnNotFound extends RowsRefusal {
  constructor(
    readonly column: string,
    message: string,
  ) {
    super(400, slugTableRequestInvalid, `incorrect-input: ${message}`);
  }
}

export function columnNotFoundError(table: string, column: string): ColumnNotFound {
  return new ColumnNotFound(column, `column ${table}.${column} does not exist`);
}

export function embedPathNotFoundError(path: string): RowsRefusal {
  return tableRequestError(
    "embed-path-not-found",
    `${path} is not an embedded table of this request; embed it in the select`,
  );
}

export function invalidBodyError(message: string): RowsRefusal {
  return tableRequestError("invalid-body", message);
}

export function payloadColumnNotFoundError(table: string, column: string): RowsRefusal {
  return tableRequestError(
    "payload-column-not-found",
    `the table ${table} has no column ${column}`,
  );
}

/** Refuses an update or delete of every row, in the words of the pg-safeupdate extension. */
export function filterRequiredError(kind: "update" | "delete"): RowsRefusal {
  return tableRequestError("filter-required", `${kind.toUpperCase()} requires a WHERE clause`);
}

export function limitError(message: string): RowsRefusal {
  return tableRequestError("limit-exceeded", message);
}

export function singularMismatchError(rows: number): RowsRefusal {
  return tableRequestError(
    "singular-mismatch",
    `single requires exactly one row, and the result has ${rows}`,
  );
}

/** A statement PostgreSQL refused for a reason in the request. */
export class StatementRefusal extends RowsRefusal {
  constructor(
    readonly sqlState: string,
    message: string,
  ) {
    super(400, slugCustomerSQLFailed, `incorrect-input: ${message}`);
  }
}

/**
 * PostgreSQL refusing a compiled statement for a reason in the request. It carries the server's
 * message and hint and never its detail, which can quote a row a row policy hides.
 */
export function statementFailure(
  sqlState: string,
  message: string,
  hint: string | undefined,
): RowsRefusal {
  let text = `${message} (sqlstate ${sqlState})`;
  if (hint) text += `\nHint: ${hint}`;
  if (sqlState === "42501") return forbidden(text, slugCustomerSQLPermissionDenied);
  return new StatementRefusal(sqlState, text);
}

/** Limit `set_config('statement_timeout')` applies. The refusal names this value. */
export const statementTimeoutLimit = "30s";

export function statementTimeoutError(): RowsRefusal {
  return new RowsRefusal(
    503,
    slugStatementTimeout,
    `statement-timeout: the statement exceeded the statement timeout of ${statementTimeoutLimit}`,
  );
}

export function boundedTxFailure(message: string, sqlState: string): RowsRefusal {
  return externalService(`${message} (sqlstate ${sqlState})`, slugBoundedTransactionFailed);
}

/**
 * A function the caller cannot call: one the data schema does not hold, a trigger function, or a
 * name a call can never reach.
 */
export function functionNotFoundError(name: string): RowsRefusal {
  return notFound(`the function ${name} does not exist in the database`, slugFunctionNotFound);
}

/** A function call refused before it ran. */
export function functionCallInvalidError(message: string): RowsRefusal {
  return incorrectInput(message, slugFunctionCallInvalid);
}

export function functionResultTooLargeError(maxRows: number): RowsRefusal {
  return incorrectInput(
    `the function returned more than ${maxRows} rows; return fewer rows`,
    slugFunctionResultTooLarge,
  );
}

/** A change asked of a database by a caller with View access. */
export function databaseEditRequiredError(): RowsRefusal {
  return forbidden("editing this database requires edit access", slugDatabaseEditRequired);
}

/** A row write that names files the writer may not attach. */
export function fileNotAttachableError(uuids: string[]): RowsRefusal {
  return new RowsRefusal(
    422,
    slugFileNotAttachable,
    "unprocessable-entity: a file cell takes only an upload of your own that no row holds yet, or keeps the file it holds; upload the file again or copy it with oaiz_private.oaiz_file_copy",
    undefined,
    uuids,
  );
}

/** A file the caller cannot see or that does not exist. */
export function fileNotFoundError(): RowsRefusal {
  return notFound("the file was not found", slugFileNotFound);
}

/** A malformed file cell encountered during row hydration. */
export function fileCellInvalidError(message: string): RowsRefusal {
  return externalService(message, slugFileCellInvalid);
}

export function definitionNotFoundError(): RowsRefusal {
  return notFound("the definition was not found", slugDefinitionNotFound);
}

/**
 * Rebuilds the refusal of a definition read, so that it names no table of the test database and
 * repeats no text of PostgreSQL.
 */
export function definitionReadError(error: unknown): unknown {
  if (error instanceof ColumnNotFound)
    return new ColumnNotFound(error.column, `column ${error.column} does not exist in this definition`);
  if (error instanceof StatementRefusal) {
    return new StatementRefusal(
      error.sqlState,
      `a value in the definition's view could not be read (sqlstate ${error.sqlState})`,
    );
  }
  return error;
}

/** A read that would leave the definition's view, and a link of a form that no read follows. */
export function definitionOutsideViewError(
  message = "a definition read cannot leave its view",
): RowsRefusal {
  return incorrectInput(message, slugDefinitionReadOutsideView);
}

/** Two records with one key. */
export class RecordAmbiguous extends RowsRefusal {
  constructor() {
    super(
      409,
      slugDefinitionRecordAmbiguous,
      "conflict: multiple visible records matched this key; ask an Owner of the definition to make the view key unique",
    );
  }
}

export function recordKeyRequiredError(): RowsRefusal {
  return incorrectInput(
    "record key is required and must be valid UTF-8",
    slugDefinitionRecordKeyRequired,
  );
}

export function recordKeyInvalidError(column: string, expected: string): RowsRefusal {
  return incorrectInput(`invalid ${expected} for key ${column}`, slugTableFilterValueInvalid);
}

export function searchQueryInvalidError(): RowsRefusal {
  return incorrectInput(
    "search query must be valid UTF-8 without NUL bytes",
    slugDefinitionSearchQueryInvalid,
  );
}

export function searchQueryTooLongError(): RowsRefusal {
  return incorrectInput("search query exceeds maximum length", slugSearchQueryTooLong);
}

export function searchTooWideError(maxColumns: number, columns: number): RowsRefusal {
  return incorrectInput(
    `text search works only in views with at most ${maxColumns} output columns (this view has ${columns}); reads without search text and reads by key still work`,
    slugDefinitionSearchTooWide,
  );
}

export function responseTooLargeError(): RowsRefusal {
  return incorrectInput(
    "the response is larger than 8 MiB; select fewer columns or rows",
    slugTableResponseTooLarge,
  );
}
