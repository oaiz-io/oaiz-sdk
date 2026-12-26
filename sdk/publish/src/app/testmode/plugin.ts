import { request as httpRequest, type IncomingMessage, type OutgoingHttpHeaders, type ServerResponse } from "node:http";
import { request as httpsRequest } from "node:https";
import { resolve } from "node:path";
import { pipeline } from "node:stream";

import type { Plugin, ViteDevServer } from "vite";

import { createTestServer, type OaizTestServer } from "./server";

export interface OaizTestOptions {
  /** The app's tests folder, relative to the Vite root: `databases/`, `definitions/` and `members.json`. */
  directory?: string;
  /** The OAIZ API origin the dev server sends `/__oaiz/` to outside test mode. */
  api?: string;
}

/** The mode `vite --mode oaiz-test` runs; Vitest's own mode is `test`, so Vitest never starts it. */
const testMode = "oaiz-test";
const appPrefix = "/__oaiz/";
const apiPrefix = "/__oaiz/api";
const authPrefix = "/__oaiz/auth/";
const resetPath = "/__oaiz-test/test/reset";
const appRouteHeader = "x-oaiz-app-route";
const appCookiePrefix = "__Host-oaiz_";
const defaultApi = "https://api.oaiz.io";

/**
 * On the dev server only, and never under Vitest. In `vite --mode oaiz-test` it serves OAIZ
 * sign-in, row requests, record reads and function calls under `/__oaiz/` from local test
 * databases; the folder is read on the first such request and again on every reset request. In any
 * other mode it sends `/__oaiz/` to the OAIZ API origin with the API's own host and the page's host as
 * `X-Forwarded-Host`, so OAIZ signs the member in on the dev server's address.
 */
export function oaizTest({ directory = "tests", api = defaultApi }: OaizTestOptions = {}): Plugin {
  return {
    name: "oaiz-test",
    apply: (_, env) => env.command === "serve" && env.mode !== "test",
    configureServer(server) {
      if (server.config.mode === testMode) {
        serveTestMode(server, resolve(server.config.root, directory));
      } else {
        proxyToOaiz(server, new URL(api));
      }
    },
  };
}

function serveTestMode(server: ViteDevServer, folder: string): void {
  let started: Promise<OaizTestServer> | undefined;

  server.httpServer?.once("close", () => {
    // A start that fails has already answered its request with the error.
    void started?.then((test) => test.close(), () => undefined);
  });

  server.middlewares.use((req, res, next) => {
    const url = req.url ?? "";
    if (!url.startsWith(appPrefix) && !url.startsWith(resetPath)) {
      next();
      return;
    }
    void (async () => {
      if (started === undefined) {
        started = createTestServer({ directory: folder });
        // A failed start is not kept, so the next request starts again from the files.
        started.catch(() => {
          started = undefined;
        });
      }
      const test = await started;
      const request = await fetchRequest(req, server);
      if (request.method === "POST" && new URL(request.url).pathname === resetPath) {
        await test.reset();
        res.statusCode = 204;
        res.end();
        return;
      }
      await writeResponse(res, await test.handle(request));
    })().catch((error: unknown) => {
      // A test file that does not run is for the developer to fix, so its error is the whole
      // answer, as the app client reads it, and is printed where the dev server runs.
      if (res.headersSent) return next(error);
      const message = error instanceof Error ? error.message : String(error);
      server.config.logger.error(`[oaiz-test] ${message}`, { timestamp: true });
      res.statusCode = 500;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ message, slug: "test-mode-setup" }));
    });
  });
}

/**
 * Sends `/__oaiz/auth/*` and `/__oaiz/api/*` to the OAIZ API origin: the request carries the API's
 * host, the page's host as `X-Forwarded-Host` and the app route header naming the route, and
 * `/__oaiz/api` is removed. OAIZ acts for a loopback page host forwarded this way, so it signs the
 * member in on the dev server's address. Of the request's cookies only OAIZ's app cookies go to
 * OAIZ. Answers, their cookies and streams pass through unchanged.
 */
function proxyToOaiz(server: ViteDevServer, api: URL): void {
  const send = api.protocol === "https:" ? httpsRequest : httpRequest;
  server.middlewares.use((req, res, next) => {
    const url = req.url ?? "";
    const routeAPI = url.startsWith(`${apiPrefix}/`);
    const routeAuth = url.startsWith(authPrefix);
    if (!routeAPI && !routeAuth) {
      next();
      return;
    }
    const headers: OutgoingHttpHeaders = { ...req.headers };
    delete headers.connection;
    // A browser sends the dev server its host's cookies of every port and project; OAIZ reads only its app cookies.
    delete headers.cookie;
    const cookies = req.headers.cookie
      ?.split(";")
      .map((cookie) => cookie.trim())
      .filter((cookie) => cookie.startsWith(appCookiePrefix));
    if (cookies !== undefined && cookies.length > 0) headers.cookie = cookies.join("; ");
    delete headers[appRouteHeader];
    headers[appRouteHeader] = routeAPI ? "api" : "auth";
    headers.host = api.host;
    headers["x-forwarded-host"] = req.headers.host;
    headers["x-forwarded-proto"] = server.config.server.https ? "https" : "http";
    const upstream = send(
      {
        protocol: api.protocol,
        hostname: api.hostname,
        port: api.port,
        servername: api.hostname,
        method: req.method,
        path: routeAPI ? url.slice(apiPrefix.length) : url,
        headers,
      },
      (answer) => {
        res.writeHead(answer.statusCode ?? 502, answer.headers);
        pipeline(answer, res, () => undefined);
      },
    );
    // A browser that stops reading, as an aborted stream does, ends the request to OAIZ too.
    res.on("close", () => {
      if (!res.writableFinished) upstream.destroy();
    });
    upstream.on("error", (error) => {
      if (res.closed) return;
      server.config.logger.error(`[oaiz] ${api.origin} did not answer ${url}: ${error.message}`, { timestamp: true });
      if (res.headersSent) {
        res.destroy(error);
        return;
      }
      res.statusCode = 502;
      res.end();
    });
    req.pipe(upstream);
  });
}

/** The Fetch request of a dev-server request, at the address the browser sent it to. */
async function fetchRequest(req: IncomingMessage, server: ViteDevServer): Promise<Request> {
  const protocol = server.config.server.https ? "https" : "http";
  const url = new URL(req.url ?? "/", `${protocol}://${req.headers.host}`);
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    if (value === undefined) continue;
    for (const item of Array.isArray(value) ? value : [value]) headers.append(name, item);
  }
  const method = req.method ?? "GET";
  const chunks: Buffer[] = [];
  if (method !== "GET" && method !== "HEAD") {
    for await (const chunk of req) chunks.push(chunk as Buffer);
  }
  return new Request(url, {
    method,
    headers,
    body: chunks.length === 0 ? undefined : Buffer.concat(chunks),
  });
}

async function writeResponse(res: ServerResponse, response: Response): Promise<void> {
  res.statusCode = response.status;
  response.headers.forEach((value, name) => {
    if (name !== "set-cookie") res.setHeader(name, value);
  });
  const cookies = response.headers.getSetCookie();
  if (cookies.length > 0) res.setHeader("set-cookie", cookies);
  res.end(Buffer.from(await response.arrayBuffer()));
}
