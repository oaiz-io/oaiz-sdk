import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { afterEach, describe, expect, it, vi } from "vitest";

import { createClient } from "../../index";
import { createTestServer, type OaizTestServer } from "../../testmode/server";
import { testFolder, type TestFolder } from "../fixtures/testmode-folder";

const ORIGIN = "http://app.example.test:4381";
const ADA = "7e570000-0000-4000-8000-0000000000b1";
const APP = "7e570000-0000-4000-8000-0000000000a1";
const CUSTOMER = "7e570000-0000-4000-8000-0000000000e1";
const TICKET = "7e570000-0000-4000-8000-0000000000e2";

const customer = {
  id: CUSTOMER,
  name: "Customer",
  key: "id",
  title: "name",
  fields: [
    { name: "id", type: "bigint", description: "" },
    { name: "name", type: "text", description: "Legal name" },
  ],
  relationships: [] as unknown[],
};
const ticket = {
  id: TICKET,
  name: "Ticket",
  key: "id",
  title: "title",
  fields: [
    { name: "id", type: "bigint", description: "" },
    { name: "title", type: "text", description: "" },
    { name: "customer_id", type: "bigint", description: "" },
    { name: "referrer_id", type: "bigint", description: "" },
  ],
  relationships: [
    { name: "Customer", field: "customer_id", definitionId: CUSTOMER },
    { name: "Referred by", field: "referrer_id", definitionId: CUSTOMER },
  ],
};
const customers = [
  { id: 1, name: "Acme AB" },
  { id: 2, name: "Globex" },
];
const tickets = [
  { id: 1, title: "Login issue", customer_id: 1 },
  { id: 2, title: "Invoice question", customer_id: 1 },
  { id: 3, title: "No customer" },
];

// Each test starts its own PostgreSQL.
vi.setConfig({ testTimeout: 60_000 });

let opened: { server: OaizTestServer; folder: TestFolder }[] = [];

afterEach(async () => {
  vi.unstubAllGlobals();
  for (const { server, folder } of opened) {
    await server.close();
    await folder.dispose();
  }
  opened = [];
});

/** A test server on a folder of these files under `definitions/`, by name; any but a text is written as JSON. */
async function serve(files: Record<string, unknown>) {
  const folder = await testFolder({
    "members.json": JSON.stringify({ members: [{ id: ADA, name: "Ada Lovelace", email: "ada@example.test" }] }),
  });
  for (const [name, content] of Object.entries(files)) {
    await folder.write(`definitions/${name}`, typeof content === "string" ? content : JSON.stringify(content));
  }
  let server: OaizTestServer;
  try {
    server = await createTestServer({ directory: folder.directory });
  } catch (error) {
    await folder.dispose();
    throw error;
  }
  opened.push({ server, folder });
  return { server, folder };
}

/** The app client of Ada, whose requests the test server answers. */
function clientOf(server: OaizTestServer) {
  vi.stubGlobal("location", { origin: ORIGIN, pathname: "/", search: "", hash: "", assign: vi.fn() });
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    headers.set("sec-fetch-site", "same-origin");
    headers.set("cookie", server.sessionCookie(ADA, APP));
    return server.handle(new Request(new URL(String(input), ORIGIN), { ...init, headers }));
  });
  return createClient({ app: APP });
}

const support = {
  [`${CUSTOMER}.json`]: customer,
  [`${CUSTOMER}.seed.json`]: customers,
  [`${TICKET}.json`]: ticket,
  [`${TICKET}.seed.json`]: tickets,
};

