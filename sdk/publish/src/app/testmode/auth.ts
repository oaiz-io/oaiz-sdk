// The test mode's app-host session at `/__oaiz/auth/`: the routes of the OAIZ server's sign-in on
// an app's host that the SDK's app/auth.ts calls, with a page that signs in any member of
// tests/members.json instead of an OAIZ account, and a local HttpOnly cookie for the session.

import { randomBytes } from "node:crypto";

import type { OaizTestMember, OaizTestTeam } from "./members";

/** One member's session with one app. */
export interface SignInSession {
  id: string;
  member: OaizTestMember;
  clientId: string;
}

export interface TestAuth {
  /** Answers a request to the session route, the path after `/__oaiz/auth/`; undefined for a route it does not serve. */
  handle(request: Request, route: string): Promise<Response | undefined>;
  /** Opens a session for memberId in the app clientId and returns the `Cookie` header that carries it. */
  sessionCookie(memberId: string, clientId: string): string;
  /** The session of the request's cookie, or the refusal the OAIZ server's app-host admission answers. */
  authenticate(request: Request): SignInSession | Response;
  /**
   * Authenticates a safe-read request on an app host: admits same-origin GET/HEAD without
   * `X-OAIZ-Request` so plain `<img>` / `<a>` elements can load file content.
   */
  authenticateSafeRead(request: Request): SignInSession | Response;
}

/** The cookie that carries a test session; it holds an opaque id that names a session of this server only. */
export const sessionCookieName = "oaiz_test_session";
const authPath = "/__oaiz/auth";
const accessLifetimeMs = 3_600_000;
const noStore = { "cache-control": "no-store" };
const pageTitle = "Sign in as a test member";
const clearCookie = `${sessionCookieName}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;

/** The test sessions of the members `members` returns, read on every sign-in so a reset members file applies. */
export function createTestAuth(
  members: () => readonly OaizTestMember[],
  teams: () => readonly OaizTestTeam[],
  avatarUrlFor?: (memberId: string) => string | undefined,
): TestAuth {
  const sessions = new Map<string, SignInSession>();

  function open(member: OaizTestMember, clientId: string): string {
    const id = randomBytes(32).toString("base64url");
    sessions.set(id, { id, member, clientId });
    return id;
  }

  /** The session the request's cookie names, if any. */
  function sessionOf(request: Request): [string, SignInSession] | undefined {
    const id = cookieValue(request.headers.get("cookie"), sessionCookieName);
    const session = id === undefined ? undefined : sessions.get(id);
    return id === undefined || session === undefined ? undefined : [id, session];
  }

  function authenticate(request: Request): SignInSession | Response {
    const refused = refuseCrossOrigin(request);
    if (refused !== undefined) return refused;
    return authenticateSession(request);
  }

  function authenticateSafeRead(request: Request): SignInSession | Response {
    const refused =
      request.method === "GET" || request.method === "HEAD"
        ? refuseCrossOriginSafeRead(request)
        : refuseCrossOrigin(request);
    if (refused !== undefined) return refused;
    return authenticateSession(request);
  }

  function authenticateSession(request: Request): SignInSession | Response {
    if (request.headers.has("authorization")) {
      return json(401, { message: "authentication: Invalid token", slug: "invalid-token" }, { "www-authenticate": 'Bearer error="invalid_token"' });
    }
    const found = sessionOf(request);
    if (found === undefined) {
      return json(401, { message: "app session cookie is required", slug: "app-session-required" }, { "www-authenticate": "Bearer" });
    }
    return found[1];
  }

  function signInPage(request: Request): Response {
    const parameters = new URL(request.url).searchParams;
    const read = readSignIn(parameters);
    if (read instanceof Response) return read;
    const hidden = [
      ["client_id", read.clientId],
      ["return", read.returnTo],
    ]
      .map(([name, value]) => `<input type="hidden" name="${name}" value="${escapeHTML(value)}">`)
      .join("");
    const seeded = members();
    const forms =
      seeded.length === 0
        ? "<p>No members can sign in. Add them to tests/members.json.</p>"
        : seeded
            .map(
              (member) =>
                `<form method="post" action="${authPath}/sign-in">${hidden}<button type="submit" name="member" value="${escapeHTML(member.id)}">${escapeHTML(member.name)}</button></form>`,
            )
            .join("\n");
    const body = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>${pageTitle}</title></head>
<body><main><h1>${pageTitle}</h1>
${forms}
</main></body>
</html>
`;
    return new Response(body, {
      status: 200,
      headers: { "content-type": "text/html; charset=utf-8", ...noStore },
    });
  }

  async function signIn(request: Request): Promise<Response> {
    const site = request.headers.get("sec-fetch-site");
    if (site !== null && site !== "same-origin") return json(403, { message: "sign-in must come from the app's page", slug: "app-origin-required" });
    const form = new URLSearchParams(await request.text());
    const read = readSignIn(form);
    if (read instanceof Response) return read;
    const member = members().find((candidate) => candidate.id === form.get("member"));
    if (member === undefined) return json(400, { message: "member is not in tests/members.json", slug: "test-member-unknown" });
    const previous = sessionOf(request);
    if (previous !== undefined) sessions.delete(previous[0]);
    const id = open(member, read.clientId);
    return new Response(null, {
      status: 303,
      headers: { location: read.returnTo, "set-cookie": `${sessionCookieName}=${id}; Path=/; HttpOnly; SameSite=Lax`, ...noStore },
    });
  }

  function session(request: Request): Response {
    const signedIn = authenticate(request);
    if (signedIn instanceof Response) return signedIn;
    const { member } = signedIn;
    const avatarUrl = avatarUrlFor?.(member.id);
    return json(200, {
      sub: member.id,
      email: member.email,
      emailVerified: true,
      name: member.name,
      ...(avatarUrl !== undefined ? { avatarUrl } : {}),
      organisationRole: member.role ?? "member",
      teams: teamsOf(member),
      expiresAt: new Date(Date.now() + accessLifetimeMs).toISOString(),
    }, noStore);
  }

  /** The member's teams by name; a team the file does not name shows its id, because row rules see it too. */
  function teamsOf(member: OaizTestMember): OaizTestTeam[] {
    const names = new Map(teams().map(({ id, name }) => [id, name]));
    return (member.teams ?? [])
      .map((id) => ({ id, name: names.get(id) ?? id }))
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  }

  function refresh(request: Request): Response {
    const refused = refuseCrossOrigin(request);
    if (refused !== undefined) return refused;
    if (sessionOf(request) === undefined) {
      return json(401, { message: "app session must sign in again", slug: "app-session-expired" }, { "set-cookie": clearCookie, ...noStore });
    }
    return new Response(null, { status: 204, headers: noStore });
  }

  function signOut(request: Request): Response {
    const refused = refuseCrossOrigin(request);
    if (refused !== undefined) return refused;
    const found = sessionOf(request);
    if (found !== undefined) sessions.delete(found[0]);
    return new Response(null, { status: 204, headers: { "set-cookie": clearCookie, ...noStore } });
  }

  return {
    async handle(request, route) {
      const method = request.method;
      if (route === "sign-in" && method === "GET") return signInPage(request);
      if (route === "sign-in" && method === "POST") return signIn(request);
      if (route === "session" && method === "GET") return session(request);
      if (route === "refresh" && method === "POST") return refresh(request);
      if (route === "sign-out" && method === "POST") return signOut(request);
      return undefined;
    },
    sessionCookie(memberId, clientId) {
      const member = members().find((candidate) => candidate.id === memberId);
      if (member === undefined) throw new Error(`tests/members.json has no member ${memberId}`);
      return `${sessionCookieName}=${open(member, clientId)}`;
    },
    authenticate,
    authenticateSafeRead,
  };
}

