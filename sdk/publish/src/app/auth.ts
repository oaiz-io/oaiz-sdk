import type { OaizError } from "./response";

/** A member's session with an app. It carries no credential: OAIZ keeps those in cookies page code cannot read. */
export interface OaizSession {
  /** When the session's current access expires, in milliseconds since the Unix epoch; OAIZ renews it on use. */
  expiresAt: number;
  /** The signed-in member. */
  user: OaizUser;
}

/** The member a session signs in, as OAIZ releases them to the app. */
export interface OaizUser {
  /** The member's identifier (`sub`). */
  id: string;
  /** The member's email address. */
  email?: string;
  /** Whether OAIZ has confirmed that the member owns `email`. */
  emailVerified?: boolean;
  /** The member's full name. */
  name?: string;
  /** A same-origin URL for the member's profile picture when set in OAIZ. Supports optional `size` (`64`, `128`, `256`) and `format` (`png`, `jpeg`, `webp`, `avif`) query parameters. */
  avatarUrl?: string;
  /**
   * The member's role in the OAIZ organisation, as `oaiz_private.oaiz_organisation_role()` answers it
   * in a row rule. It says nothing about the member's access to the app.
   */
  organisationRole?: OaizOrganisationRole;
  /** The teams the member is in, the same ones `oaiz_private.oaiz_teams()` answers in a row rule; empty when in none. */
  teams?: OaizTeam[];
}

/** A role in an OAIZ organisation. */
export type OaizOrganisationRole = "administrator" | "member" | "app_user";

/** A team of the OAIZ organisation. A team keeps its `id` when it is renamed. */
export interface OaizTeam {
  id: string;
  name: string;
}

/** Every auth method resolves to this or to `{ error }`; none throws. */
export type OaizAuthResponse<T> =
  | { data: T; error: null }
  | { data: null; error: OaizError };

/** Signs a member in to the app with OAIZ from the browser and signs out. */
export interface OaizAuth {
  /** Sends the browser to OAIZ's sign-in on this host; the page loads again at the same address, signed in. */
  signIn(): Promise<{ error: OaizError | null }>;
  /** The current session; `data` is null when no member is signed in on this host. */
  getSession(): Promise<OaizAuthResponse<OaizSession | null>>;
  /** The signed-in member. */
  getUser(): Promise<OaizAuthResponse<OaizUser>>;
  /** Ends the session at OAIZ, in every tab of this host. */
  signOut(): Promise<{ error: OaizError | null }>;
  /** Calls `listener` when the session ends through `signOut` in this or another tab of this host, and answers the function that removes it. */
  onSignOut(listener: () => void): () => void;
}

/** The header OAIZ's app-host admission requires on every fetch. */
export const APP_REQUEST_HEADER = "X-OAIZ-Request";
const AUTH_PATH = "/__oaiz/auth";
const API_PATH = "/__oaiz/api";
/** The slugs of a refused app-host session: no session, an ended one, or one OAIZ does not accept. */
const SIGNED_OUT_SLUGS = new Set(["app-session-required", "app-session-expired", "session-revoked", "invalid-token"]);
/** The slugs of a live session whose access a renewal replaces: expired, or issued before the member's access changed. */
const RENEWABLE_SLUGS = new Set(["token-expired", "authority-refresh-required"]);

/** Whether a 401 refusal slug on an app host can be cleared by one session renewal. */
export function isRenewableAuthSlug(slug: string | undefined): boolean {
  return slug !== undefined && RENEWABLE_SLUGS.has(slug);
}
const SIGNED_OUT_MESSAGE = "signed-out";

const NO_BROWSER: OaizError = {
  message: "Signing in needs a browser page.",
  code: "auth-browser-required",
  hints: [],
};
const SIGNED_OUT: OaizError = {
  message: "No member is signed in to the app.",
  code: "auth-signed-out",
  hints: [],
};