describe("definition files", () => {
  const without = (key: string) => Object.fromEntries(Object.entries(customer).filter(([name]) => name !== key));
  const file = `${CUSTOMER}.json`;
  const seed = `${CUSTOMER}.seed.json`;

  it.each([
    ["is not JSON", { [file]: "{" }, `tests/definitions/${file} is not JSON`],
    ["is no object", { [file]: [] }, `tests/definitions/${file} is not an object such as`],
    ["has no id", { [file]: without("id") }, `tests/definitions/${file} id is not a text`],
    ["has no key", { [file]: without("key") }, `tests/definitions/${file} key is not a text`],
    ["has no title", { [file]: without("title") }, `tests/definitions/${file} title is not a text`],
    ["has no fields", { [file]: without("fields") }, `tests/definitions/${file} fields is not an array`],
    ["has no relationships", { [file]: without("relationships") }, `tests/definitions/${file} relationships is not an array`],
    ["has a field without a type", { [file]: { ...customer, fields: [{ name: "id" }] } }, `tests/definitions/${file} fields[0].type is not a text`],
    ["has a key that is no field", { [file]: { ...customer, key: "number" } }, `tests/definitions/${file} key number is not one of its fields`],
    ["has a title that is no field", { [file]: { ...customer, title: "label" } }, `tests/definitions/${file} title label is not one of its fields`],
    [
      "has a link on no field",
      { [file]: { ...customer, relationships: [{ name: "Owner", field: "owner_id", definitionId: TICKET }] } },
      `tests/definitions/${file} relationships[0].field owner_id is not one of its fields`,
    ],
    ["has the ID of another definition", { [file]: { ...customer, id: TICKET } }, `tests/definitions/${file} has the id ${TICKET}, and its name must be that id`],
    ["has records that are not JSON", { [file]: customer, [seed]: "[" }, `tests/definitions/${seed} is not JSON`],
    ["has records that are no list", { [file]: customer, [seed]: {} }, `tests/definitions/${seed} is not a list of records`],
    ["has a record that is no object", { [file]: customer, [seed]: [1] }, `tests/definitions/${seed} [0] is not a record`],
    [
      "has a record with an unknown field",
      { [file]: customer, [seed]: [customers[0], { id: 2, email: "x" }] },
      `tests/definitions/${seed} [1] has the field email, which the definition does not have`,
    ],
    ["has records without its definition", { [seed]: customers }, `tests/definitions/${seed} has no definition file tests/definitions/${file}`],
  ])("a file that %s names the file and the reason", async (_, files, message) => {
    await expect(serve(files)).rejects.toThrow(message);
  });

  it("a record that does not fit its field names the file and the reason on each read", async () => {
    const { server } = await serve({ [file]: customer, [seed]: [{ id: "one" }] });
    for (let read = 0; read < 2; read++) {
      const request = new Request(`${ORIGIN}/__oaiz/api/storage/definitions/${CUSTOMER}/rows/select`, {
        method: "POST",
        headers: { cookie: server.sessionCookie(ADA, APP), "sec-fetch-site": "same-origin", "x-oaiz-request": "1" },
        body: "{}",
      });
      await expect(server.handle(request)).rejects.toThrow(
        `tests/definitions/${seed} does not fit its definition: invalid input syntax for type bigint`,
      );
    }
  });

  it("ignores what test mode does not use, and a file name may be in upper case", async () => {
    const full = { ...customer, name: undefined, description: "", source: { viewName: "customer_record" }, owners: [], canReadRecords: false };
    const { server } = await serve({ [file.toUpperCase().replace("JSON", "json")]: full, [seed]: customers });
    const { data, error } = await clientOf(server).record(CUSTOMER).select("name").eq("id", "1");
    expect(error).toBeNull();
    expect(data).toEqual([{ name: "Acme AB" }]);
  });

  it("reads a type that the test database does not know as text, and quotes every name", async () => {
    const strange = 'na"me; DROP TABLE x';
    const fields = [
      { name: "id", type: "bigint" },
      { name: strange, type: "data.customer_tier" },
      { name: "injected", type: "text); DROP SCHEMA data CASCADE; --" },
      { name: "commented", type: "bigint --" },
      { name: "at", type: "timestamp(0) with time zone" },
    ];
    const { server } = await serve({
      [file]: { ...customer, title: "id", fields },
      [seed]: [{ id: 1, [strange]: "gold", injected: "it's", commented: 2, at: "2026-10-01T09:00:00.4+02:00" }],
    });
    const { data, error } = await clientOf(server).record(CUSTOMER).select();
    expect(error).toBeNull();
    expect(data).toEqual([{ id: 1, [strange]: "gold", injected: "it's", commented: 2, at: "2026-10-01T07:00:00+00:00" }]);
  });

  it("reads a definition without records as an empty one", async () => {
    const { server } = await serve({ [file]: customer });
    expect((await clientOf(server).record(CUSTOMER).select()).data).toEqual([]);
  });
});

