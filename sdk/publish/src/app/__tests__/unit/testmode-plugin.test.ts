import { createServer as createHttpServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";

import { createServer, type Plugin, type ViteDevServer } from "vite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { oaizTest } from "../../testmode/plugin";

function applies(plugin: Plugin, command: "serve" | "build", mode: string): boolean {
  const apply = plugin.apply;
  if (typeof apply !== "function") throw new Error("oaizTest's apply is not a function");
  return apply({}, { command, mode, isSsrBuild: false, isPreview: false });
}

describe("oaizTest", () => {
  it("applies only to the dev server, and never under Vitest", () => {
    const plugin = oaizTest();
    expect(applies(plugin, "serve", "oaiz-test")).toBe(true);
    expect(applies(plugin, "serve", "development")).toBe(true);
    expect(applies(plugin, "build", "oaiz-test")).toBe(false);
    expect(applies(plugin, "build", "production")).toBe(false);
    expect(applies(plugin, "serve", "test")).toBe(false);
  });

  it("loads no PGlite module when the test entry is imported", async () => {
    vi.resetModules();
    const loaded = vi.fn();
    const modules = ["@electric-sql/pglite", "@electric-sql/pglite/contrib/citext", "@electric-sql/pglite-pgvector"];
    for (const name of modules) {
      vi.doMock(name, () => {
        loaded(name);
        return {};
      });
    }
    try {
      const entry = await import("../../testmode/index");
      expect(typeof entry.oaizTest).toBe("function");
      expect(typeof entry.createTestServer).toBe("function");
      expect(loaded).not.toHaveBeenCalled();
    } finally {
      for (const name of modules) {
        vi.doUnmock(name);
      }
    }
  });
});

const ADA = "7e570000-0000-4000-8000-0000000000b1";
const APP = "7e570000-0000-4000-8000-0000000000a1";

const DB = "7e570000-0000-4000-8000-0000000000d1";

function membersFile(name: string): string {
  return JSON.stringify({ members: [{ id: ADA, name, email: "ada@example.test" }] });
}

describe("oaizTest on a Vite dev server", () => {
  let root: string;
  let server: ViteDevServer;
  let origin: string;

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "oaiz-test-plugin-"));
    await mkdir(join(root, "tests", "databases"), { recursive: true });
    await writeFile(join(root, "tests", "members.json"), membersFile("Ada Lovelace"));
    await writeFile(join(root, "tests", "databases", `${DB}.sql`), "");
    await writeFile(join(root, "index.html"), "<!doctype html><title>app</title>\n");
    server = await createServer({
      root,
      configFile: false,
      mode: "oaiz-test",
      logLevel: "silent",
      plugins: [oaizTest()],
      server: { port: 0, strictPort: false, watch: null },
    });
    await server.listen();
    const local = server.resolvedUrls?.local[0];
    if (local === undefined) throw new Error("no dev server address");
    origin = new URL(local).origin;
  }, 60_000);

  afterAll(async () => {
    await server.close();
    await rm(root, { recursive: true, force: true });
  });

  it("signs a member in with a local cookie and answers rows from the database files under tests/", async () => {
    const page = await fetch(`${origin}/__oaiz/auth/sign-in?client_id=${APP}&return=%2F`);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain(">Ada Lovelace</button>");

    const signedIn = await fetch(`${origin}/__oaiz/auth/sign-in`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", "sec-fetch-site": "same-origin" },
      body: new URLSearchParams({ client_id: APP, return: "/", member: ADA }).toString(),
      redirect: "manual",
    });
    expect(signedIn.status).toBe(303);
    const cookie = (signedIn.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    expect(cookie).toMatch(/^oaiz_test_session=/);

    const rows = await fetch(`${origin}/__oaiz/api/storage/databases/${DB}/rows/select`, {
      method: "POST",
      headers: { cookie, "sec-fetch-site": "same-origin", "x-oaiz-request": "1", "content-type": "application/json" },
      body: JSON.stringify({ table: "tasks", select: "id" }),
    });
    expect(((await rows.json()) as { slug: string }).slug).toBe("storage-table-not-found");
  }, 60_000);

  it("reads the members file again on a reset request", async () => {
    await writeFile(join(root, "tests", "members.json"), membersFile("Ada Byron"));

    const reset = await fetch(`${origin}/__oaiz-test/test/reset`, { method: "POST" });
    expect(reset.status).toBe(204);

    const page = await fetch(`${origin}/__oaiz/auth/sign-in?client_id=${APP}`);
    expect(await page.text()).toContain(">Ada Byron</button>");
  });

  it("answers a reset whose seed does not run with the seed file's error", async () => {
    await writeFile(join(root, "tests", "databases", `${DB}.seed.sql`), "INSERT INTO data.nope VALUES (1);\n");
    await fetch(`${origin}/__oaiz/api/storage/databases/${DB}/rows/select`, { method: "POST" });

    const logged = vi.spyOn(server.config.logger, "error");
    const reset = await fetch(`${origin}/__oaiz-test/test/reset`, { method: "POST" });
    const message = `tests/databases/${DB}.seed.sql does not run on its test database: relation "data.nope" does not exist`;
    expect(reset.status).toBe(500);
    expect(reset.headers.get("content-type")).toBe("application/json");
    expect(await reset.json()).toEqual({ message, slug: "test-mode-setup" });
    expect(logged).toHaveBeenCalledWith(`[oaiz-test] ${message}`, { timestamp: true });
    logged.mockRestore();

    await writeFile(join(root, "tests", "databases", `${DB}.seed.sql`), "");
    expect((await fetch(`${origin}/__oaiz-test/test/reset`, { method: "POST" })).status).toBe(204);
 }, 60_000);

  it("answers other test-mode paths as unsupported, and leaves the app's own paths to Vite", async () => {
    const tools = await fetch(`${origin}/__oaiz/api/ingest/tools/storage_query/run`, {
      method: "POST",
    });
    expect(tools.status).toBe(501);
    expect(((await tools.json()) as { slug: string }).slug).toBe("test-mode-unsupported");

    const app = await fetch(`${origin}/`);
    expect(app.status).toBe(200);
    expect(await app.text()).toContain("<title>app</title>");
  });
});