/** The page's origin, or undefined outside a browser page. */
function pageOrigin(): string | undefined {
  const origin = (globalThis as { location?: Location }).location?.origin;
  return origin === undefined || origin === "null" ? undefined : origin;
}

/** The address app calls go to: `/__oaiz/api` on the page's own origin. */
export function appApiBase(): string {
  return `${pageOrigin() ?? ""}${API_PATH}`;
}

/**
 * Headers of an app-host fetch: the OAIZ request header and never an Authorization header. The
 * browser attaches the host's session cookies itself.
 */
export function appRequestHeaders(headers?: HeadersInit): Headers {
  const merged = new Headers(headers);
  merged.delete("Authorization");
  merged.set(APP_REQUEST_HEADER, "1");
  return merged;
}

/**
 * The session of one app on this host. OAIZ runs the sign-in on the host and keeps the session in
 * `HttpOnly` cookies, so this class holds no credential and stores nothing in the browser.
 */
export class AppAuth implements OaizAuth {
  private refreshing: Promise<boolean> | undefined;
  private readonly signOutHooks = new Set<() => Promise<void>>();
  private readonly signOutListeners = new Set<() => void>();
  private readonly channel: BroadcastChannel | undefined;

  constructor(private readonly app: string) {
    if (typeof BroadcastChannel !== "undefined") {
      this.channel = new BroadcastChannel(`oaiz.auth.${app}`);
      this.channel.onmessage = (event: MessageEvent) => {
        if (event.data === SIGNED_OUT_MESSAGE) this.notifySignedOut();
      };
      // Node keeps a process running while a channel is referenced; browsers have no unref.
      (this.channel as { unref?: () => void }).unref?.();
    }
  }

  /**
   * Fetches an app-host address with the OAIZ request header. A 401 `token-expired` or
   * `authority-refresh-required` renews the session once, shared by every caller at that moment,
   * and sends the request once more. A refused renewal ends the session, so that second answer is
   * the signed-out refusal.
   */
  readonly fetch: typeof fetch = async (input, init) => {
    const request = (): RequestInit => ({ ...init, headers: appRequestHeaders(init?.headers), credentials: "same-origin" });
    const response = await fetch(input, request());
    if (response.status !== 401 || !RENEWABLE_SLUGS.has((await refusalSlug(response.clone())) ?? "")) return response;
    if (!(await this.refresh())) return response;
    return fetch(input, request());
  };

  async signIn(): Promise<{ error: OaizError | null }> {
    const location = (globalThis as { location?: Location }).location;
    if (location === undefined || pageOrigin() === undefined) {
      return { error: NO_BROWSER };
    }
    const query = new URLSearchParams({
      client_id: this.app,
      return: `${location.pathname}${location.search}${location.hash}`,
    });
    location.assign(`${AUTH_PATH}/sign-in?${query.toString()}`);
    return { error: null };
  }

  async getSession(): Promise<OaizAuthResponse<OaizSession | null>> {
    let response: Response;
    try {
      response = await this.fetch(`${pageOrigin() ?? ""}${AUTH_PATH}/session`, {
        headers: { Accept: "application/json" },
      });
    } catch (cause) {
      return { data: null, error: transportError(cause) };
    }
    const body = await readJSON(response);
    if (response.status === 401 && isRecord(body) && typeof body.slug === "string" && SIGNED_OUT_SLUGS.has(body.slug)) {
      return { data: null, error: null };
    }
    const session = response.ok ? parseSession(body) : undefined;
    if (session === undefined) {
      return { data: null, error: answerError(response.status, body) };
    }
    return { data: session, error: null };
  }

  async getUser(): Promise<OaizAuthResponse<OaizUser>> {
    const session = await this.getSession();
    if (session.error !== null) return { data: null, error: session.error };
    if (session.data === null) return { data: null, error: SIGNED_OUT };
    return { data: session.data.user, error: null };
  }

