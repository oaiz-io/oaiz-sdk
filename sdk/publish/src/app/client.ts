import { Client, type ListAppUsersParams } from "../client";
import type { DtoAppUserPage } from "../models";
import { APP_REQUEST_HEADER, AppAuth, appApiBase, type OaizAuth } from "./auth";
import { OaizBucket } from "./buckets";
import { OaizChat } from "./chat";
import { createBrowserConversations, OaizConversations, type OaizConversationTokenProvider } from "./conversations";
import { OaizDatabaseFiles } from "./database-files";
import { OaizEmbeddings } from "./embeddings";
import { OaizEvents } from "./events";
import { OaizEventFiles } from "./event-files";
import { OaizLLM } from "./llm";
import { createRecordQueryBuilder, OaizQueryBuilder, type OaizRecord } from "./query";
import { OaizRuns } from "./runs";
import { sendRaw } from "./raw-request";
import type { OpenStream } from "./sse-stream";
import { OaizTasks } from "./tasks";
import { OaizTools } from "./tools";
import { failureFrom, type OaizResponse } from "./response";
import type { FunctionName, FunctionReturns, GenericDatabase, RelationName, RpcArgs } from "./types";

/** A client that sends one credential. */
export interface OaizKeyClientOptions {
  /** The OAIZ API base URL. */
  url: string;
  /** An API key, a member access token or an app access token. */
  key: string;
  /** The database for `from`, `rpc` and `files`, if you use those methods. */
  database?: string;
  app?: never;
  getConversationToken?: never;
}

/**
 * A client of an app that signs its member in from the browser. It calls OAIZ at `/__oaiz/api` on
 * the page's own origin, with the session cookies OAIZ set on that host.
 */
export interface OaizAppClientOptions {
  /** The app's ID, which `oaiz app create` prints when it creates the app. */
  app: string;
  /** The id of the database `from`, `rpc` and `files` use. */
  database: string;
  key?: never;
  url?: never;
  getConversationToken?: never;
}

/** A client of an app that uses no database; `database(id)` selects one later. */
export interface OaizAppBucketClientOptions {
  /** The app's ID, which `oaiz app create` prints when it creates the app. */
  app: string;
  database?: never;
  key?: never;
  url?: never;
  getConversationToken?: never;
}

/** A client for a website that uses short-lived OAIZ Chat thread tokens. */
export interface OaizConversationClientOptions {
  /** The OAIZ API base URL. */
  url: string;
  getConversationToken: OaizConversationTokenProvider;
  key?: never;
  app?: never;
  database?: never;
}

export interface OaizConversationClient {
  readonly conversations: OaizConversations;
}

export type OaizClientOptions =
  | OaizKeyClientOptions
  | OaizAppClientOptions
  | OaizAppBucketClientOptions
  | OaizConversationClientOptions;

/** The methods of a client that read or write its selected database. */
type OaizDatabaseMembers = keyof { from: never; rpc: never; files: never };

/**
 * An app client without a database: records, buckets, events, tools, models, runs, tasks, chat and sign-in
 * work, and `database(id)` returns the client that reads and writes that database.
 */
export type OaizAppClientWithoutDatabase<Database extends GenericDatabase = any> = Omit<
  OaizAppClient<Database>,
  OaizDatabaseMembers
>;

/** Works with OAIZ using one credential and, when selected, one database. */
export class OaizClient<Database extends GenericDatabase = any> {
  /** Sends messages to OAIZ Chat and reads committed thread messages. Use a service account key on your server. */
  readonly conversations: OaizConversations;
  /** Publishes events with this client's credential. */
  readonly events: OaizEvents;
  /** Uploads, reads and downloads run files with this client's credential. */
  readonly eventFiles: OaizEventFiles;
  /** Uploads, reads and downloads files stored on rows of this client's database. */
  readonly files: OaizDatabaseFiles;
  /** Runs tools with this client's credential. */
  readonly tools: OaizTools;
  /** Turns texts into vectors with this client's credential. */
  readonly embeddings: OaizEmbeddings;
  /** Calls models with this client's credential. */
  readonly llm: OaizLLM;
  /** Starts, follows and reads workflow runs with this client's credential. */
  readonly runs: OaizRuns;

