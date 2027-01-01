import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createClient } from "../../index";

const ORIGIN = "https://notes.oaiz.test";
const API = `${ORIGIN}/__oaiz/api`;
const APP = "7e570000-0000-4000-8000-000000000001";
const DATABASE = "db-1";
const DEFINITION = "7e570000-0000-4000-8000-000000000002";
const EXPIRES_AT = "2026-11-28T12:00:00Z";
const TOOL_REQUEST = {
  arguments: { databaseUuid: DATABASE, sql: "SELECT * FROM notes" },
  executeIntegrationCommand: false,
  executeIntegrationQuery: true,
};

type Answer = { status: number; body?: unknown };

/** A Storage that fails the test on any use: the SDK keeps nothing in the browser. */
function forbiddenStorage(name: string): Storage {
  const refuse = () => {
    throw new Error(`the SDK used ${name}`);
  };
  return {
    get length() {
      return refuse();
    },
    getItem: refuse,
    setItem: refuse,
    removeItem: refuse,
    clear: refuse,
    key: refuse,
  } as Storage;
}

/** BroadcastChannel between the tabs a test opens, delivered asynchronously as browsers do. */
class FakeChannel {
  static open: FakeChannel[] = [];
  onmessage: ((event: MessageEvent) => void) | null = null;
  constructor(readonly name: string) {
    FakeChannel.open.push(this);
  }
  postMessage(data: unknown): void {
    for (const other of FakeChannel.open) {
      if (other !== this && other.name === this.name) {
        queueMicrotask(() => other.onmessage?.({ data } as MessageEvent));
      }
    }
  }
  close(): void {}
}

let page: { origin: string; pathname: string; search: string; hash: string; assign: ReturnType<typeof vi.fn> };
let signedIn: boolean;
let expired: boolean;
let refreshAnswer: Answer;
let signOutAnswer: Answer;
let fetchMock: ReturnType<typeof vi.fn>;

function respond(answer: Answer): Response {
  const body = answer.body === undefined ? null : JSON.stringify(answer.body);
  return new Response(body, { status: answer.status, headers: { "content-type": "application/json" } });
}

/** Core's answer for a cookie request on the app host: refused when signed out or expired. */
function admitted(ok: () => Answer): Answer {
  if (!signedIn) return { status: 401, body: { message: "app session cookie is required", slug: "app-session-required" } };
  if (expired) return { status: 401, body: { message: "token expired", slug: "token-expired" } };
  return ok();
}

