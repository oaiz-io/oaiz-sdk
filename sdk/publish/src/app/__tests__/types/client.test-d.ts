import { describe, expectTypeOf, it } from "vitest";

import {
  createClient,
  type DtoStorageLinkProblem,
  type OaizAppBucketClientOptions,
  type OaizAppClient,
  type OaizAppClientOptions,
  type OaizAppClientWithoutDatabase,
  type OaizBucket,
  type OaizAuth,
  type OaizClient,
  type OaizDatabaseFiles,
  type OaizEventFiles,
  type OaizRecord,
  type OaizResponse,
  type OaizSession,
} from "../../index";
import type { Database } from "../fixtures/database";
import { type DataOf, db } from "./helpers";

describe("createClient", () => {
  it("gives an app client auth on every database and a key client none", () => {
    const app = createClient({ app: "app-1", database: "db-1" });
    expectTypeOf(app).toEqualTypeOf<OaizAppClient<any>>();
    expectTypeOf(app.auth).toEqualTypeOf<OaizAuth>();
    expectTypeOf(app.files).toEqualTypeOf<OaizDatabaseFiles>();
    expectTypeOf(app.eventFiles).toEqualTypeOf<OaizEventFiles>();
    expectTypeOf(app.database("db-2")).toEqualTypeOf<OaizAppClient<any>>();
    expectTypeOf(app.database("db-2").files).toEqualTypeOf<OaizDatabaseFiles>();
    expectTypeOf(app.database("db-2").eventFiles).toEqualTypeOf<OaizEventFiles>();

    const server = createClient({ url: "https://api.oaiz.test", key: "oai_server_key", database: "db-1" });
    expectTypeOf(server).toEqualTypeOf<OaizClient<any>>();
    expectTypeOf(server.files).toEqualTypeOf<OaizDatabaseFiles>();
    expectTypeOf(server.eventFiles).toEqualTypeOf<OaizEventFiles>();
    expectTypeOf(server.database("db-2")).toEqualTypeOf<OaizClient<any>>();
    expectTypeOf(server.database("db-2").files).toEqualTypeOf<OaizDatabaseFiles>();
    // @ts-expect-error a key client signs nobody in
    expectTypeOf(server.auth);
  });

  it("gives an app client without a database buckets but no database methods", () => {
    const app = createClient({ app: "app-1" });
    expectTypeOf(app).toEqualTypeOf<OaizAppClientWithoutDatabase<any>>();
    expectTypeOf(app.bucket("contracts")).toEqualTypeOf<OaizBucket>();
    expectTypeOf(app.auth).toEqualTypeOf<OaizAuth>();
    expectTypeOf(app.eventFiles).toEqualTypeOf<OaizEventFiles>();
    // @ts-expect-error from needs a database
    app.from("people");
    // @ts-expect-error rpc needs a database
    void app.rpc("count_people");
    // @ts-expect-error files needs a database
    expectTypeOf(app.files);
    expectTypeOf(app.database("db-1")).toEqualTypeOf<OaizAppClient<any>>();
    expectTypeOf(app.database("db-1").files).toEqualTypeOf<OaizDatabaseFiles>();
  });

  it("keeps an explicitly typed database options value working as before", () => {
    const options: OaizAppClientOptions = { app: "app-1", database: "db-1" };
    const app = createClient(options);
    expectTypeOf(app).toEqualTypeOf<OaizAppClient<any>>();
    expectTypeOf(app.files).toEqualTypeOf<OaizDatabaseFiles>();
    expectTypeOf(app.from).toBeFunction();
    expectTypeOf(app.rpc).toBeFunction();
    // @ts-expect-error the database options require a database
    const missing: OaizAppClientOptions = { app: "app-1" };
    void missing;
  });

  it("gives an explicitly typed bucket-only options value no database methods", () => {
    const options: OaizAppBucketClientOptions = { app: "app-1" };
    const app = createClient(options);
    expectTypeOf(app).toEqualTypeOf<OaizAppClientWithoutDatabase<any>>();
    // @ts-expect-error from needs a database
    app.from("people");
    // @ts-expect-error the bucket-only options take no database
    const withDatabase: OaizAppBucketClientOptions = { app: "app-1", database: "db-1" };
    void withDatabase;
  });

  it("takes exactly one of key and app", () => {
    // @ts-expect-error key and app are exclusive
    createClient({ url: "https://api.oaiz.test", key: "oai_server_key", app: "app-1", database: "db-1" });
    // @ts-expect-error one of key and app is required
    createClient({ url: "https://api.oaiz.test", database: "db-1" });
  });

  it("gives an app client no url and its session no token", () => {
    // @ts-expect-error an app client calls OAIZ on its page's own origin
    createClient({ url: "https://api.oaiz.test", app: "app-1", database: "db-1" });
    // @ts-expect-error the session carries no credential
    expectTypeOf<OaizSession>().toHaveProperty("accessToken");
  });

  it("types record(id).select like untyped from on both no-database app and typed database clients", () => {
    const untyped = createClient({ url: "https://api.oaiz.test", key: "oai_server_key", database: "db-1" });
    const untypedList = untyped.from("anything").select("name, city");
    const untypedSingle = untyped.from("anything").select("name, city").eq("id", "1").single();

    const app = createClient({ app: "app-1" });
    const appDefault = app.record("def-1").select();
    const appList = app
      .record("def-1")
      .select("name, city", { count: "exact" })
      .eq("arbitrary_field", "val")
      .neq("other", 42)
      .order("any_column", { ascending: false })
      .range(1, 2)
      .limit(1);
    const appSingle = app.record("def-1").select("id, name").eq("id", "c-1").single();
    expectTypeOf<DataOf<typeof appDefault>>().toEqualTypeOf<DataOf<typeof untypedList>>();
    expectTypeOf<DataOf<typeof appList>>().toEqualTypeOf<DataOf<typeof untypedList>>();
    expectTypeOf<DataOf<typeof appSingle>>().toEqualTypeOf<DataOf<typeof untypedSingle>>();

    const typedApp = createClient<Database>({ app: "app-1", database: "db-1" });
    const typedAppList = typedApp
      .record("def-1")
      .select("arbitrary_field, another")
      .eq("not_a_db_column", "ok")
      .order("custom_order", { ascending: false })
      .range(0, 9);
    const typedAppSingle = typedApp.record("def-1").select("id, name").eq("id", "c-1").single();
    expectTypeOf<DataOf<typeof typedAppList>>().toEqualTypeOf<DataOf<typeof untypedList>>();
    expectTypeOf<DataOf<typeof typedAppSingle>>().toEqualTypeOf<DataOf<typeof untypedSingle>>();

    const typedKeyList = db
      .record("def-1")
      .select("arbitrary_field, another")
      .eq("not_a_db_column", 123)
      .order("custom_order", { ascending: false })
      .limit(5);
    const typedKeySingle = db.record("def-1").select("id, name").eq("id", "c-1").single();
    expectTypeOf<DataOf<typeof typedKeyList>>().toEqualTypeOf<DataOf<typeof untypedList>>();
    expectTypeOf<DataOf<typeof typedKeySingle>>().toEqualTypeOf<DataOf<typeof untypedSingle>>();

    const record = app.record("def-1");
    expectTypeOf(record).toEqualTypeOf<OaizRecord>();
    const batchDefault = record.getMany(["1", 2, true, null, undefined]);
    const batchSelected = record.getMany(["1", null], "id, name");
    expectTypeOf<DataOf<typeof batchDefault>>().toEqualTypeOf<(DataOf<typeof untypedSingle> | null)[]>();
    expectTypeOf<DataOf<typeof batchSelected>>().toEqualTypeOf<(DataOf<typeof untypedSingle> | null)[]>();
    // @ts-expect-error objects are not valid record keys
    void record.getMany([{ id: 1 }]);
    // @ts-expect-error record entries only read
    record.insert({ name: "Acme" });
    // @ts-expect-error record entries only read
    record.upsert({ name: "Acme" });
    // @ts-expect-error record entries only read
    record.update({ name: "Acme" });
    // @ts-expect-error record entries only read
    record.delete();
    // @ts-expect-error record entries have no get helper
    record.get("c-1");

    // @ts-expect-error typed database clients keep rejecting unknown tables
    db.from("dealz");
    // @ts-expect-error typed database clients keep rejecting unknown columns
    db.from("deals").select("id, nme");

    const conversationOnly = createClient({
      url: "https://api.oaiz.test",
      getConversationToken: async () => "token",
    });
    // @ts-expect-error conversation-only clients do not expose record
    conversationOnly.record("def-1");
  });

  it("answers the links that could not be read on a success alone", async () => {
    const record = createClient({ app: "app-1" }).record("def-1");
    const list = await record.select("title, customer:customer_id(name)").eq("customer_id", 42);
    const one = await record.select("title, customer:customer_id(name)").single();
    const batch = await record.getMany(["1"], "title, customer:customer_id(name)");
    for (const response of [list, one, batch]) {
      const { error, linkProblems } = response;
      expectTypeOf(linkProblems).toEqualTypeOf<Record<string, DtoStorageLinkProblem> | undefined>();
      if (error !== null) expectTypeOf(response.linkProblems).toEqualTypeOf<undefined>();
    }
    expectTypeOf<DtoStorageLinkProblem>().toEqualTypeOf<"unavailable" | "failed" | "duplicate">();
  });

  it("keeps a response written without linkProblems valid", () => {
    const success: OaizResponse<string[]> = { data: ["a"], error: null, count: null, status: 200 };
    const refusal: OaizResponse<string[]> = {
      data: null,
      error: { message: "refused", code: "", hints: [] },
      count: null,
      status: 400,
    };
    const read = (response: OaizResponse<string[]>): string[] => {
      const { data, error, count, status } = response;
      expectTypeOf(count).toEqualTypeOf<number | null>();
      expectTypeOf(status).toEqualTypeOf<number>();
      if (error !== null) throw new Error(error.message);
      return response.data ?? data ?? [];
    };
    void [success, refusal].map(read);
  });
});
