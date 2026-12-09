import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join, resolve, sep } from "node:path";

import { createTestAuth } from "./auth";
import { createTestBucketStore, fileStoreNotEnabled, refuseCrossSiteBucketRequest } from "./buckets";
import { openTestDatabase, type TestDatabase } from "./database";
import { createTestDatabaseFileStore } from "./database-files";
import { createTestFileStore } from "./files";
import { parseJson, stringifyJson, type JsonValue } from "./json";
import { defaultGrant, parseMembers, type OaizTestMembers } from "./members";
import { RowsRefusal } from "./rows/errors";
import { runRowsRequest, type RowsCaller } from "./rows/execute";
import { runFunctionCall } from "./rows/functions";
import { decodeFunctionCall, decodeRowsRequest, type RowsOperation } from "./rows/request";
import type { TableReadResult } from "./rows/table";

export interface OaizTestServerOptions {
  /**
   * The app's tests folder: `databases/<id>.sql` is the schema of the database with that id,
   * `databases/<id>.seed.sql` its seed, and `members.json` who can sign in.
   */
  directory: string;
}

/**
 * Answers an app's OAIZ requests on its own origin, `/__oaiz/auth/` and `/__oaiz/api/`, from one
 * local test database per id.
 */
export interface OaizTestServer {
  handle(request: Request): Promise<Response>;
  /** The `Cookie` header of a session that signs memberId in to the app clientId. */
  sessionCookie(memberId: string, clientId: string): string;
  /**
   * Reads the folder again, then empties every open database and runs its seed. A database whose
   * schema file changed is built again; one whose schema file is gone is closed.
   */
  reset(): Promise<void>;
  close(): Promise<void>;
}

const authPrefix = "/__oaiz/auth/";
const apiPrefix = "/__oaiz/api";

const rowsRoute =
  /^\/__oaiz\/api\/storage\/databases\/([^/]+)\/rows\/(select|insert|upsert|update|delete)$/;

const functionCallRoute = /^\/__oaiz\/api\/storage\/databases\/([^/]+)\/functions\/call$/;

const appUsersRoute = /^\/__oaiz\/api\/user\/apps\/([^/]+)\/users$/;
const userAvatarRoute = /^\/__oaiz\/api\/user\/([^/]+)\/avatar$/;
const databaseFilesUploadRoute = /^\/storage\/databases\/([^/]+)\/files$/;
const databaseFileContentRoute = /^\/storage\/databases\/([^/]+)\/files\/([^/]+)\/content$/;
const databaseFileMetadataRoute = /^\/storage\/databases\/([^/]+)\/files\/([^/]+)$/;
const bucketLookupRoute = /^\/storage\/buckets\/lookup$/;
const bucketObjectRoutes = [
  ["upload", /^\/storage\/buckets\/([^/]+)\/objects\/upload$/],
  ["list", /^\/storage\/buckets\/([^/]+)\/objects\/list$/],
  ["get", /^\/storage\/buckets\/([^/]+)\/objects\/get$/],
  ["content", /^\/storage\/buckets\/([^/]+)\/objects\/content$/],
  ["delete", /^\/storage\/buckets\/([^/]+)\/objects\/delete$/],
  ["search", /^\/storage\/buckets\/([^/]+)\/search$/],
  ["text", /^\/storage\/buckets\/([^/]+)\/objects\/text$/],
  ["reindex", /^\/storage\/buckets\/([^/]+)\/objects\/reindex$/],
  ["uploadStart", /^\/storage\/buckets\/([^/]+)\/uploads\/start$/],
  ["uploadPart", /^\/storage\/buckets\/([^/]+)\/uploads\/part$/],
  ["uploadComplete", /^\/storage\/buckets\/([^/]+)\/uploads\/complete$/],
  ["uploadAbort", /^\/storage\/buckets\/([^/]+)\/uploads\/abort$/],
] as const;
const filesUploadRoute = /^\/query\/files$/;
const fileContentRoute = /^\/query\/files\/([^/]+)\/content$/;
const fileMetadataRoute = /^\/query\/files\/([^/]+)$/;
const eventPublishRoute = /^\/ingest\/event\/publish$/;