describe("oaizTest outside test mode", () => {
  let root: string;
  let server: ViteDevServer;
  let origin: string;
  let api: string;
  let oaiz: ReturnType<typeof createHttpServer>;
  let received: { method: string; url: string; headers: IncomingMessage["headers"]; body: string }[];
  let openStreamClosed: boolean;

  beforeAll(async () => {
    received = [];
    openStreamClosed = false;
    oaiz = createHttpServer((req, res) => {
      if (req.url === "/ingest/open") {
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write("event: one\ndata: {}\n\n");
        res.on("close", () => {
          openStreamClosed = true;
        });
        return;
      }
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        received.push({ method: req.method ?? "", url: req.url ?? "", headers: req.headers, body: Buffer.concat(chunks).toString() });
        if (req.url === "/ingest/stream") {
          res.writeHead(200, { "content-type": "text/event-stream" });
          res.write("event: one\ndata: {}\n\n");
          setTimeout(() => res.end("event: two\ndata: {}\n\n"), 50);
          return;
        }
        res.writeHead(204, { "set-cookie": ["__Host-oaiz_app=a; Path=/; HttpOnly", "__Host-oaiz_app_refresh=r; Path=/; HttpOnly"] });
        res.end();
      });
    });
    // The machine's own IPv4 loopback address, as the operating system names it.
    const loopback = Object.values(networkInterfaces())
      .flat()
      .find((network) => network?.internal === true && network.family === "IPv4")?.address;
    if (loopback === undefined) throw new Error("no IPv4 loopback interface");
    await new Promise<void>((resolve) => oaiz.listen(0, loopback, resolve));
    api = `http://${loopback}:${(oaiz.address() as AddressInfo).port}`;
    root = await mkdtemp(join(tmpdir(), "oaiz-proxy-plugin-"));
    await writeFile(join(root, "index.html"), "<!doctype html><title>app</title>\n");
    server = await createServer({
      root,
      configFile: false,
      mode: "development",
      logLevel: "silent",
      plugins: [oaizTest({ api })],
      server: { port: 0, strictPort: false, watch: null },
    });
    await server.listen();
    const local = server.resolvedUrls?.local[0];
    if (local === undefined) throw new Error("no dev server address");
    origin = new URL(local).origin;
  }, 60_000);

  afterAll(async () => {
    await server.close();
    await new Promise((resolve) => oaiz.close(resolve));
    await rm(root, { recursive: true, force: true });
  });

  it("sends /__oaiz/api to the API without its prefix, with the API's host, the page's host and the app route header", async () => {
    const answer = await fetch(`${origin}/__oaiz/api/storage/databases/db-1/rows/select?x=1`, {
      method: "POST",
      headers: { "x-oaiz-request": "1", "x-oaiz-app-route": "auth", "content-type": "application/json" },
      body: '{"table":"notes"}',
    });
    expect(answer.status).toBe(204);
    expect(answer.headers.getSetCookie()).toEqual([
      "__Host-oaiz_app=a; Path=/; HttpOnly",
      "__Host-oaiz_app_refresh=r; Path=/; HttpOnly",
    ]);
    const sent = received.at(-1);
    expect(sent).toMatchObject({ method: "POST", url: "/storage/databases/db-1/rows/select?x=1", body: '{"table":"notes"}' });
    expect(sent?.headers.host).toBe(new URL(api).host);
    expect(sent?.headers["x-forwarded-host"]).toBe(new URL(origin).host);
    expect(sent?.headers["x-oaiz-app-route"]).toBe("api");
    expect(sent?.headers["x-oaiz-request"]).toBe("1");
  });

  it("sends /__oaiz/auth to the API unchanged, marked as the auth route", async () => {
    await fetch(`${origin}/__oaiz/auth/sign-in?client_id=app-1&return=%2F`, { redirect: "manual" });
    const sent = received.at(-1);
    expect(sent?.url).toBe("/__oaiz/auth/sign-in?client_id=app-1&return=%2F");
    expect(sent?.headers["x-oaiz-app-route"]).toBe("auth");
    expect(sent?.headers.host).toBe(new URL(api).host);
    expect(sent?.headers["x-forwarded-host"]).toBe(new URL(origin).host);
  });

  it("forwards the page's host in place of a forwarded host the request sends", async () => {
    await fetch(`${origin}/__oaiz/api/user/me`, { headers: { "x-forwarded-host": "evil.example" } });
    const sent = received.at(-1);
    expect(sent?.headers.host).toBe(new URL(api).host);
    expect(sent?.headers["x-forwarded-host"]).toBe(new URL(origin).host);
  });

  it("sends the API only OAIZ's app cookies of every cookie the browser sends", async () => {
    await fetch(`${origin}/__oaiz/api/user/me`, {
      headers: {
        cookie: "session=other-project; __Host-oaiz_app_5173=a; oaiz_sess_id_x=s; __Host-oaiz_app_refresh_5173=r",
      },
    });
    expect(received.at(-1)?.headers.cookie).toBe("__Host-oaiz_app_5173=a; __Host-oaiz_app_refresh_5173=r");

    await fetch(`${origin}/__oaiz/auth/session`, { headers: { cookie: "session=other-project" } });
    expect(received.at(-1)?.headers).not.toHaveProperty("cookie");
  });

  it("streams an answer as it arrives", async () => {
    const answer = await fetch(`${origin}/__oaiz/api/ingest/stream`);
    const reader = answer.body!.getReader();
    const first = new TextDecoder().decode((await reader.read()).value);
    expect(first).toContain("event: one");
    let rest = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      rest += new TextDecoder().decode(value);
    }
    expect(rest).toContain("event: two");
  });

  it("ends the request to the API when the browser stops reading a stream", async () => {
    const controller = new AbortController();
    const answer = await fetch(`${origin}/__oaiz/api/ingest/open`, { signal: controller.signal });
    const reader = answer.body!.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toContain("event: one");
    controller.abort();
    await vi.waitFor(() => expect(openStreamClosed).toBe(true));
  });

  it("leaves every other path to Vite", async () => {
    const count = received.length;
    const app = await fetch(`${origin}/`);
    expect(await app.text()).toContain("<title>app</title>");
    expect((await fetch(`${origin}/__oaiz/status`)).status).not.toBe(204);
    expect(received).toHaveLength(count);
  });
});
