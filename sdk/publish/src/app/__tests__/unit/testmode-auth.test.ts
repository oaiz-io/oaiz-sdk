import { readFileSync } from "node:fs";

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { createClient } from "../../index";
import { createTestServer, type OaizTestServer } from "../../testmode/server";
import { testFolder, type TestFolder } from "../fixtures/testmode-folder";

const schemaSQL = readFileSync(new URL("../fixtures/rowcontract/test_schema.sql", import.meta.url), "utf8");

const ORIGIN = "http://app.example.test:4381";
const ADA = "7e570000-0000-4000-8000-0000000000b1";
const GRACE = "7e570000-0000-4000-8000-0000000000b2";
const APP = "7e570000-0000-4000-8000-0000000000a1";
const DB = "7e570000-0000-4000-8000-0000000000d1";
const SAME_ORIGIN = { "sec-fetch-site": "same-origin", "x-oaiz-request": "1" };

let folder: TestFolder;
let server: OaizTestServer;

beforeAll(async () => {
  folder = await testFolder({
    "members.json": JSON.stringify({
      members: [
        { id: ADA, name: "Ada Lovelace", email: "ada@example.test" },
        { id: GRACE, name: "Grace <Hopper> & co", email: "grace@example.test" },
      ],
    }),
    [`databases/${DB}.sql`]: schemaSQL,
    [`databases/${DB}.seed.sql`]: "INSERT INTO data.projects (name) VALUES ('Launch');\n",
  });
  server = await createTestServer({ directory: folder.directory });
  // The first request opens the database.
  expect((await selectProjects(server.sessionCookie(ADA, APP))).status).toBe(200);
}, 60_000);

afterAll(async () => {
  await server.close();
  await folder.dispose();
});

function get(path: string, headers: Record<string, string> = {}): Promise<Response> {
  return server.handle(new Request(`${ORIGIN}${path}`, { headers }));
}

function post(path: string, headers: Record<string, string>, form?: Record<string, string>): Promise<Response> {
  return server.handle(
    new Request(`${ORIGIN}${path}`, {
      method: "POST",
      headers: form === undefined ? headers : { ...headers, "content-type": "application/x-www-form-urlencoded" },
      body: form === undefined ? undefined : new URLSearchParams(form).toString(),
    }),
  );
}

function selectProjects(cookie: string): Promise<Response> {
  return server.handle(
    new Request(`${ORIGIN}/__oaiz/api/storage/databases/${DB}/rows/select`, {
      method: "POST",
      headers: { ...SAME_ORIGIN, cookie, "content-type": "application/json" },
      body: JSON.stringify({ table: "projects", select: "name" }),
    }),
  );
}

