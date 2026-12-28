// Mirrors the OAIZ server's reads of a definition's records: by key, by search text, and with the
// records that linked fields point to.

import type { TestDatabase } from "../database";
import type { TestDefinition } from "../definitions";
import { JsonNumber, parseJson, stringifyJson, type JsonObject, type JsonValue } from "../json";
import { catalogColumn, type CatalogTable } from "./catalog";
import {
  ColumnNotFound,
  RecordAmbiguous,
  definitionNotFoundError,
  definitionOutsideViewError,
  definitionReadError,
  recordKeyInvalidError,
  recordKeyRequiredError,
  responseTooLargeError,
  searchQueryInvalidError,
  searchQueryTooLongError,
  searchTooWideError,
  tableRequestError,
} from "./errors";
import { runViewRead, type RowsCaller } from "./execute";
import { invalidRowsRequest, type DefinitionSelect } from "./request";
import {
  emptyFilter,
  maxTableEmbeds,
  maxTableFilterConditions,
  maxTableInValues,
  validateTableAlias,
  type TableEmbed,
  type TableFilterTerm,
  type TableKeyCast,
  type TableRead,
  type TableReadResult,
  type TableSelectItem,
} from "./table";

const maxKeys = 100;
const maxLinkKeys = maxTableInValues;
const maxLinkedDefinitions = 5;
const maxSearchBytes = 256;
const maxResponseBytes = 8 * 1024 * 1024;

/** Why every record of one link is null. */
export type LinkProblem = "unavailable" | "duplicate";

/** The records one read answers. Each optional field is set only when the answer has it. */
export interface DefinitionRows {
  rows: JsonObject[];
  count?: string;
  /** keys[i] is the requested key that rows[i] answers. */
  keys?: string[];
  linkProblems?: Record<string, LinkProblem>;
}

/** The test organisation's definitions by lower-case ID, and the database that holds their records. */
export interface DefinitionSource {
  definitions: ReadonlyMap<string, TestDefinition>;
  database(): Promise<TestDatabase>;
}

/** Reads the records of the definition id as caller. */
export async function readDefinitionRows(
  source: DefinitionSource,
  caller: RowsCaller,
  id: string,
  request: DefinitionSelect,
): Promise<DefinitionRows> {
  const reader = new RecordReader(source, caller);
  if (request.keys !== undefined) {
    const keys = distinctKeys(request.keys);
    const definition = reader.definition(id);
    const links = new LinkRead(definition, request.select);
    const found = await reader.byKey(definition, keys, (view) => links.selectFor(view), false);
    const rows = found.map(({ row }) => row);
    return { rows, keys: found.map(({ key }) => key), ...(await links.follow(reader, rows)) };
  }
  const { read } = request;
  const searchTerms = searchOf(request.search);
  const definition = reader.definition(id);
  const links = new LinkRead(definition, read.select);
  const result = await reader.read(definition, (view) => {
    const terms = [...read.filter.terms, ...searchTerms(view)];
    const select = links.selectFor(view);
    if (read.embedFilters.length > 0) throw definitionOutsideViewError();
    return { ...read, table: view.name, select, filter: { ...read.filter, terms } };
  });
  const document = parseJson(result.body!);
  const rows = (read.singular ? [document] : document) as JsonObject[];
  const answer: DefinitionRows = { rows, ...(await links.follow(reader, rows)) };
  if (result.total !== null) answer.count = result.total;
  return answer;
}

function requireResponseSize(bytes: number): void {
  if (bytes > maxResponseBytes) throw responseTooLargeError();
}

/** Runs the reads of one request. bytes is the size of what they returned together. */
class RecordReader {
  bytes = 0;

  constructor(
    private readonly source: DefinitionSource,
    private readonly caller: RowsCaller,
  ) {}

  definition(id: string): TestDefinition {
    const definition = this.source.definitions.get(id);
    if (definition === undefined) throw definitionNotFoundError();
    return definition;
  }

  has(id: string): boolean {
    return this.source.definitions.has(id);
  }

  async read(
    definition: TestDefinition,
    build: (view: CatalogTable) => TableRead,
  ): Promise<TableReadResult> {
    try {
      const database = await this.source.database();
      const result = await runViewRead(database, this.caller, definition.view, build);
      this.bytes += Buffer.byteLength(result.body!);
      requireResponseSize(this.bytes);
      return result;
    } catch (error) {
      throw definitionReadError(error);
    }
  }

