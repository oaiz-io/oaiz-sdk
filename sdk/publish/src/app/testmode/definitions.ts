import { openTestDatabase, type TestDatabase } from "./database";
import { parseJson, stringifyJson, type JsonObject, type JsonValue } from "./json";
import { array, nonEmpty, object } from "./members";
import { quoteQualified, quoteTableIdentifier } from "./rows/compile";

/** One definition as `oaiz definitions describe` prints it, with its test records. */
export interface TestDefinition {
  /** The lower-case ID, which is also the name of its files. */
  id: string;
  key: string;
  fields: TestDefinitionField[];
  /** The ID of the linked definition by linked field. */
  links: Map<string, string>;
  records: JsonObject[];
  /** The view of the test database that holds the records. */
  view: string;
}

interface TestDefinitionField {
  name: string;
  /** The PostgreSQL type in the definition's home database. */
  type: string;
}

const definitionShape =
  '{ "id": "<uuid>", "name": "Customer", "key": "id", "title": "name", "fields": [{ "name": "id", "type": "bigint" }], "relationships": [] }';
const fieldShape = '{ "name": "id", "type": "bigint" }';
const linkShape = '{ "name": "Customer", "field": "customer_id", "definitionId": "<uuid>" }';

/** The path of one definition file, as an error names it. */
export function definitionFile(id: string, suffix: ".json" | ".seed.json"): string {
  return `tests/definitions/${id}${suffix}`;
}

/**
 * Reads the definitions from the text of their files by ID, each with its records. A field that
 * test mode does not use is ignored.
 */
export function parseDefinitions(
  described: ReadonlyMap<string, string>,
  seeds: ReadonlyMap<string, string>,
): Map<string, TestDefinition> {
  for (const id of seeds.keys()) {
    if (!described.has(id)) {
      throw new Error(
        `${definitionFile(id, ".seed.json")} has no definition file ${definitionFile(id, ".json")}`,
      );
    }
  }
  const definitions = new Map<string, TestDefinition>();
  for (const [id, text] of described) {
    const definition = parseDefinition(id, text, `definition_${definitions.size + 1}`);
    const seed = seeds.get(id);
    if (seed !== undefined) definition.records = parseRecords(definition, seed);
    definitions.set(id, definition);
  }
  return definitions;
}

function parseDefinition(id: string, text: string, view: string): TestDefinition {
  const what = definitionFile(id, ".json");
  let document: unknown;
  try {
    document = JSON.parse(text);
  } catch (error) {
    throw new Error(`${what} is not JSON: ${(error as Error).message}`, { cause: error });
  }
  const root = object(document, what, definitionShape);
  const own = nonEmpty(root.id, `${what} id`);
  if (own.toLowerCase() !== id) throw new Error(`${what} has the id ${own}, and its name must be that id`);
  const fields = array(root.fields, `${what} fields`).map((value, index): TestDefinitionField => {
    const where = `${what} fields[${index}]`;
    const field = object(value, where, fieldShape);
    return { name: nonEmpty(field.name, `${where}.name`), type: nonEmpty(field.type, `${where}.type`) };
  });
  const fieldNamed = (value: unknown, where: string): string => {
    const name = nonEmpty(value, where);
    if (!fields.some((field) => field.name === name)) throw new Error(`${where} ${name} is not one of its fields`);
    return name;
  };
  const key = fieldNamed(root.key, `${what} key`);
  fieldNamed(root.title, `${what} title`);
  const links = new Map<string, string>();
  array(root.relationships, `${what} relationships`).forEach((value, index) => {
    const where = `${what} relationships[${index}]`;
    const link = object(value, where, linkShape);
    links.set(
      fieldNamed(link.field, `${where}.field`),
      nonEmpty(link.definitionId, `${where}.definitionId`).toLowerCase(),
    );
  });
  return { id, key, fields, links, records: [], view };
}

/** Reads the records of definition, and keeps every digit of their numbers. */
function parseRecords(definition: TestDefinition, text: string): JsonObject[] {
  const what = definitionFile(definition.id, ".seed.json");
  let document: JsonValue;
  try {
    document = parseJson(text);
  } catch (error) {
    throw new Error(`${what} is not JSON: ${(error as Error).message}`, { cause: error });
  }
  if (!Array.isArray(document)) throw new Error(`${what} is not a list of records`);
  return document.map((record, index) => {
    if (!(record instanceof Map)) throw new Error(`${what} [${index}] is not a record`);
    for (const name of record.keys()) {
      if (!definition.fields.some((field) => field.name === name))
        throw new Error(`${what} [${index}] has the field ${name}, which the definition does not have`);
    }
    return record;
  });
}

const tableOf = (definition: TestDefinition) => quoteQualified("data", `${definition.view}_rows`);

/** What the tables of definitions depend on, so a change of it needs a new database. */
export function definitionsSchema(definitions: ReadonlyMap<string, TestDefinition>): string {
  return JSON.stringify([...definitions.values()].map(({ id, fields, view }) => [id, view, fields]));
}

/** Opens one test database with a table and a view for each definition. */
export async function openDefinitions(
  definitions: ReadonlyMap<string, TestDefinition>,
): Promise<TestDatabase> {
  const database = await openTestDatabase("", "tests/definitions");
  try {
    await database.exclusive(async (session) => {
      for (const definition of definitions.values()) {
        const columns: string[] = [];
        for (const { name, type } of definition.fields)
          columns.push(`${quoteTableIdentifier(name)} ${await localType(session.query, type)}`);
        const view = quoteQualified("data", definition.view);
        await session
          .exec(
            `CREATE TABLE ${tableOf(definition)} (${columns.join(", ")});
CREATE VIEW ${view} AS SELECT * FROM ${tableOf(definition)};
GRANT SELECT ON ${view} TO "oaiz_test_read", "oaiz_test_write";`,
          )
          .catch((error: Error) => {
            throw new Error(
              `${definitionFile(definition.id, ".json")} does not run on the test database: ${error.message}`,
              { cause: error },
            );
          });
      }
    });
  } catch (error) {
    await database.close();
    throw error;
  }
  return database;
}

/**
 * The type as PostgreSQL itself writes it, so no text of a file reaches a statement. A type that
 * only the home database has, such as its own enum, reads as text.
 */
async function localType(
  query: (sql: string, args: string[]) => Promise<unknown[][]>,
  type: string,
): Promise<string> {
  try {
    const [[known]] = await query("SELECT format_type(to_regtype($1), to_regtypemod($1))", [type]);
    return (known as string | null) ?? "text";
  } catch (error) {
    // A text that is no type name at all is a syntax error instead of null.
    if ((error as { code?: unknown }).code === "42601") return "text";
    throw error;
  }
}

/** Empties database and inserts the records of every definition. */
export async function fillDefinitions(
  database: TestDatabase,
  definitions: ReadonlyMap<string, TestDefinition>,
): Promise<void> {
  // Both are queued in one step, so no read runs between them and sees an empty definition.
  await Promise.all([
    database.reset(""),
    database.exclusive(async (session) => {
      for (const definition of definitions.values()) {
        if (definition.records.length === 0) continue;
        const table = tableOf(definition);
        try {
          await session.query(
            `INSERT INTO ${table} SELECT * FROM json_populate_recordset(NULL::${table}, $1::json)`,
            [stringifyJson(definition.records)],
          );
        } catch (error) {
          throw new Error(
            `${definitionFile(definition.id, ".seed.json")} does not fit its definition: ${(error as Error).message}`,
            { cause: error },
          );
        }
      }
    }),
  ]);
}