/** The OAIZ server's refusal of a session request that is not from the app's own page with the OAIZ header. */
function refuseCrossOrigin(request: Request): Response | undefined {
  if (request.headers.get("sec-fetch-site") === "same-origin" && request.headers.get("x-oaiz-request") === "1") {
    return undefined;
  }
  return json(403, { message: "app session requests must come from the app's origin", slug: "app-origin-required" }, noStore);
}

/** Same-origin GET/HEAD safe-read check without requiring `X-OAIZ-Request`. */
function refuseCrossOriginSafeRead(request: Request): Response | undefined {
  if (request.headers.get("sec-fetch-site") === "same-origin") {
    return undefined;
  }
  return json(403, { message: "app session requests must come from the app's origin", slug: "app-origin-required" }, noStore);
}

/** The app and return path of a sign-in, or the 400 that refuses it: a client and a path on this host. */
function readSignIn(parameters: URLSearchParams): { clientId: string; returnTo: string } | Response {
  const clientId = parameters.get("client_id") ?? "";
  if (clientId === "") return json(400, { message: "client_id is required", slug: "invalid-request" });
  const returnTo = parameters.get("return") || "/";
  if (!returnTo.startsWith("/") || returnTo.startsWith("//") || returnTo.includes("\\") || returnTo.startsWith(`${authPath}/`)) {
    return json(400, { message: "return must be a path on this host", slug: "invalid-request" });
  }
  return { clientId, returnTo };
}

function cookieValue(header: string | null, name: string): string | undefined {
  for (const part of header?.split(";") ?? []) {
    const separator = part.indexOf("=");
    if (separator > 0 && part.slice(0, separator).trim() === name) return part.slice(separator + 1).trim();
  }
  return undefined;
}

function json(status: number, body: object, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...headers },
  });
}

function escapeHTML(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}