  /**
   * At most one record for each of keys, in their order. A blank key has no record. A key that the
   * key column's type cannot read refuses the read, or with skipUnreadable has no record.
   */
  async byKey(
    definition: TestDefinition,
    keys: string[],
    selectFor: (view: CatalogTable) => TableSelectItem[],
    skipUnreadable: boolean,
  ): Promise<{ key: string; row: JsonObject }[]> {
    let matchable: string[] = [];
    let positionsAs = "";
    const result = await this.read(definition, (view) => {
      const { cast, expected, accepts } = keyTypeOf(catalogColumn(view, definition.key)!.type);
      const textOf = (key: string) => (cast === "" ? key : key.trim());
      const readable = (key: string) => accepts(textOf(key));
      matchable = keys.filter((key) => key.trim() !== "");
      if (skipUnreadable) matchable = matchable.filter(readable);
      else if (!matchable.every(readable)) throw recordKeyInvalidError(definition.key, expected);
      const select = selectFor(view);
      positionsAs = freeName(takenNames(view, select), "oaiz_key");
      return {
        table: view.name,
        select,
        filter: emptyFilter(),
        embedFilters: [],
        order: [],
        limit: matchable.length + 1,
        offset: BigInt(0),
        count: "",
        singular: false,
        keys: { column: definition.key, values: matchable.map(textOf), cast, positionsAs },
      };
    });
    const matched = new Map<number, JsonObject>();
    for (const row of parseJson(result.body!) as JsonObject[]) {
      const positions = row.get(positionsAs) as JsonNumber[];
      row.delete(positionsAs);
      for (const { text } of positions) {
        const index = Number(text) - 1;
        if (matched.has(index)) throw new RecordAmbiguous();
        matched.set(index, row);
      }
    }
    return matchable.flatMap((key, index) => {
      const row = matched.get(index);
      return row === undefined ? [] : [{ key, row }];
    });
  }
}

/** The different keys of a request, in its order. */
function distinctKeys(keys: string[]): string[] {
  if (keys.some((key) => key.includes("\0"))) throw recordKeyRequiredError();
  const distinct = [...new Set(keys)];
  if (distinct.length > maxKeys)
    throw invalidRowsRequest(`a request can name at most ${maxKeys} different keys`);
  return distinct;
}

/** How a key column of one type reads the text of a key. */
interface KeyType {
  type: RegExp;
  /** What the refusal of another text says it is not. */
  expected: string;
  cast: TableKeyCast;
  accepts(text: string): boolean;
}

const numberText = /^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/;
const booleanText = /^(true|false|t|f|yes|no|y|n|on|off|1|0)$/;
const uuidText = /^\{?[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}\}?$/;
const secondsText = String.raw`:(\d\d)(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)?`;
const timestampText = new RegExp(
  String.raw`^(\d{4})-(\d\d)-(\d\d)(?:T(\d{1,2}):(\d\d)${secondsText}| (\d{1,2}):(\d\d)(?:${secondsText})?)?$`,
);

/** Whether text is a date, with or without a time, that exists. */
function isTimestamp(text: string): boolean {
  const parts = timestampText.exec(text);
  if (parts === null) return false;
  const [year, month, day] = parts.slice(1, 4).map(Number);
  const [hour, minute, second] = [4, 5, 6].map((part) => Number(parts[part] ?? parts[part + 3] ?? 0));
  const date = new Date(Date.UTC(year, month - 1, day));
  const exists = date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
  return exists && hour < 24 && minute < 60 && second < 60;
}

const timestampExpected = "date and time (YYYY-MM-DD HH:MM)";
const keyTypes: KeyType[] = [
  {
    type: /^(smallint|integer|bigint|numeric(\(.*\))?|double precision)$/,
    expected: "number",
    cast: "numeric",
    accepts: (text) => numberText.test(text),
  },
  { type: /^boolean$/, expected: "true or false value", cast: "boolean", accepts: (text) => booleanText.test(text.toLowerCase()) },
  { type: /^uuid$/, expected: "UUID", cast: "uuid", accepts: (text) => uuidText.test(text.toLowerCase()) },
  { type: /^date$/, expected: "date (YYYY-MM-DD)", cast: "date", accepts: isTimestamp },
  { type: /^timestamp.* without time zone$/, expected: timestampExpected, cast: "timestamp", accepts: isTimestamp },
  { type: /^timestamp.* with time zone$/, expected: timestampExpected, cast: "timestamptz", accepts: isTimestamp },
];

/** The key type of a column. A key that is none of keyTypes is text, compared exactly. */
function keyTypeOf(columnType: string): KeyType {
  return (
    keyTypes.find(({ type }) => type.test(columnType)) ??
    { type: /^/, expected: "text", cast: "", accepts: () => true }
  );
}