  /** @internal */
  constructor(
    /** @internal */
    protected readonly client: Client,
    private readonly databaseId: string | undefined,
    /** @internal */
    protected readonly open: OpenStream,
    eventFiles: OaizEventFiles,
    /** @internal */
    protected readonly makeFiles: (database: () => string) => OaizDatabaseFiles,
    /** @internal */
    protected readonly makeBucket: (nameOrId: string) => OaizBucket,
  ) {
    this.conversations = new OaizConversations(client, open);
    this.events = new OaizEvents(client);
    this.eventFiles = eventFiles;
    this.files = makeFiles(() => this.selectedDatabase());
    this.tools = new OaizTools(client);
    this.embeddings = new OaizEmbeddings(client);
    this.llm = new OaizLLM(client);
    this.runs = new OaizRuns(client, open);
  }

  /** Starts a request on a table or a view of this client's database. A view only reads. */
  from<Table extends RelationName<Database>>(table: Table): OaizQueryBuilder<Database, Table> {
    return new OaizQueryBuilder(this.client, this.selectedDatabase(), table);
  }

  /** Starts a read on one definition's records by ID. */
  record(id: string): OaizRecord {
    return createRecordQueryBuilder(this.client, id);
  }

  /**
   * Calls a function of this client's database by name, with its arguments by name. An argument
   * with a default may be left out. A function that can change rows needs edit access, and one
   * that reads only runs read-only. Resolves to what the function returned: a value, a row as an
   * object, an array for a set, or null for void.
   */
  async rpc<Name extends FunctionName<Database>>(
    name: Name,
    ...[args]: RpcArgs<Database, Name>
  ): Promise<OaizResponse<FunctionReturns<Database, Name>>> {
    try {
      const answer = await this.client.callStorageDatabaseFunction(
        this.selectedDatabase(),
        args === undefined ? { name } : { name, args: args as Record<string, unknown> },
      );
      return { data: (answer.data ?? null) as FunctionReturns<Database, Name>, error: null, count: null, status: 200 };
    } catch (error) {
      return failureFrom(error);
    }
  }

  /** Selects one OAIZ file bucket by name or ID. A bucket name is never a UUID, so a UUID selects by ID. */
  bucket(nameOrId: string): OaizBucket {
    return this.makeBucket(nameOrId);
  }

  /** The same client on another database, with the same key. */
  database(id: string): OaizClient<Database> {
    return new OaizClient<Database>(this.client, id, this.open, this.eventFiles, this.makeFiles, this.makeBucket);
  }

  private selectedDatabase(): string {
    if (this.databaseId === undefined) throw new TypeError("Select an OAIZ database with client.database(id) first.");
    return this.databaseId;
  }
}

/** A database client of an app; every request goes to the page's own origin with the member's session cookies. */
export class OaizAppClient<Database extends GenericDatabase = any> extends OaizClient<Database> {
  /** Lists, takes, answers, releases, reassigns and sends back the signed-in member's Human work tasks. */
  readonly tasks: OaizTasks;

  /** @internal */
  constructor(
    client: Client,
    databaseId: string | undefined,
    open: OpenStream,
    eventFiles: OaizEventFiles,
    makeFiles: (database: () => string) => OaizDatabaseFiles,
    makeBucket: (nameOrId: string) => OaizBucket,
    /** Signs the member in, keeps the session fresh and signs out. */
    readonly auth: OaizAuth,
    /** Chats with an OAIZ agent as the signed-in member. */
    readonly chat: OaizChat,
    private readonly appId: string,
  ) {
    super(client, databaseId, open, eventFiles, makeFiles, makeBucket);
    this.tasks = new OaizTasks(client);
  }

  /** Lists one page of the people who can use this app. Pass `userId` to look up a saved selection. */
  async listUsers(params?: ListAppUsersParams, options?: { signal?: AbortSignal }): Promise<OaizResponse<DtoAppUserPage>> {
    try {
      const data = await this.client.listAppUsers(this.appId, params, { signal: options?.signal });
      return { data, error: null, count: null, status: 200 };
    } catch (error) {
      return failureFrom(error);
    }
  }

