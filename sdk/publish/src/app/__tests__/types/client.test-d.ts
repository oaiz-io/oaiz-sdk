import { describe, expectTypeOf, it } from "vitest";

import {
  createClient,
  type OaizAppClient,
  type OaizAuth,
  type OaizClient,
  type OaizDatabaseFiles,
  type OaizEventFiles,
  type OaizSession,
} from "../../index";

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
});