/** The page sizes the OAIZ server accepts for a collection. */
const defaultPageSize = 20;
const maxPageSize = 100;
const maxSearchLength = 256;

/** The OAIZ server's answer for an app the caller cannot read. */
const appNotFound = { message: "app not found", slug: "app-not-found" };

const unsupported = {
  slug: "test-mode-unsupported",
  message:
    "OAIZ test mode runs sign-in, the app's user list, row requests, function calls, file uploads and event publishing only. Tools, workflow runs, model calls, embeddings and chat need OAIZ.",
};

/** The OAIZ server's answer for a database the app holds no grant on. */
const databaseNotFound = {
  message: "the managed database was not found",
  slug: "storage-database-access-denied",
};

/** One database's two files, as read from the folder. */
interface DatabaseFiles {
  schemaSQL: string;
  seedSQL: string;
}

/** One test member's avatar file loaded from the tests folder. */
interface TestAvatar {
  bytes: Buffer;
  contentType: string;
  sha256: string;
  url: string;
}

/** What the folder holds: the members file, loaded avatars, and every database's files, by lower-case id. */
interface TestFiles {
  members: OaizTestMembers;
  avatars: Map<string, TestAvatar>;
  databases: Map<string, DatabaseFiles>;
}

/** A database the server has built, from schemaSQL. */
interface OpenDatabase {
  schemaSQL: string;
  database: Promise<TestDatabase>;
}

/**
 * Reads the folder and signs in its members. A database is built from its schema and seeded on its
 * first request, so a test that reads one of an app's databases runs one PGlite.
 */