describe("record reads of an app", () => {
  it("answers select, getMany and a link through the client", async () => {
    const { server } = await serve(support);
    const oaiz = clientOf(server);
    const read = await oaiz.record(TICKET).select("title, customer:customer_id(name)", { count: "exact" }).eq("customer_id", 1).order("id").limit(1);
    expect(read).toEqual({ data: [{ title: "Login issue", customer: { name: "Acme AB" } }], error: null, count: 2, status: 200 });
    const many = await oaiz.record(TICKET).getMany([3, null, "999", 1, 3], "title, customer:customer_id(name)");
    const third = { title: "No customer", customer: null };
    expect(many).toEqual({
      data: [third, null, null, { title: "Login issue", customer: { name: "Acme AB" } }, third],
      error: null, count: null, status: 200,
    });
  });

  it("names a link whose definition has no file, and answers 404 for a definition without one", async () => {
    const { server } = await serve({ [`${TICKET}.json`]: ticket, [`${TICKET}.seed.json`]: tickets });
    const oaiz = clientOf(server);
    const read = await oaiz.record(TICKET).select("title, customer:customer_id(name)").eq("id", 1);
    expect(read.data).toEqual([{ title: "Login issue", customer: null }]);
    expect(read.linkProblems).toEqual({ customer: "unavailable" });
    const missing = await oaiz.record(CUSTOMER).select();
    expect(missing.status).toBe(404);
    expect(missing.error?.code).toBe("storage-definition-not-found");
  });

  it("needs a signed-in member, and takes no method but POST", async () => {
    const { server } = await serve(support);
    const url = `${ORIGIN}/__oaiz/api/storage/definitions/${TICKET}/rows/select`;
    const headers = { "sec-fetch-site": "same-origin", "x-oaiz-request": "1" };
    expect((await server.handle(new Request(url, { method: "POST", headers, body: "{}" }))).status).toBe(401);
    expect((await server.handle(new Request(url, { headers: { ...headers, cookie: server.sessionCookie(ADA, APP) } }))).status).toBe(404);
  });

  it("brings the records back on reset, and reads changed files", async () => {
    const { server, folder } = await serve(support);
    const names = async () => {
      const { data, error } = await clientOf(server).record(CUSTOMER).select("name").order("id");
      expect(error).toBeNull();
      return (data as { name: string }[]).map((row) => row.name);
    };
    expect(await names()).toEqual(["Acme AB", "Globex"]);
    await server.reset();
    expect(await names()).toEqual(["Acme AB", "Globex"]);

    await folder.write(`definitions/${CUSTOMER}.seed.json`, JSON.stringify([{ id: 5, name: "Initech" }]));
    expect(await names()).toEqual(["Acme AB", "Globex"]);
    await server.reset();
    expect(await names()).toEqual(["Initech"]);

    await folder.write(`definitions/${CUSTOMER}.json`, JSON.stringify({ ...customer, fields: [...customer.fields, { name: "city", type: "text" }] }));
    await folder.write(`definitions/${CUSTOMER}.seed.json`, JSON.stringify([{ id: 5, name: "Initech", city: "Lund" }]));
    await server.reset();
    expect((await clientOf(server).record(CUSTOMER).select("city")).data).toEqual([{ city: "Lund" }]);

    await folder.remove(`definitions/${CUSTOMER}.seed.json`);
    await folder.remove(`definitions/${CUSTOMER}.json`);
    await server.reset();
    expect((await clientOf(server).record(CUSTOMER).select()).status).toBe(404);
    expect((await clientOf(server).record(TICKET).select("id")).data).toHaveLength(3);
  });
});