beforeEach(() => {
  page = { origin: ORIGIN, pathname: "/notes", search: "?tab=open", hash: "#top", assign: vi.fn() };
  signedIn = true;
  expired = false;
  refreshAnswer = { status: 204 };
  signOutAnswer = { status: 204 };
  FakeChannel.open = [];
  fetchMock = vi.fn(async (input: string, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    if (url === `${ORIGIN}/__oaiz/auth/session` && method === "GET") {
      return respond(admitted(() => ({
        status: 200,
        body: { sub: "member-1", email: "ada@acme.test", emailVerified: true, name: "Ada", expiresAt: EXPIRES_AT },
      })));
    }
    if (url === `${ORIGIN}/__oaiz/auth/refresh` && method === "POST") {
      if (refreshAnswer.status === 204) expired = false;
      else signedIn = false;
      return respond(refreshAnswer);
    }
    if (url === `${ORIGIN}/__oaiz/auth/sign-out` && method === "POST") {
      if (signOutAnswer.status === 204) signedIn = false;
      return respond(signOutAnswer);
    }
    if (url.startsWith(`${API}/storage/databases/`)) {
      return respond(admitted(() => ({ status: 200, body: { rows: [] } })));
    }
    if (url.startsWith(`${API}/storage/definitions/`)) {
      return respond(admitted(() => ({ status: 200, body: { rows: [] } })));
    }
    if (url === `${API}/ingest/tools/storage_query/run`) {
      return respond(admitted(() => ({ status: 200, body: { selector: "storage_query", kind: "native", result: { rows: [] } } })));
    }
    if (url.startsWith(`${API}/user/apps/${APP}/users`)) {
      return respond(admitted(() => ({ status: 200, body: { items: [], hasMore: false, nextCursor: null } })));
    }
    throw new Error(`unexpected request ${method} ${url}`);
  });
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("location", page);
  vi.stubGlobal("sessionStorage", forbiddenStorage("sessionStorage"));
  vi.stubGlobal("localStorage", forbiddenStorage("localStorage"));
  vi.stubGlobal("BroadcastChannel", FakeChannel);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function app() {
  return createClient({ app: APP, database: DATABASE });
}

/** Every request sent, with its method and headers. */
function sent(): { url: string; method: string; headers: Headers; init: RequestInit }[] {
  return fetchMock.mock.calls.map(([url, init]) => {
    const request = (init ?? {}) as RequestInit;
    return { url: String(url), method: request.method ?? "GET", headers: new Headers(request.headers), init: request };
  });
}

function sentTo(url: string) {
  return sent().filter((request) => request.url === url);
}

describe("signIn", () => {
  it("sends the browser to Core's sign-in on this host with the page as the return address", async () => {
    expect(await app().auth.signIn()).toEqual({ error: null });
    expect(page.assign).toHaveBeenCalledTimes(1);
    const target = new URL(page.assign.mock.calls[0]![0] as string, ORIGIN);
    expect(target.origin).toBe(ORIGIN);
    expect(target.pathname).toBe("/__oaiz/auth/sign-in");
    expect(Object.fromEntries(target.searchParams)).toEqual({ client_id: APP, return: "/notes?tab=open#top" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses without a browser", async () => {
    vi.stubGlobal("location", undefined);
    expect((await app().auth.signIn()).error?.code).toBe("auth-browser-required");
  });
});

describe("getSession", () => {
  it("reads the session from this host and carries no token", async () => {
    const session = await app().auth.getSession();
    expect(session).toEqual({
      data: {
        expiresAt: Date.parse(EXPIRES_AT),
        user: { id: "member-1", email: "ada@acme.test", emailVerified: true, name: "Ada" },
      },
      error: null,
    });
    expect(JSON.stringify(session)).not.toMatch(/token/i);
    const [read] = sentTo(`${ORIGIN}/__oaiz/auth/session`);
    expect(read?.headers.get("X-OAIZ-Request")).toBe("1");
    expect(read?.headers.has("Authorization")).toBe(false);
    expect(read?.init.credentials).toBe("same-origin");
  });

  it("answers signed out without a session cookie", async () => {
    signedIn = false;
    expect(await app().auth.getSession()).toEqual({ data: null, error: null });
    expect(sentTo(`${ORIGIN}/__oaiz/auth/refresh`)).toHaveLength(0);
  });

  it("renews an expired session once and reads it again", async () => {
    expired = true;
    const session = await app().auth.getSession();
    expect(session.data?.user.id).toBe("member-1");
    expect(sentTo(`${ORIGIN}/__oaiz/auth/refresh`)).toHaveLength(1);
    expect(sentTo(`${ORIGIN}/__oaiz/auth/session`)).toHaveLength(2);
  });

  it("answers signed out when OAIZ refuses the renewal", async () => {
    expired = true;
    refreshAnswer = { status: 401, body: { message: "app session must sign in again", slug: "app-session-expired" } };
    expect(await app().auth.getSession()).toEqual({ data: null, error: null });
    expect(sentTo(`${ORIGIN}/__oaiz/auth/session`)).toHaveLength(2);
  });

  it("answers signed out when OAIZ has ended the session", async () => {
    fetchMock.mockResolvedValueOnce(respond({ status: 401, body: { message: "session revoked", slug: "session-revoked" } }));
    expect(await app().auth.getSession()).toEqual({ data: null, error: null });
    expect(sentTo(`${ORIGIN}/__oaiz/auth/refresh`)).toHaveLength(0);
  });

  it("reports an answer that is not a session", async () => {
    fetchMock.mockResolvedValueOnce(respond({ status: 503, body: { message: "down", slug: "unavailable" } }));
    expect(await app().auth.getSession()).toEqual({
      data: null,
      error: { message: "down", code: "unavailable", hints: [] },
    });
  });
});

describe("getUser", () => {
  it("answers the signed-in member", async () => {
    expect((await app().auth.getUser()).data).toEqual({
      id: "member-1",
      email: "ada@acme.test",
      emailVerified: true,
      name: "Ada",
    });
  });

  it("parses avatarUrl when OAIZ includes one and ignores empty values", async () => {
    fetchMock.mockResolvedValueOnce(
      respond({
        status: 200,
        body: {
          sub: "member-1",
          email: "ada@acme.test",
          emailVerified: true,
          name: "Ada",
          avatarUrl: "/__oaiz/api/user/member-1/avatar?v=0123456789ab",
          expiresAt: EXPIRES_AT,
        },
      }),
    );
    const withAvatar = await app().auth.getUser();
    expect(withAvatar).toEqual({
      data: {
        id: "member-1",
        email: "ada@acme.test",
        emailVerified: true,
        name: "Ada",
        avatarUrl: "/__oaiz/api/user/member-1/avatar?v=0123456789ab",
      },
      error: null,
    });

    fetchMock.mockResolvedValueOnce(
      respond({
        status: 200,
        body: { sub: "member-1", name: "Ada", avatarUrl: "", expiresAt: EXPIRES_AT },
      }),
    );
    const emptyAvatar = await app().auth.getUser();
    expect(emptyAvatar.data).toEqual({ id: "member-1", name: "Ada" });
  });

  it("answers the member's organisation role and teams", async () => {
    const session = { sub: "member-1", expiresAt: EXPIRES_AT };
    const teams = [{ id: "team-1", name: "Finance" }];
    fetchMock.mockResolvedValueOnce(respond({ status: 200, body: { ...session, organisationRole: "administrator", teams } }));
    expect((await app().auth.getUser()).data).toEqual({ id: "member-1", organisationRole: "administrator", teams });

    fetchMock.mockResolvedValueOnce(respond({ status: 200, body: { ...session, organisationRole: "member", teams: [] } }));
    expect((await app().auth.getUser()).data).toEqual({ id: "member-1", organisationRole: "member", teams: [] });

    fetchMock.mockResolvedValueOnce(respond({ status: 200, body: { ...session, organisationRole: "owner", teams: [{ id: "team-1" }] } }));
    expect((await app().auth.getUser()).data).toEqual({ id: "member-1", teams: [] });
  });

  it("answers the new role and teams after a change, without another sign-in", async () => {
    const auth = app().auth;
    const before = { sub: "member-1", expiresAt: EXPIRES_AT, organisationRole: "member", teams: [] };
    const after = { ...before, organisationRole: "administrator", teams: [{ id: "team-1", name: "Finance" }] };
    fetchMock.mockResolvedValueOnce(respond({ status: 200, body: before }));
    expect((await auth.getUser()).data).toMatchObject({ organisationRole: "member", teams: [] });

    fetchMock
      .mockResolvedValueOnce(respond({ status: 401, body: { message: "authority changed", slug: "authority-refresh-required" } }))
      .mockResolvedValueOnce(respond({ status: 204 }))
      .mockResolvedValueOnce(respond({ status: 200, body: after }));
    expect((await auth.getUser()).data).toMatchObject({ organisationRole: "administrator", teams: after.teams });
    expect(sentTo(`${ORIGIN}/__oaiz/auth/refresh`)).toHaveLength(1);
    expect(page.assign).not.toHaveBeenCalled();
  });

  it("answers signed out without a session", async () => {
    signedIn = false;
    expect((await app().auth.getUser()).error?.code).toBe("auth-signed-out");
  });
});

describe("requests", () => {
  it("go to /__oaiz/api on the page's origin with the OAIZ header and no Authorization", async () => {
    const client = app();
    await client.from("notes").select("id");
    await client.tools.run("storage_query", TOOL_REQUEST);
    await client.database("db-2").listUsers();
    const calls = sent();
    expect(calls.map(({ url }) => new URL(url).pathname)).toEqual([
      `/__oaiz/api/storage/databases/${DATABASE}/rows/select`,
      "/__oaiz/api/ingest/tools/storage_query/run",
      `/__oaiz/api/user/apps/${APP}/users`,
    ]);
    for (const call of calls) {
      expect(new URL(call.url).origin).toBe(ORIGIN);
      expect(call.headers.get("X-OAIZ-Request")).toBe("1");
      expect(call.headers.has("Authorization")).toBe(false);
    }
  });

  it("sends record selects from a no-database app client to same-origin /__oaiz/api with cookie transport", async () => {
    const client = createClient({ app: APP });
    const result = await client.record(DEFINITION).select("id, name");
    expect(result.error).toBeNull();
    const calls = sent();
    expect(calls).toHaveLength(1);
    const [call] = calls;
    expect(call?.url).toBe(`${API}/storage/definitions/${DEFINITION}/rows/select`);
    expect(call?.method).toBe("POST");
    expect(call?.init.credentials).toBe("same-origin");
    expect(call?.headers.get("X-OAIZ-Request")).toBe("1");
    expect(call?.headers.has("Authorization")).toBe(false);
    expect(JSON.parse(call?.init.body as string)).toEqual({ select: "id,name" });
  });

  it("renew once on 401 token-expired and are sent once more", async () => {
    expired = true;
    const client = app();
    const [rows, tool] = await Promise.all([
      client.from("notes").select("id"),
      client.tools.run("storage_query", TOOL_REQUEST),
    ]);
    expect(rows.error).toBeNull();
    expect(tool.error).toBeNull();
    expect(sentTo(`${ORIGIN}/__oaiz/auth/refresh`)).toHaveLength(1);
    const retried = sentTo(`${API}/ingest/tools/storage_query/run`);
    expect(retried).toHaveLength(2);
    expect(JSON.parse(retried[1]!.init.body as string)).toEqual(TOOL_REQUEST);
  });

  it("renew once when the member's access changed since the session's access was issued", async () => {
    let stale = true;
    fetchMock.mockImplementation(async (input: string) => {
      if (String(input).endsWith("/__oaiz/auth/refresh")) {
        stale = false;
        return respond({ status: 204 });
      }
      if (stale) return respond({ status: 401, body: { message: "authority changed", slug: "authority-refresh-required" } });
      return respond({ status: 200, body: { sub: "member-1", expiresAt: EXPIRES_AT } });
    });
    const session = await app().auth.getSession();
    expect(session).toEqual({ data: { expiresAt: Date.parse(EXPIRES_AT), user: { id: "member-1" } }, error: null });
    expect(sentTo(`${ORIGIN}/__oaiz/auth/refresh`)).toHaveLength(1);
    expect(sentTo(`${ORIGIN}/__oaiz/auth/session`)).toHaveLength(2);
  });

  it("are not retried a second time when the renewed session is still refused", async () => {
    expired = true;
    fetchMock.mockImplementation(async (input: string, init?: RequestInit) => {
      if (String(input).endsWith("/__oaiz/auth/refresh")) return respond({ status: 204 });
      void init;
      return respond({ status: 401, body: { message: "token expired", slug: "token-expired" } });
    });
    const answer = await app().from("notes").select("id");
    expect(answer.status).toBe(401);
    expect(answer.error?.code).toBe("token-expired");
    expect(sentTo(`${ORIGIN}/__oaiz/auth/refresh`)).toHaveLength(1);
    expect(sentTo(`${API}/storage/databases/${DATABASE}/rows/select`)).toHaveLength(2);
  });

  it("are not renewed on another refusal", async () => {
    signedIn = false;
    const answer = await app().from("notes").select("id");
    expect(answer.error?.code).toBe("app-session-required");
    expect(sentTo(`${ORIGIN}/__oaiz/auth/refresh`)).toHaveLength(0);
  });

  it("forward cancellation", async () => {
    const controller = new AbortController();
    fetchMock.mockImplementationOnce((_url: string, init: RequestInit) => {
      controller.abort(new Error("Search replaced"));
      return Promise.reject(init.signal?.reason);
    });
    const result = await app().listUsers({ query: "Ann" }, { signal: controller.signal });
    expect(result.status).toBe(0);
    expect(result.error?.message).toBe("Search replaced");
  });
});

describe("signOut", () => {
  it("ends the session on this host with the OAIZ header and tells this tab and the host's other tabs", async () => {
    const tab = app();
    const otherTab = app();
    const here = vi.fn();
    const there = vi.fn();
    tab.auth.onSignOut(here);
    otherTab.auth.onSignOut(there);

    expect(await tab.auth.signOut()).toEqual({ error: null });
    await vi.waitFor(() => expect(there).toHaveBeenCalledTimes(1));
    expect(here).toHaveBeenCalledTimes(1);
    const [request] = sentTo(`${ORIGIN}/__oaiz/auth/sign-out`);
    expect(request?.method).toBe("POST");
    expect(request?.headers.get("X-OAIZ-Request")).toBe("1");
    expect(request?.headers.has("Authorization")).toBe(false);
    expect(await otherTab.auth.getSession()).toEqual({ data: null, error: null });
  });

  it("reports a refusal and tells no tab", async () => {
    signOutAnswer = { status: 403, body: { message: "app session requests must come from the app's origin", slug: "app-origin-required" } };
    const listener = vi.fn();
    const client = app();
    client.auth.onSignOut(listener);
    expect((await client.auth.signOut()).error?.code).toBe("app-origin-required");
    expect(listener).not.toHaveBeenCalled();
  });

  it("stops calling a removed listener", async () => {
    const listener = vi.fn();
    const client = app();
    client.auth.onSignOut(listener)();
    await client.auth.signOut();
    expect(listener).not.toHaveBeenCalled();
  });
});

describe("createClient", () => {
  it("needs exactly one of key and app", () => {
    expect(() => createClient({ url: "https://api.oaiz.test", database: DATABASE } as never)).toThrow(TypeError);
    expect(() => createClient({ url: "https://api.oaiz.test", database: DATABASE, key: "k", app: APP } as never)).toThrow(TypeError);
  });

  it("refuses an app client with a url", () => {
    expect(() => createClient({ url: "https://api.oaiz.test", app: APP, database: DATABASE } as never)).toThrow(
      "page's own origin",
    );
  });
});