/** The cookie a Set-Cookie header sets, as a Cookie header. */
function cookieOf(response: Response): string {
  return (response.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
}

async function signInAs(member: string, returnTo = "/tasks"): Promise<Response> {
  return post("/__oaiz/auth/sign-in", { "sec-fetch-site": "same-origin" }, { client_id: APP, return: returnTo, member });
}

describe("test sign-in", () => {
  it("shows one button per member of the members file, named by the member's name", async () => {
    const page = await get(`/__oaiz/auth/sign-in?client_id=${APP}&return=%2Ftasks%3Ftab%3Dopen`);
    expect(page.status).toBe(200);
    expect(page.headers.get("cache-control")).toBe("no-store");
    const html = await page.text();
    expect(html).toContain(`>Ada Lovelace</button>`);
    expect(html).toContain(`>Grace &lt;Hopper&gt; &amp; co</button>`);
    expect(html).toContain(`name="return" value="/tasks?tab=open"`);
  });

  it.each(["https://evil.test/", "//evil.test/", "/__oaiz/auth/session", "tasks"])(
    "refuses the return address %s",
    async (returnTo) => {
      const page = await get(`/__oaiz/auth/sign-in?client_id=${APP}&return=${encodeURIComponent(returnTo)}`);
      expect(page.status).toBe(400);
    },
  );

  it("sets a local HttpOnly session cookie that carries no token and returns to the page", async () => {
    const answer = await signInAs(ADA, "/tasks?tab=open");
    expect(answer.status).toBe(303);
    expect(answer.headers.get("location")).toBe("/tasks?tab=open");
    const setCookie = answer.headers.get("set-cookie") ?? "";
    expect(setCookie).toMatch(/^oaiz_test_session=[A-Za-z0-9_-]{43}; Path=\/; HttpOnly; SameSite=Lax$/);
    expect(await answer.text()).toBe("");
  });

  it("refuses a member the members file does not hold, and a sign-in posted from another site", async () => {
    expect((await signInAs("7e570000-0000-4000-8000-0000000000ff")).status).toBe(400);
    const forged = await post(
      "/__oaiz/auth/sign-in",
      { "sec-fetch-site": "cross-site" },
      { client_id: APP, return: "/", member: ADA },
    );
    expect(forged.status).toBe(403);
    expect(forged.headers.get("set-cookie")).toBeNull();
  });
});

describe("test session", () => {
  it("answers the signed-in member and an expiry, and no token", async () => {
    const cookie = cookieOf(await signInAs(ADA));
    const answer = await get("/__oaiz/auth/session", { ...SAME_ORIGIN, cookie });
    expect(answer.status).toBe(200);
    const body = (await answer.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ sub: ADA, name: "Ada Lovelace", email: "ada@example.test", emailVerified: true });
    expect(Date.parse(body.expiresAt as string)).toBeGreaterThan(Date.now());
    expect(JSON.stringify(body)).not.toMatch(/token/i);
  });

  it("answers Core's refusals for no cookie, another site and a missing OAIZ header", async () => {
    const cookie = cookieOf(await signInAs(ADA));
    const none = await get("/__oaiz/auth/session", SAME_ORIGIN);
    expect(none.status).toBe(401);
    expect(((await none.json()) as { slug: string }).slug).toBe("app-session-required");
    const sibling = await get("/__oaiz/auth/session", { cookie, "sec-fetch-site": "same-site", "x-oaiz-request": "1" });
    expect(sibling.status).toBe(403);
    expect(((await sibling.json()) as { slug: string }).slug).toBe("app-origin-required");
    const noHeader = await get("/__oaiz/auth/session", { cookie, "sec-fetch-site": "same-origin" });
    expect(noHeader.status).toBe(403);
  });

  it("renews a session it holds and refuses one it does not", async () => {
    const cookie = cookieOf(await signInAs(ADA));
    expect((await post("/__oaiz/auth/refresh", { ...SAME_ORIGIN, cookie })).status).toBe(204);
    const unknown = await post("/__oaiz/auth/refresh", { ...SAME_ORIGIN, cookie: "oaiz_test_session=gone" });
    expect(unknown.status).toBe(401);
    expect(((await unknown.json()) as { slug: string }).slug).toBe("app-session-expired");
    expect(unknown.headers.get("set-cookie")).toContain("Max-Age=0");
  });

  it("ends the session on sign-out, so its cookie no longer reads rows", async () => {
    const cookie = cookieOf(await signInAs(ADA));
    expect((await selectProjects(cookie)).status).toBe(200);
    const signedOut = await post("/__oaiz/auth/sign-out", { ...SAME_ORIGIN, cookie });
    expect(signedOut.status).toBe(204);
    expect(signedOut.headers.get("set-cookie")).toContain("Max-Age=0");
    expect((await selectProjects(cookie)).status).toBe(401);
    expect((await post("/__oaiz/auth/sign-out", { cookie })).status).toBe(403);
  });
});

describe("the SDK's own sign-in against the test mode", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("signs a member in, reads rows as them and signs out, with nothing in page storage", async () => {
    const page = { origin: ORIGIN, pathname: "/tasks", search: "?tab=open", hash: "", assign: vi.fn() };
    const forbidden = () => {
      throw new Error("the SDK used page storage");
    };
    const storage = { getItem: forbidden, setItem: forbidden, removeItem: forbidden, clear: forbidden, key: forbidden };
    vi.stubGlobal("sessionStorage", storage);
    vi.stubGlobal("localStorage", storage);
    vi.stubGlobal("location", page);
    // A browser's cookie jar for the page's origin, and the headers the browser adds to same-origin fetches.
    let jar = "";
    vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      headers.set("sec-fetch-site", "same-origin");
      if (jar !== "") headers.set("cookie", jar);
      const answer = await server.handle(new Request(new URL(String(input), ORIGIN), { ...init, headers }));
      const set = answer.headers.get("set-cookie");
      if (set !== null) jar = set.includes("Max-Age=0") ? "" : (set.split(";")[0] ?? "");
      return answer;
    });
    const client = createClient({ app: APP, database: DB });

    expect((await client.auth.getSession()).data).toBeNull();
    expect((await client.auth.signIn()).error).toBeNull();
    const signInPage = String(page.assign.mock.calls[0][0]);
    const picker = await (await get(signInPage)).text();
    const form = /<form [^>]*>((?:<input [^>]*>)*)<button [^>]*value="([^"]*)">Ada Lovelace</.exec(picker);
    expect(form).not.toBeNull();
    const fields = Object.fromEntries(
      [...(form?.[1] ?? "").matchAll(/name="([^"]*)" value="([^"]*)"/g)].map(([, name, value]) => [name, value]),
    );
    const approval = await signInAs(form?.[2] ?? "", fields.return);
    expect(approval.headers.get("location")).toBe("/tasks?tab=open");
    jar = cookieOf(approval);

    const session = await client.auth.getSession();
    expect(session.error).toBeNull();
    expect(session.data?.user).toEqual({ id: ADA, name: "Ada Lovelace", email: "ada@example.test", emailVerified: true, organisationRole: "member", teams: [] });
    expect(await client.from("projects").select("name")).toMatchObject({ data: [{ name: "Launch" }], error: null });

    const signedOutCookie = jar;
    expect((await client.auth.signOut()).error).toBeNull();
    expect(jar).toBe("");
    expect((await client.auth.getSession()).data).toBeNull();
    expect((await selectProjects(signedOutCookie)).status).toBe(401);
  });
});