describe("the size limits of linked records", () => {
  it("refuses rows that link to more than 1,000 different records of one definition", async () => {
    const pairs = Array.from({ length: 501 }, (_, index) => ({ id: index, title: "t", customer_id: index, referrer_id: 1000 + index }));
    const { server } = await serve({ [`${CUSTOMER}.json`]: customer, [`${TICKET}.json`]: ticket, [`${TICKET}.seed.json`]: pairs });
    const select = "a:customer_id(name), b:referrer_id(name)";
    const oaiz = clientOf(server);
    expect((await oaiz.record(TICKET).select(select).order("id").limit(500)).error).toBeNull();
    const { error, status } = await oaiz.record(TICKET).select(select).order("id");
    expect(status).toBe(400);
    expect(error).toMatchObject({
      code: "storage-table-request-invalid",
      message: 'incorrect-input: the rows link to more than 1000 different records of one definition, at the link "b"; read fewer rows',
    });
  });

  it("refuses an answer above 8 MiB, also when one record repeats", async () => {
    const mebibyte = 1024 * 1024;
    const { server } = await serve({
      [`${CUSTOMER}.json`]: customer,
      [`${CUSTOMER}.seed.json`]: [{ id: 1, name: "x".repeat(3 * mebibyte) }, { id: 2, name: "y".repeat(6 * mebibyte) }],
      [`${TICKET}.json`]: ticket,
      [`${TICKET}.seed.json`]: [1, 2, 3].map((id) => ({ id, title: "t", customer_id: 1 })),
    });
    const oaiz = clientOf(server);
    const tooLarge = {
      status: 400,
      error: { code: "storage-table-response-too-large", message: "incorrect-input: the response is larger than 8 MiB; select fewer columns or rows" },
    };
    const select = "id, customer:customer_id(name)";
    expect((await oaiz.record(TICKET).select(select).in("id", ["1", "2"])).error).toBeNull();
    expect(await oaiz.record(TICKET).select(select)).toMatchObject(tooLarge);
    expect(await oaiz.record(CUSTOMER).select()).toMatchObject(tooLarge);
    expect(await oaiz.record(CUSTOMER).getMany(["1", "2"])).toMatchObject(tooLarge);
  });

  it("sees two records with one key behind 1,000 others", async () => {
    const ids = Array.from({ length: 1000 }, (_, index) => index + 1);
    const { server } = await serve({
      [`${CUSTOMER}.json`]: customer,
      [`${CUSTOMER}.seed.json`]: [...ids, 1000].map((id) => ({ id, name: "c" })),
      [`${TICKET}.json`]: ticket,
      [`${TICKET}.seed.json`]: ids.map((id) => ({ id, title: "t", customer_id: id })),
    });
    const select = "id, customer:customer_id(name)";
    const oaiz = clientOf(server);
    expect((await oaiz.record(TICKET).select(select).lt("id", 1000)).linkProblems).toBeUndefined();
    expect((await oaiz.record(TICKET).select(select)).linkProblems).toEqual({ customer: "duplicate" });
  });
});

/** The package README, which the published repository keeps at another depth. */
function readme(): string {
  let folder = new URL("./", import.meta.url);
  while (!existsSync(new URL("README.md", folder))) folder = new URL("../", folder);
  return readFileSync(new URL("README.md", folder), "utf8");
}

describe("the README example", () => {
  it("runs as written", async () => {
    const example = /^```ts\n(\/\/ src\/tickets\.ts\n[^]*?)^```$/m.exec(readme())?.[1];
    expect(example, "the README has the example src/tickets.ts").toBeDefined();
    const { server } = await serve(support);
    vi.stubGlobal("oaizOfReadme", clientOf(server));
    const app = await mkdtemp(join(tmpdir(), "oaiz-readme-"));
    try {
      await writeFile(join(app, "oaiz.ts"), "export const oaiz = (globalThis as any).oaizOfReadme;\n");
      await writeFile(join(app, "tickets.ts"), example!.replace("<ticket definition id>", TICKET));
      const { showTickets, ticketsOfCustomer } = await import(pathToFileURL(join(app, "tickets.ts")).href);
      expect(await showTickets(["3", "1", "999"])).toEqual([
        { title: "No customer", customer: "None" },
        { title: "Login issue", customer: "Acme AB" },
      ]);
      expect(await ticketsOfCustomer("1")).toEqual([
        { id: 1, title: "Login issue" },
        { id: 2, title: "Invoice question" },
      ]);
    } finally {
      await rm(app, { recursive: true, force: true });
    }
  });

  it("names the command that writes a definition file", () => {
    expect(readme()).toContain(
      "oaiz definitions describe <id> --fields id,name,key,title,fields,relationships --json > tests/definitions/<id>.json",
    );
  });
});