export async function createTestServer(options: OaizTestServerOptions): Promise<OaizTestServer> {
  let files = await readTestFiles(options.directory);
  const open = new Map<string, OpenDatabase>();

  const build = (id: string, database: DatabaseFiles): OpenDatabase => {
    const built = (async () => {
      const opened = await openTestDatabase(database.schemaSQL, databaseFile(id, ".sql"));
      try {
        await seed(opened, id, database.seedSQL);
      } catch (error) {
        await opened.close();
        throw error;
      }
      return opened;
    })();
    const entry = { schemaSQL: database.schemaSQL, database: built };
    // A database that fails to build is not kept, so the next request builds it again from its files.
    built.catch(() => {
      if (open.get(id) === entry) open.delete(id);
    });
    open.set(id, entry);
    return entry;
  };

  const databaseFor = (id: string): Promise<TestDatabase> | undefined => {
    const database = files.databases.get(id);
    if (database === undefined) return undefined;
    return (open.get(id) ?? build(id, database)).database;
  };

  const auth = createTestAuth(
    () => files.members.members,
    (memberId) => files.avatars.get(memberId.toLowerCase())?.url,
  );
  const fileStore = createTestFileStore();
  const databaseFileStore = createTestDatabaseFileStore();
  const bucketStore = createTestBucketStore(() => files.members.buckets ?? [], () => files.members.grants);

  /**
   * Signs the request in, reads its body with decode before it looks the database up, as the OAIZ server
   * does, and answers what run returns as a 200 JSON body, or the OAIZ server's refusal.
   */
  async function storageRequest<Decoded>(
    request: Request,
    id: string,
    decode: (body: string) => Decoded,
    run: (database: TestDatabase, caller: RowsCaller, decoded: Decoded, sessionId: string) => Promise<string>,
  ): Promise<Response> {
    const signedIn = auth.authenticate(request);
    if (signedIn instanceof Response) return signedIn;
    const caller: RowsCaller = {
      subject: signedIn.member.id,
      organisationRole: signedIn.member.role ?? "member",
      teams: signedIn.member.teams ?? [],
      capability: files.members.grants[id] ?? defaultGrant,
      app: signedIn.clientId,
    };
    try {
      const decoded = decode(await request.text());
      const database = databaseFor(id);
      if (database === undefined) return json(404, databaseNotFound);
      return new Response(await run(await database, caller, decoded, signedIn.id), {
        status: 200,
        headers: { "content-type": "application/json; charset=utf-8" },
      });
    } catch (error) {
      if (error instanceof RowsRefusal) return json(error.status, error.body());
      throw error;
    }
  }

  const rows = (request: Request, id: string, operation: RowsOperation) =>
    storageRequest(
      request,
      id,
      (body) => decodeRowsRequest(operation, body),
      async (database, caller, decoded, sessionId) =>
        rowsBody(
          await runRowsRequest(database, caller, decoded),
          (decoded.read ?? decoded.write).singular,
          (hydratedRows, filePaths) => databaseFileStore.hydrateRows(hydratedRows, filePaths, id, sessionId),
        ),
    );

  /**
   * Lists the members who can sign in, as the OAIZ server lists an app's audience: by descending
   * id, filtered by a case-insensitive name search or one user id, one page per cursor.
   */
  function listAppUsers(request: Request, appId: string): Response {
    const signedIn = auth.authenticate(request);
    if (signedIn instanceof Response) return signedIn;
    if (signedIn.clientId.toLowerCase() !== appId.toLowerCase()) return json(404, appNotFound);
    const params = new URL(request.url).searchParams;
    const unknown = [...params.keys()].find((key) => !["cursor", "pageSize", "query", "userId"].includes(key));
    if (unknown !== undefined) {
      return json(400, { message: `unsupported query parameter: ${unknown}`, slug: "unsupported-query-parameter" });
    }
    const rawSize = params.get("pageSize");
    const pageSize = rawSize === null || rawSize === "" ? defaultPageSize : Number(rawSize);
    if (!Number.isInteger(pageSize)) return json(400, { message: "pageSize must be a whole number", slug: "invalid-page-size" });
    if (pageSize < 1 || pageSize > maxPageSize) {
      return json(400, { message: `pageSize must be between 1 and ${maxPageSize}`, slug: "invalid-page-size" });
    }
    const search = (params.get("query") ?? "").toLowerCase();
    if (new TextEncoder().encode(search).length > maxSearchLength) {
      return json(400, { message: `search query must be at most ${maxSearchLength} bytes`, slug: "search-query-too-long" });
    }
    const cursor = params.get("cursor")?.toLowerCase() || undefined;
    const userId = params.get("userId")?.toLowerCase() || undefined;
    const audience = files.members.members
      .filter((member) => cursor === undefined || member.id.toLowerCase() < cursor)
      .filter((member) => userId === undefined || member.id.toLowerCase() === userId)
      .filter((member) => member.name.toLowerCase().includes(search))
      .sort((a, b) => (a.id.toLowerCase() < b.id.toLowerCase() ? 1 : -1));
    const items = audience.slice(0, pageSize).map(({ id, name }) => {
      const avatar = files.avatars.get(id.toLowerCase());
      return avatar === undefined ? { id, name } : { id, name, avatarUrl: avatar.url };
    });
    const hasMore = audience.length > pageSize;
    return new Response(
      JSON.stringify({ items, nextCursor: hasMore ? items[items.length - 1].id : null, hasMore }),
      { status: 200, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } },
    );
  }

  /** Serves a test member's profile picture under the same safe-read rules as Core's `/user/{userUUID}/avatar`. */
  function getUserAvatar(request: Request, userId: string): Response {
    const signedIn = auth.authenticateSafeRead(request);
    if (signedIn instanceof Response) return signedIn;
    const params = new URL(request.url).searchParams;
    const rawFormat = params.get("format");
    if (rawFormat !== null && !["png", "jpeg", "webp", "avif"].includes(rawFormat)) {
      return json(400, { message: "Image format must be png, jpeg, webp or avif", slug: "identity-image-format-invalid" });
    }
    const rawSize = params.get("size");
    if (rawSize !== null && !["64", "128", "256"].includes(rawSize)) {
      return json(400, { message: "Image size must be 64, 128 or 256", slug: "identity-image-size-invalid" });
    }
    const target = files.members.members.find((member) => member.id.toLowerCase() === userId.toLowerCase());
    if (target === undefined) {
      return json(404, { message: "user not found", slug: "user-not-found" });
    }
    const baseHeaders = {
      "cross-origin-resource-policy": "same-origin",
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; sandbox",
    };
    const avatar = files.avatars.get(target.id.toLowerCase());
    if (avatar === undefined) {
      return new Response(null, {
        status: 204,
        headers: { ...baseHeaders, "cache-control": "private, no-store" },
      });
    }
    const etag = `"${avatar.sha256}"`;
    const revalidatedHeaders = { ...baseHeaders, "cache-control": "private, no-cache", etag };
    if (matchesIfNoneMatch(request.headers.get("if-none-match"), avatar.sha256)) {
      return new Response(null, { status: 304, headers: revalidatedHeaders });
    }
    return new Response(request.method === "HEAD" ? null : new Uint8Array(avatar.bytes), {
      status: 200,
      headers: {
        ...revalidatedHeaders,
        "content-type": avatar.contentType,
        "content-disposition": "inline",
      },
    });
  }

  const callFunction = (request: Request, id: string) =>
    storageRequest(request, id, decodeFunctionCall, async (database, caller, call) =>
      functionCallBody(await runFunctionCall(database, caller, call)),
    );

  async function reset(): Promise<void> {
    fileStore.reset();
    databaseFileStore.reset();
    bucketStore.reset();
    files = await readTestFiles(options.directory);
    const waiting: Promise<unknown>[] = [];
    for (const [id, entry] of [...open]) {
      const database = files.databases.get(id);
      if (database !== undefined && database.schemaSQL === entry.schemaSQL) {
        // A database whose reset fails refuses all later work, so the next request builds it
        // again from its files.
        waiting.push(
          entry.database
            .then((opened) => seed(opened, id, database.seedSQL))
            .catch(async (error: unknown) => {
              if (open.get(id) === entry) open.delete(id);
              await closeQuietly(entry);
              throw error;
            }),
        );
        continue;
      }
      open.delete(id);
      waiting.push(closeQuietly(entry));
      if (database !== undefined) waiting.push(build(id, database).database);
    }
    await Promise.all(waiting);
  }

  return {
    async handle(request) {
      const path = new URL(request.url).pathname;
      const route = rowsRoute.exec(path);
      const functionRoute = route ? null : functionCallRoute.exec(path);
      if (route || functionRoute) {
        // The OAIZ server registers the rows and function call routes for POST only; its router answers any
        // other method with this 404.
        if (request.method !== "POST") {
          return new Response("404 page not found", {
            status: 404,
            headers: { "content-type": "text/plain" },
          });
        }
        if (route) {
          return rows(request, databaseId(route[1]), route[2] as RowsOperation);
        }
        return callFunction(request, databaseId(functionRoute![1]));
      }
      const usersRoute = appUsersRoute.exec(path);
      if (usersRoute) {
        if (request.method !== "GET") {
          return new Response("404 page not found", {
            status: 404,
            headers: { "content-type": "text/plain" },
          });
        }
        return listAppUsers(request, decodeURIComponent(usersRoute[1]));
      }
      const avatarRoute = userAvatarRoute.exec(path);
      if (avatarRoute) {
        if (request.method !== "GET" && request.method !== "HEAD") {
          return new Response("404 page not found", {
            status: 404,
            headers: { "content-type": "text/plain" },
          });
        }
        return getUserAvatar(request, decodeSegment(avatarRoute[1]));
      }
      const apiPath = path.startsWith(`${apiPrefix}/`) ? path.slice(apiPrefix.length) : null;
      if (apiPath !== null && bucketLookupRoute.test(apiPath)) {
        if (request.method !== "POST") {
          return new Response("404 page not found", {
            status: 404,
            headers: { "content-type": "text/plain" },
          });
        }
        const signedIn = auth.authenticate(request);
        if (signedIn instanceof Response) return signedIn;
        return (
          refuseCrossSiteBucketRequest(request) ??
          (files.members.fileStore === false ? fileStoreNotEnabled() : bucketStore.lookup(request))
        );
      }
      const bucketObjectRoute =
        apiPath === null ? undefined : bucketObjectRoutes.find(([, route]) => route.test(apiPath));
      const bucketObjectMatch = bucketObjectRoute === undefined || apiPath === null ? null : bucketObjectRoute[1].exec(apiPath);
      if (bucketObjectRoute !== undefined && bucketObjectMatch) {
        if (request.method !== (bucketObjectRoute[0] === "uploadPart" ? "PUT" : "POST")) {
          return new Response("404 page not found", {
            status: 404,
            headers: { "content-type": "text/plain" },
          });
        }
        const signedIn = auth.authenticate(request);
        if (signedIn instanceof Response) return signedIn;
        const crossSite = refuseCrossSiteBucketRequest(request);
        if (crossSite !== null) return crossSite;
        if (files.members.fileStore === false) return fileStoreNotEnabled();
        const bucketId = decodeSegment(bucketObjectMatch[1]);
        switch (bucketObjectRoute[0]) {
          case "upload":
            return bucketStore.upload(request, bucketId, signedIn.member.id);
          case "list":
            return bucketStore.list(request, bucketId);
          case "get":
            return bucketStore.get(request, bucketId);
          case "content":
            return bucketStore.content(request, bucketId);
          case "delete":
            return bucketStore.remove(request, bucketId);
          case "search":
            return bucketStore.search(request, bucketId);
          case "text":
            return bucketStore.text(request, bucketId);
          case "reindex":
            return bucketStore.reindex(request, bucketId);
          case "uploadStart":
            return bucketStore.startUpload(request, bucketId, { memberId: signedIn.member.id, clientId: signedIn.clientId ?? null });
          case "uploadPart":
            return bucketStore.putUploadPart(request, bucketId, { memberId: signedIn.member.id, clientId: signedIn.clientId ?? null });
          case "uploadComplete":
            return bucketStore.completeUpload(request, bucketId, { memberId: signedIn.member.id, clientId: signedIn.clientId ?? null });
          case "uploadAbort":
            return bucketStore.abortUpload(request, bucketId, { memberId: signedIn.member.id, clientId: signedIn.clientId ?? null });
        }
      }
      const dbFileUploadMatch = apiPath === null ? null : databaseFilesUploadRoute.exec(apiPath);
      if (dbFileUploadMatch) {
        if (request.method !== "POST") {
          return new Response("404 page not found", {
            status: 404,
            headers: { "content-type": "text/plain" },
          });
        }
        const signedIn = auth.authenticate(request);
        if (signedIn instanceof Response) return signedIn;
        const id = databaseId(dbFileUploadMatch[1]);
        const database = databaseFor(id);
        if (database === undefined) return json(404, databaseNotFound);
        const caller: RowsCaller = {
          subject: signedIn.member.id,
          organisationRole: signedIn.member.role ?? "member",
          teams: signedIn.member.teams ?? [],
          capability: files.members.grants[id] ?? defaultGrant,
          app: signedIn.clientId,
        };
        return databaseFileStore.upload(request, id, await database, caller, signedIn.id);
      }
      const dbFileContentMatch = apiPath === null ? null : databaseFileContentRoute.exec(apiPath);
      if (dbFileContentMatch) {
        if (request.method !== "GET") {
          return new Response("404 page not found", {
            status: 404,
            headers: { "content-type": "text/plain" },
          });
        }
        const signedIn = auth.authenticateSafeRead(request);
        if (signedIn instanceof Response) return signedIn;
        const id = databaseId(dbFileContentMatch[1]);
        if (!files.databases.has(id)) return json(404, databaseNotFound);
        return databaseFileStore.getContent(
          request,
          id,
          decodeSegment(dbFileContentMatch[2]),
          signedIn.id,
        );
      }
      const dbFileMetadataMatch = apiPath === null ? null : databaseFileMetadataRoute.exec(apiPath);
      if (dbFileMetadataMatch) {
        if (request.method !== "GET") {
          return new Response("404 page not found", {
            status: 404,
            headers: { "content-type": "text/plain" },
          });
        }
        const signedIn = auth.authenticate(request);
        if (signedIn instanceof Response) return signedIn;
        const id = databaseId(dbFileMetadataMatch[1]);
        const database = databaseFor(id);
        if (database === undefined) return json(404, databaseNotFound);
        const caller: RowsCaller = {
          subject: signedIn.member.id,
          organisationRole: signedIn.member.role ?? "member",
          teams: signedIn.member.teams ?? [],
          capability: files.members.grants[id] ?? defaultGrant,
          app: signedIn.clientId,
        };
        return databaseFileStore.getMetadata(
          id,
          decodeSegment(dbFileMetadataMatch[2]),
          await database,
          caller,
          signedIn.id,
        );
      }
      if (apiPath !== null && filesUploadRoute.test(apiPath)) {
        if (request.method !== "POST") {
          return new Response("404 page not found", {
            status: 404,
            headers: { "content-type": "text/plain" },
          });
        }
        const signedIn = auth.authenticate(request);
        if (signedIn instanceof Response) return signedIn;
        return fileStore.upload(request, signedIn.member.id, signedIn.clientId);
      }
      const contentMatch = apiPath === null ? null : fileContentRoute.exec(apiPath);
      if (contentMatch) {
        if (request.method !== "GET") {
          return new Response("404 page not found", {
            status: 404,
            headers: { "content-type": "text/plain" },
          });
        }
        const signedIn = auth.authenticate(request);
        if (signedIn instanceof Response) return signedIn;
        return fileStore.getContent(decodeURIComponent(contentMatch[1]), signedIn.member.id, signedIn.clientId);
      }
      const metadataMatch = apiPath === null ? null : fileMetadataRoute.exec(apiPath);
      if (metadataMatch) {
        if (request.method !== "GET") {
          return new Response("404 page not found", {
            status: 404,
            headers: { "content-type": "text/plain" },
          });
        }
        const signedIn = auth.authenticate(request);
        if (signedIn instanceof Response) return signedIn;
        return fileStore.getMetadata(decodeURIComponent(metadataMatch[1]), signedIn.member.id, signedIn.clientId);
      }
      if (apiPath !== null && eventPublishRoute.test(apiPath)) {
        if (request.method !== "POST") {
          return new Response("404 page not found", {
            status: 404,
            headers: { "content-type": "text/plain" },
          });
        }
        const signedIn = auth.authenticate(request);
        if (signedIn instanceof Response) return signedIn;
        return fileStore.publishEvent(request, signedIn.member.id, signedIn.clientId);
      }
      if (path.startsWith(authPrefix)) {
        const answer = await auth.handle(request, path.slice(authPrefix.length));
        if (answer !== undefined) return answer;
        return new Response("404 page not found", { status: 404, headers: { "content-type": "text/plain" } });
      }
      return json(501, unsupported);
    },
    sessionCookie: (memberId, clientId) => auth.sessionCookie(memberId, clientId),
    reset,
    async close() {
      fileStore.reset();
      databaseFileStore.reset();
      const entries = [...open.values()];
      open.clear();
      await Promise.all(entries.map(closeQuietly));
    },
  };
}