  async signOut(): Promise<{ error: OaizError | null }> {
    await Promise.all([...this.signOutHooks].map((hook) => hook()));
    let response: Response;
    try {
      response = await fetch(`${pageOrigin() ?? ""}${AUTH_PATH}/sign-out`, {
        method: "POST",
        headers: appRequestHeaders(),
        credentials: "same-origin",
      });
    } catch (cause) {
      return { error: transportError(cause) };
    }
    if (response.status !== 204) {
      return { error: answerError(response.status, await readJSON(response)) };
    }
    this.channel?.postMessage(SIGNED_OUT_MESSAGE);
    this.notifySignedOut();
    return { error: null };
  }

  onSignOut(listener: () => void): () => void {
    this.signOutListeners.add(listener);
    return () => {
      this.signOutListeners.delete(listener);
    };
  }

  /** Runs `hook` before a sign-out ends the session, and answers the function that removes it. `hook` must not reject. */
  beforeSignOut(hook: () => Promise<void>): () => void {
    this.signOutHooks.add(hook);
    return () => {
      this.signOutHooks.delete(hook);
    };
  }

  /**
   * Renews the session's cookies; true when OAIZ answered, renewed or refused, and false when no
   * answer arrived. One renewal runs at a time.
   * @internal
   */
  refresh(): Promise<boolean> {
    this.refreshing ??= (async () => {
      try {
        await fetch(`${pageOrigin() ?? ""}${AUTH_PATH}/refresh`, {
          method: "POST",
          headers: appRequestHeaders(),
          credentials: "same-origin",
        });
        return true;
      } catch {
        return false;
      }
    })().finally(() => {
      this.refreshing = undefined;
    });
    return this.refreshing;
  }

  private notifySignedOut(): void {
    for (const listener of [...this.signOutListeners]) listener();
  }
}

async function readJSON(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return undefined;
  }
}

async function refusalSlug(response: Response): Promise<string | undefined> {
  const body = await readJSON(response);
  return isRecord(body) && typeof body.slug === "string" ? body.slug : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** The session `GET /__oaiz/auth/session` answers, or undefined when the answer is not one. */
function parseSession(body: unknown): OaizSession | undefined {
  if (!isRecord(body) || typeof body.sub !== "string" || typeof body.expiresAt !== "string") {
    return undefined;
  }
  const expiresAt = Date.parse(body.expiresAt);
  if (Number.isNaN(expiresAt)) return undefined;
  const user: OaizUser = { id: body.sub };
  if (typeof body.email === "string") user.email = body.email;
  if (typeof body.emailVerified === "boolean") user.emailVerified = body.emailVerified;
  if (typeof body.name === "string") user.name = body.name;
  if (typeof body.avatarUrl === "string" && body.avatarUrl !== "") user.avatarUrl = body.avatarUrl;
  if (isOrganisationRole(body.organisationRole)) user.organisationRole = body.organisationRole;
  if (Array.isArray(body.teams)) user.teams = body.teams.filter(isTeam).map(({ id, name }) => ({ id, name }));
  return { expiresAt, user };
}

function isOrganisationRole(value: unknown): value is OaizOrganisationRole {
  return value === "administrator" || value === "member" || value === "app_user";
}

function isTeam(value: unknown): value is OaizTeam {
  return isRecord(value) && typeof value.id === "string" && typeof value.name === "string";
}

/** An OAIZ answer that is not a success, with the code its body names. */
function answerError(status: number, body: unknown): OaizError {
  if (isRecord(body) && typeof body.message === "string") {
    return {
      message: body.message,
      code: typeof body.slug === "string" ? body.slug : "",
      hints: Array.isArray(body.hints) ? body.hints.filter((hint): hint is string => typeof hint === "string") : [],
    };
  }
  return { message: `OAIZ answered ${status}.`, code: "", hints: [] };
}

/** No answer arrived; the code is empty, as for a query the builder could not send. */
function transportError(cause: unknown): OaizError {
  return { message: cause instanceof Error ? cause.message : String(cause), code: "", hints: [] };
}