/** Checks search text and answers the filter terms that find it in any column of a view. */
function searchOf(search: string): (view: CatalogTable) => TableFilterTerm[] {
  if (search.includes("\0")) throw searchQueryInvalidError();
  const text = search.trim();
  if (Buffer.byteLength(text) > maxSearchBytes) throw searchQueryTooLongError();
  return (view) => {
    if (text === "") return [];
    if (view.columns.length > maxTableFilterConditions)
      throw searchTooWideError(maxTableFilterConditions, view.columns.length);
    const value = `%${text.replace(/[\\%_]/g, "\\$&")}%`;
    const terms = view.columns.map(({ name }) => ({
      condition: { column: name, operator: "ilike", negated: false, value, values: [], is: "", asText: true },
    }) satisfies TableFilterTerm);
    return [{ group: { or: true, negated: false, terms } }];
  };
}

/** The names that a private output name of a read must not have: the view's columns and those of select. */
function takenNames(view: CatalogTable, select: TableSelectItem[]): Set<string> {
  return new Set([
    ...view.columns.map(({ name }) => name),
    ...select.map(({ alias, column }) => alias || (column ?? "")),
  ]);
}

/** base, or base with the first number that makes it a name outside taken. */
function freeName(taken: ReadonlySet<string>, base: string): string {
  let name = base;
  for (let number = 1; taken.has(name); number++) name = `${base}${number}`;
  return name;
}

/** One item of a select that reads the record a linked field points to. */
interface Link {
  /** The name of the linked record in the answer: the alias, or the field. */
  output: string;
  written: TableEmbed;
}

/**
 * The links of one select. selectFor runs in the source read and follow after it. Without a link
 * the select stays as it is and follow does nothing.
 */
class LinkRead {
  private readonly own: TableSelectItem[];
  private readonly links: Link[];
  /** The private output name that carries each linked field from the source read to follow. */
  private readonly privateNames = new Map<string, string>();

  constructor(
    private readonly definition: TestDefinition,
    private readonly select: TableSelectItem[],
  ) {
    this.own = select.filter((item) => item.embed === undefined);
    this.links = select.flatMap(({ embed }) =>
      embed === undefined ? [] : [{ output: embed.alias || embed.relation, written: embed }],
    );
  }

  private targetOf(link: Link): string {
    return this.definition.links.get(link.written.relation)!;
  }

  /** Refuses a link that no read follows, and answers the own columns and each linked field. */
  selectFor(view: CatalogTable): TableSelectItem[] {
    if (this.links.length === 0) return this.select;
    if (this.links.length > maxTableEmbeds)
      throw invalidRowsRequest(`a select can hold at most ${maxTableEmbeds} links`);
    this.links.forEach((link, index) => this.requireFollowable(link, index, view));
    if (new Set(this.links.map((link) => this.targetOf(link))).size > maxLinkedDefinitions) {
      throw invalidRowsRequest(
        `a read can follow links to at most ${maxLinkedDefinitions} different definitions`,
      );
    }
    const taken = takenNames(view, this.own);
    for (const { written } of this.links) {
      const name = freeName(taken, "oaiz_link");
      taken.add(name);
      this.privateNames.set(written.relation, name);
    }
    return [...this.own, ...[...this.privateNames].map(([column, alias]) => ({ column, alias }))];
  }

  private requireFollowable({ output, written }: Link, index: number, view: CatalogTable): void {
    const field = written.relation;
    if (!this.definition.links.has(field)) {
      throw definitionOutsideViewError(
        catalogColumn(view, field) === undefined
          ? "a name with columns in brackets must be a linked field of this definition, as in customer:customer_id(name)"
          : `the field ${JSON.stringify(field)} is not a link of this definition`,
      );
    }
    const on = `the link on ${JSON.stringify(field)}`;
    if (written.inner) {
      throw definitionOutsideViewError(
        `${on} cannot use !inner; a row without a linked record stays in the answer`,
      );
    }
    if (written.hint !== "") throw definitionOutsideViewError(`${on} takes nothing after a !`);
    if (written.select.length === 0)
      throw definitionOutsideViewError(`${on} names no columns; write them in the brackets`);
    if (written.select.some((item) => item.embed !== undefined)) {
      throw definitionOutsideViewError(
        `${on} holds another link; a read follows one link, not a link in a link`,
      );
    }
    if ([...written.select, ...this.own].some((item) => item.aggregate !== undefined))
      throw tableRequestError("unsupported", "an aggregate cannot be read in a link or beside one");
    for (const alias of [written.alias, ...written.select.map((item) => item.alias)])
      if (alias) validateTableAlias(alias);
    const used =
      this.links.slice(0, index).some((link) => link.output === output) ||
      this.own.some((item) =>
        item.star ? catalogColumn(view, output) !== undefined : (item.alias || item.column) === output,
      );
    if (used) {
      throw invalidRowsRequest(
        `the select reads more than one value into ${JSON.stringify(output)}; give one an alias`,
      );
    }
  }