/** The database id a path names, as the folder keys it. */
function databaseId(segment: string): string {
  return decodeSegment(segment).toLowerCase();
}

function decodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/** Closes a database; one that failed to build has nothing to close. */
function closeQuietly(entry: OpenDatabase): Promise<void> {
  return entry.database.then((opened) => opened.close(), () => undefined);
}

/** The path of one database file, as an error names it. */
function databaseFile(id: string, suffix: ".sql" | ".seed.sql"): string {
  return `tests/databases/${id}${suffix}`;
}

async function seed(database: TestDatabase, id: string, seedSQL: string): Promise<void> {
  try {
    await database.reset(seedSQL);
  } catch (error) {
    if (error instanceof RowsRefusal) throw error;
    throw new Error(
      `${databaseFile(id, ".seed.sql")} does not run on its test database: ${(error as Error).message}`,
      { cause: error },
    );
  }
}

/**
 * Reads members.json and databases/. No members file is a test organisation with no members, and
 * no databases folder an app with no databases. A seed file needs its schema file.
 */
async function readTestFiles(directory: string): Promise<TestFiles> {
  const membersText = await readOptional(join(directory, "members.json"));
  const members =
    membersText === undefined
      ? { teams: [], members: [], grants: {} }
      : parseMembers(membersText, "tests/members.json");

  const folder = join(directory, "databases");
  let names: string[];
  try {
    names = await readdir(folder);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    names = [];
  }
  const schemas = new Map<string, string>();
  const seeds = new Map<string, string>();
  for (const name of names.sort()) {
    const lower = name.toLowerCase();
    if (lower.endsWith(".seed.sql")) {
      seeds.set(lower.slice(0, -".seed.sql".length), await readFile(join(folder, name), "utf8"));
    } else if (lower.endsWith(".sql")) {
      schemas.set(lower.slice(0, -".sql".length), await readFile(join(folder, name), "utf8"));
    }
  }
  const databases = new Map<string, DatabaseFiles>();
  for (const [id, schemaSQL] of schemas) {
    databases.set(id, { schemaSQL, seedSQL: seeds.get(id) ?? "" });
  }
  for (const id of seeds.keys()) {
    if (!schemas.has(id)) {
      throw new Error(`${databaseFile(id, ".seed.sql")} has no schema file ${databaseFile(id, ".sql")}`);
    }
  }
  const avatars = new Map<string, TestAvatar>();
  const rootDir = resolve(directory);
  for (const member of members.members) {
    if (member.avatar === undefined) continue;
    const resolved = resolve(rootDir, member.avatar);
    if (!resolved.startsWith(rootDir + sep)) {
      throw new Error(`tests/members.json avatar ${member.avatar} must stay inside tests/`);
    }
    const bytes = await readFile(resolved);
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    avatars.set(member.id.toLowerCase(), {
      bytes,
      contentType: avatarContentType(member.avatar),
      sha256,
      url: `/__oaiz/api/user/${encodeURIComponent(member.id)}/avatar?v=${sha256.slice(0, 12)}`,
    });
  }

  return { members, avatars, databases };
}