  /** The same client on another database, with the same session. */
  database(id: string): OaizAppClient<Database> {
    return new OaizAppClient<Database>(
      this.client,
      id,
      this.open,
      this.eventFiles,
      this.makeFiles,
      this.makeBucket,
      this.auth,
      this.chat,
      this.appId,
    );
  }
}

/**
 * An OAIZ client. Pass `database` and the `Database` type `oaiz db types` writes to type its tables.
 * With `app` it signs the app's member in on the page's own host and calls OAIZ there; an app client
 * without `database` has no `from`, `rpc` or `files` until `database(id)` selects one.
 */
export function createClient<Database extends GenericDatabase = any>(
  options: OaizAppClientOptions,
): OaizAppClient<Database>;
export function createClient<Database extends GenericDatabase = any>(
  options: OaizAppBucketClientOptions,
): OaizAppClientWithoutDatabase<Database>;
export function createClient<Database extends GenericDatabase = any>(
  options: OaizKeyClientOptions,
): OaizClient<Database>;
export function createClient(options: OaizConversationClientOptions): OaizConversationClient;
export function createClient<Database extends GenericDatabase = any>(
  options: OaizClientOptions,
): OaizClient<Database> | OaizAppClientWithoutDatabase<Database> | OaizConversationClient {
  const { key, app, getConversationToken } = options;
  if (getConversationToken !== undefined) {
    if (typeof getConversationToken !== "function" || key !== undefined || app !== undefined || options.database !== undefined) {
      throw new TypeError("getConversationToken must be a function and cannot be combined with key, app or database.");
    }
    return { conversations: createBrowserConversations(options.url, getConversationToken) };
  }
  if (key !== undefined && app === undefined) {
    const url = (options as OaizKeyClientOptions).url;
    const client = new Client({ baseUrl: url, bearerToken: key });
    const credential = () => ({ Authorization: `Bearer ${key}` });
    const open = streamOpener(url, credential);
    const eventFiles = new OaizEventFiles(client, url, credential);
    const makeFiles = (database: () => string) => new OaizDatabaseFiles(client, database, url, credential);
    const makeBucket = (nameOrId: string) => new OaizBucket(client, nameOrId, url, credential);
    return new OaizClient<Database>(client, options.database, open, eventFiles, makeFiles, makeBucket);
  }
  if (app !== undefined && key === undefined) {
    if ((options as { url?: unknown }).url !== undefined) {
      throw new TypeError("An app client calls OAIZ on its page's own origin; remove url.");
    }
    const auth = new AppAuth(app);
    const base = appApiBase();
    const client = new Client({ baseUrl: base, authMode: "transport", fetch: auth.fetch });
    // auth.fetch adds the OAIZ request header to every stream.
    const open = streamOpener(base, () => ({}), auth.fetch);
    const fileHeaders = () => ({ [APP_REQUEST_HEADER]: "1" });
    const fileTransport = {
      send: auth.fetch,
      withCredentials: true,
      renew: () => auth.refresh(),
    };
    const eventFiles = new OaizEventFiles(client, base, fileHeaders, fileTransport);
    const makeFiles = (database: () => string) =>
      new OaizDatabaseFiles(client, database, base, fileHeaders, fileTransport);
    const makeBucket = (nameOrId: string) =>
      new OaizBucket(client, nameOrId, base, fileHeaders, fileTransport);
    return new OaizAppClient<Database>(
      client,
      options.database,
      open,
      eventFiles,
      makeFiles,
      makeBucket,
      auth,
      new OaizChat(client, open, app, auth, base),
      app,
    );
  }
  throw new TypeError("createClient needs exactly one of key, app or getConversationToken.");
}

/** The generated client buffers a response body, so run and chat streams are raw requests with the same credential. */
function streamOpener(url: string, credential: () => Record<string, string>, send?: typeof fetch): OpenStream {
  return (request, body, signal) =>
    sendRaw(url, request, { headers: { Accept: "text/event-stream", ...credential() }, body, signal }, send);
}