  /**
   * Puts the record that each link points to, or null, into rows. Each linked definition is read
   * once, in the order of the select.
   */
  async follow(
    reader: RecordReader,
    rows: JsonObject[],
  ): Promise<Pick<DefinitionRows, "linkProblems">> {
    if (this.links.length === 0) return {};
    // The finished answer has its own limit: one record can answer many rows, so the size of each
    // copy counts before any is written.
    let finished = reader.bytes;
    const keys = this.takeKeys(rows);
    const linkProblems: Record<string, LinkProblem> = {};
    const records = new Map<string, Map<string, JsonObject>>();
    for (const [target, links] of this.targets()) {
      const wanted = wantedKeys(links, keys);
      if (wanted.length === 0) continue;
      const answer = await this.readTarget(reader, target, links, wanted);
      if (typeof answer === "string") for (const { output } of links) linkProblems[output] = answer;
      else records.set(target, answer);
    }
    for (const link of this.links) {
      const found = records.get(this.targetOf(link));
      const shaped = new Map<string, { value: JsonObject; bytes: number }>();
      rows.forEach((row, index) => {
        const key = keys.get(link.written.relation)![index];
        const record = found?.get(key);
        if (record === undefined) {
          row.set(link.output, null);
          return;
        }
        let copy = shaped.get(key);
        if (copy === undefined) {
          const value = shapeRecord(record, link.written.select);
          copy = { value, bytes: Buffer.byteLength(stringifyJson(value)) };
          shaped.set(key, copy);
        }
        finished += copy.bytes;
        requireResponseSize(finished);
        row.set(link.output, copy.value);
      });
    }
    return Object.keys(linkProblems).length === 0 ? {} : { linkProblems };
  }

  /** Moves the linked fields out of rows, as key text by field and row. "" is a null or blank value. */
  private takeKeys(rows: JsonObject[]): Map<string, string[]> {
    const keys = new Map<string, string[]>();
    for (const [field, name] of this.privateNames) {
      keys.set(field, rows.map((row) => cellText(row.get(name)!)));
      for (const row of rows) row.delete(name);
    }
    return keys;
  }

  private targets(): Map<string, Link[]> {
    const targets = new Map<string, Link[]>();
    for (const link of this.links) {
      const target = this.targetOf(link);
      targets.set(target, [...(targets.get(target) ?? []), link]);
    }
    return targets;
  }

  /** The records of one linked definition by key, or why there are none. */
  private async readTarget(
    reader: RecordReader,
    target: string,
    links: Link[],
    keys: string[],
  ): Promise<Map<string, JsonObject> | LinkProblem> {
    if (!reader.has(target)) return "unavailable";
    // Plain names, so links that give two columns one output name cannot mix. Each is read once, in
    // the order of the select.
    const items = links.flatMap(({ written }) => written.select);
    const columns = new Set(items.map((item) => (item.star ? undefined : item.column!)));
    const select = [...columns].map(
      (column): TableSelectItem => (column === undefined ? { star: true } : { column }),
    );
    try {
      const found = await reader.byKey(reader.definition(target), keys, () => select, true);
      return new Map(found.map(({ key, row }) => [key, row]));
    } catch (error) {
      if (error instanceof RecordAmbiguous) return "duplicate";
      if (!(error instanceof ColumnNotFound)) throw error;
      const link = links.find(({ written }) => written.select.some((item) => item.column === error.column))!;
      throw invalidRowsRequest(
        `the linked definition of ${JSON.stringify(link.output)} has no column ${JSON.stringify(error.column)}`,
      );
    }
  }
}

/** The different keys that links read from one definition. */
function wantedKeys(links: Link[], keys: ReadonlyMap<string, string[]>): string[] {
  const wanted = new Set<string>();
  for (const { output, written } of links) {
    for (const key of keys.get(written.relation)!) if (key !== "") wanted.add(key);
    if (wanted.size > maxLinkKeys) {
      throw invalidRowsRequest(
        `the rows link to more than ${maxLinkKeys} different records of one definition, at the link ${JSON.stringify(output)}; read fewer rows`,
      );
    }
  }
  return [...wanted];
}

function cellText(value: JsonValue): string {
  if (value instanceof JsonNumber) return value.text;
  const text = typeof value === "string" ? value : value === null ? "" : stringifyJson(value);
  return text.trim() === "" ? "" : text;
}

/** The columns that select names of one linked record. */
function shapeRecord(record: JsonObject, select: TableSelectItem[]): JsonObject {
  const shaped: JsonObject = new Map();
  for (const item of select) {
    if (item.star) for (const [name, value] of record) shaped.set(name, value);
    else shaped.set(item.alias || item.column!, record.get(item.column!)!);
  }
  return shaped;
}