function avatarContentType(filePath: string): string {
  const lower = filePath.toLowerCase();
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  if (lower.endsWith(".webp")) return "image/webp";
  if (lower.endsWith(".avif")) return "image/avif";
  return "image/png";
}

function matchesIfNoneMatch(header: string | null, sha256: string): boolean {
  if (!header) return false;
  for (const candidate of header.split(",")) {
    const trimmed = candidate.trim().replace(/^W\//, "");
    if (trimmed === `"${sha256}"`) return true;
  }
  return false;
}

async function readOptional(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

/**
 * The rows a request returned, keyed as the OAIZ server re-encodes them: keys sorted, numbers with every
 * digit, and `count` only when the request asked for one. A single request answers its row as an
 * array of one.
 */
function rowsBody(
  result: TableReadResult,
  single: boolean,
  hydrateFiles?: (rows: JsonValue[], filePaths: string[][]) => void,
): string {
  let rows: JsonValue[] = [];
  if (result.body !== null) {
    const document = parseJson(result.body);
    if (single) rows = document === null ? [] : [document];
    else rows = document as JsonValue[];
  }
  if (hydrateFiles && result.filePaths && result.filePaths.length > 0 && rows.length > 0) {
    hydrateFiles(rows, result.filePaths);
  }
  const count = result.total === null ? "" : `,"count":${result.total}`;
  return `{"rows":${stringifyJson(rows)}${count}}`;
}

/**
 * What a function call returned, as the OAIZ server re-encodes it: keys sorted and numbers with every digit,
 * and null for void.
 */
function functionCallBody(body: string | null): string {
  return `{"data":${body === null ? "null" : stringifyJson(parseJson(body))}}`;
}

function json(status: number, body: object, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...headers },
  });
}
