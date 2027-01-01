import { readFileSync } from "node:fs";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createTestServer, type OaizTestServer } from "../../testmode/server";
import { testFolder, type TestFolder } from "../fixtures/testmode-folder";

const schemaSQL = readFileSync(new URL("../fixtures/rowcontract/test_schema.sql", import.meta.url), "utf8");

const APP = "7e570000-0000-4000-8000-0000000000a1";
const DB = "7e570000-0000-4000-8000-0000000000d1";
const FINANCE = "7e570000-0000-4000-8000-000000000101";
const ADMINISTRATOR = "7e570000-0000-4000-8000-0000000000b1";
const MEMBER = "7e570000-0000-4000-8000-0000000000b2";
const TEAMMATE = "7e570000-0000-4000-8000-0000000000b3";
const APP_USER = "7e570000-0000-4000-8000-0000000000b4";
const SAME_ORIGIN = { "sec-fetch-site": "same-origin", "x-oaiz-request": "1" };

let folder: TestFolder;
let server: OaizTestServer;

beforeAll(async () => {
  folder = await testFolder({
    "members.json": JSON.stringify({
      teams: [{ id: FINANCE, name: "Finance" }],
      members: [
        { id: ADMINISTRATOR, name: "Ada", email: "ada@example.test", role: "administrator" },
        { id: MEMBER, name: "Max", email: "max@example.test" },
        { id: TEAMMATE, name: "Tess", email: "tess@example.test", teams: [FINANCE] },
        { id: APP_USER, name: "Uma", email: "uma@example.test", role: "app_user" },
      ],
    }),
    [`databases/${DB}.sql`]: `${schemaSQL}
CREATE TABLE data.notices (body text NOT NULL, reader_role text, reader_team uuid);
GRANT SELECT ON data.notices TO PUBLIC;
ALTER TABLE data.notices ENABLE ROW LEVEL SECURITY;
CREATE POLICY readers ON data.notices FOR SELECT USING (
  reader_role = (SELECT oaiz_private.oaiz_organisation_role()) OR reader_team = ANY (oaiz_private.oaiz_teams()));
`,
    [`databases/${DB}.seed.sql`]: `INSERT INTO data.notices VALUES
  ('administrators', 'administrator', NULL), ('members', 'member', NULL), ('app users', 'app_user', NULL), ('finance', NULL, '${FINANCE}');
`,
  });
  server = await createTestServer({ directory: folder.directory });
  // The first request opens the database.
  await noticesFor(MEMBER);
}, 60_000);

afterAll(async () => {
  await server.close();
  await folder.dispose();
});

async function call(member: string, path: string, body?: object): Promise<Record<string, unknown>> {
  const answer = await server.handle(
    new Request(`http://app.example.test:4381${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { ...SAME_ORIGIN, cookie: server.sessionCookie(member, APP), "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
  const text = await answer.text();
  expect(answer.status, text).toBe(200);
  return JSON.parse(text) as Record<string, unknown>;
}

async function noticesFor(member: string): Promise<string[]> {
  const read = await call(member, `/__oaiz/api/storage/databases/${DB}/rows/select`, { table: "notices", select: "body" });
  return (read.rows as { body: string }[]).map(({ body }) => body).sort();
}

describe("the role and teams of a test member", () => {
  it.each([
    { member: ADMINISTRATOR, organisationRole: "administrator", teams: [], sees: ["administrators"] },
    { member: MEMBER, organisationRole: "member", teams: [], sees: ["members"] },
    { member: TEAMMATE, organisationRole: "member", teams: [{ id: FINANCE, name: "Finance" }], sees: ["finance", "members"] },
    { member: APP_USER, organisationRole: "app_user", teams: [], sees: ["app users"] },
  ])("are the same in the session and in row rules for $organisationRole", async ({ member, organisationRole, teams, sees }) => {
    expect(await call(member, "/__oaiz/auth/session")).toMatchObject({ sub: member, organisationRole, teams });
    expect(await noticesFor(member)).toEqual(sees);
  });
});
