import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createClient } from "../../index";

const URL = "https://api.oaiz.test";
const KEY = "oai_server_key";
const DATABASE = "db-1";
const DEFINITION = "7e570000-0000-4000-8000-000000000003";

type Answer = { status: number; body: unknown; contentType?: string };

let answers: Answer[];
let fetchMock: ReturnType<typeof vi.fn>;

function json(status: number, body: unknown): Answer {
  return { status, body };
}

beforeEach(() => {
  answers = [];
  fetchMock = vi.fn(async () => {
    const answer = answers.shift() ?? json(200, { rows: [] });
    const text =
      typeof answer.body === "string" ? answer.body : JSON.stringify(answer.body);
    return new Response(text, {
      status: answer.status,
      headers: { "content-type": answer.contentType ?? "application/json" },
    });
  });
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function db() {
  return createClient({ url: URL, key: KEY, database: DATABASE });
}

function sent(index = 0): { url: string; method: string; body: unknown; headers: Record<string, string> } {
  const [url, init] = fetchMock.mock.calls[index] as [string, RequestInit];
  return {
    url,
    method: init.method ?? "GET",
    body: JSON.parse(init.body as string),
    headers: init.headers as Record<string, string>,
  };
}

describe("request compilation", () => {
  it("sends a select with whitespace removed outside quotes and the exact count", async () => {
    await db()
      .from("deals")
      .select(' id, name,\n company:companies ( "display name" ) ', { count: "exact" });
    const request = sent();
    expect(request.url).toBe(`${URL}/storage/databases/${DATABASE}/rows/select`);
    expect(request.body).toEqual({
      table: "deals",
      select: 'id,name,company:companies("display name")',
      count: "exact",
    });
  });

  it("selects every column by default", async () => {
    await db().from("deals").select();
    expect(sent().body).toEqual({ table: "deals", select: "*" });
  });

  it("compiles comparisons to string values", async () => {
    await db()
      .from("deals")
      .select("id")
      .eq("stage", "open")
      .neq("name", "x")
      .gt("amount", 10)
      .gte("amount", 1.5)
      .lt("created_at", "2026-01-01")
      .lte("closed", false)
      .eq("company.name", "Acme");
    expect(sent().body).toEqual({
      table: "deals",
      select: "id",
      filters: [
        { column: "stage", operator: "eq", value: "open" },
        { column: "name", operator: "neq", value: "x" },
        { column: "amount", operator: "gt", value: "10" },
        { column: "amount", operator: "gte", value: "1.5" },
        { column: "created_at", operator: "lt", value: "2026-01-01" },
        { column: "closed", operator: "lte", value: "false" },
        { column: "company.name", operator: "eq", value: "Acme" },
      ],
    });
  });

  it("reads * as % in like and ilike patterns", async () => {
    await db().from("deals").select().like("name", "Ac*e%").ilike("name", "*corp");
    expect(sent().body).toMatchObject({
      filters: [
        { column: "name", operator: "like", value: "Ac%e%" },
        { column: "name", operator: "ilike", value: "%corp" },
      ],
    });
  });

  it("compiles in and is", async () => {
    await db()
      .from("deals")
      .select()
      .in("stage", ["open", "won"])
      .in("amount", [1, 2])
      .is("details", null)
      .is("closed", true)
      .is("archived", false);
    expect(sent().body).toMatchObject({
      filters: [
        { column: "stage", operator: "in", values: ["open", "won"] },
        { column: "amount", operator: "in", values: ["1", "2"] },
        { column: "details", operator: "is", value: "null" },
        { column: "closed", operator: "is", value: "true" },
        { column: "archived", operator: "is", value: "false" },
      ],
    });
  });

  it("negates one condition with not", async () => {
    await db()
      .from("deals")
      .select()
      .not("details", "is", null)
      .not("stage", "in", '(lost,"on hold")')
      .not("name", "like", "*test*");
    expect(sent().body).toMatchObject({
      filters: [
        { column: "details", operator: "is", value: "null", not: true },
        { column: "stage", operator: "in", values: ["lost", "on hold"], not: true },
        { column: "name", operator: "like", value: "%test%", not: true },
      ],
    });
  });

  it("adds one or group per call", async () => {
    await db()
      .from("deals")
      .select()
      .or("stage.eq.open,and(amount.gt.100,details.not.is.null)");
    expect(sent().body).toMatchObject({
      filters: [
        {
          or: [
            { column: "stage", operator: "eq", value: "open" },
            {
              and: [
                { column: "amount", operator: "gt", value: "100" },
                { column: "details", operator: "is", value: "null", not: true },
              ],
            },
          ],
        },
      ],
    });
  });

  it("appends order terms and sets limit, range and single", async () => {
    await db()
      .from("deals")
      .select()
      .order("amount", { ascending: false, nullsFirst: true })
      .order("name")
      .range(20, 29)
      .single();
    expect(sent().body).toEqual({
      table: "deals",
      select: "*",
      single: true,
      order: [{ column: "amount", ascending: false, nullsFirst: true }, { column: "name" }],
      offset: 20,
      limit: 10,
    });

    await db().from("deals").select().limit(5);
    expect(sent(1).body).toEqual({ table: "deals", select: "*", limit: 5 });
  });

  it("wraps one inserted object in rows and returns written rows only with select", async () => {
    answers.push(json(200, { rows: [] }), json(200, { rows: [{ id: 1 }], count: 1 }));
    const silent = await db().from("deals").insert({ name: "a" });
    expect(sent().url).toBe(`${URL}/storage/databases/${DATABASE}/rows/insert`);
    expect(sent().body).toEqual({ table: "deals", rows: [{ name: "a" }] });
    expect(silent).toEqual({ data: null, error: null, count: null, status: 200 });

    const written = await db()
      .from("deals")
      .insert([{ name: "a" }, { name: "b" }], { count: "exact", defaultToNull: false })
      .select("id");
    expect(sent(1).body).toEqual({
      table: "deals",
      rows: [{ name: "a" }, { name: "b" }],
      select: "id",
      count: "exact",
      defaultToNull: false,
    });
    expect(written).toEqual({ data: [{ id: 1 }], error: null, count: 1, status: 200 });
  });

  it("splits upsert onConflict on commas", async () => {
    await db()
      .from("deals")
      .upsert({ id: 1, name: "a" }, { onConflict: "owner_id, name", ignoreDuplicates: true })
      .select();
    expect(sent().url).toBe(`${URL}/storage/databases/${DATABASE}/rows/upsert`);
    expect(sent().body).toEqual({
      table: "deals",
      rows: [{ id: 1, name: "a" }],
      select: "*",
      onConflict: ["owner_id", "name"],
      ignoreDuplicates: true,
    });
  });

  it("sends update values and delete with their filters", async () => {
    await db().from("deals").update({ stage: "won" }, { count: "exact" }).eq("id", 7);
    expect(sent().url).toBe(`${URL}/storage/databases/${DATABASE}/rows/update`);
    expect(sent().body).toEqual({
      table: "deals",
      count: "exact",
      values: { stage: "won" },
      filters: [{ column: "id", operator: "eq", value: "7" }],
    });

    await db().from("deals").delete().in("id", [1, 2]).select("id").single();
    expect(sent(1).url).toBe(`${URL}/storage/databases/${DATABASE}/rows/delete`);
    expect(sent(1).body).toEqual({
      table: "deals",
      select: "id",
      single: true,
      filters: [{ column: "id", operator: "in", values: ["1", "2"] }],
    });
  });

  it("sends Json objects and arrays as JSON text", async () => {
    await db()
      .from("deals")
      .select()
      .eq("details", { tier: "gold" })
      .neq("details", [1])
      .in("details", [{ a: 1 }, "x"]);
    expect(sent().body).toMatchObject({
      filters: [
        { column: "details", operator: "eq", value: '{"tier":"gold"}' },
        { column: "details", operator: "neq", value: "[1]" },
        { column: "details", operator: "in", values: ['{"a":1}', "x"] },
      ],
    });
  });

  it("leaves the builder single and select start from as it was", async () => {
    const rows = db().from("deals").select("id");
    const one = rows.single();
    answers.push(json(200, { rows: [{ id: 1 }] }), json(200, { rows: [{ id: 1 }] }));
    expect((await rows).data).toEqual([{ id: 1 }]);
    expect((await one).data).toEqual({ id: 1 });
    expect(sent(0).body).toEqual({ table: "deals", select: "id" });
    expect(sent(1).body).toEqual({ table: "deals", select: "id", single: true });

    const write = db().from("deals").insert({ name: "x" });
    const returning = write.select("id");
    answers.push(json(200, { rows: [] }), json(200, { rows: [{ id: 1 }] }));
    expect((await write).data).toBeNull();
    expect((await returning).data).toEqual([{ id: 1 }]);
    expect(sent(2).body).toEqual({ table: "deals", rows: [{ name: "x" }] });
    expect(sent(3).body).toEqual({ table: "deals", select: "id", rows: [{ name: "x" }] });
  });

  it("removes whitespace after an escaped quote only outside quoted names", async () => {
    await db().from("deals").select('id, "a\\" b"');
    expect(sent().body).toEqual({ table: "deals", select: 'id,"a\\" b"' });
  });

  it("targets another database with the same key", async () => {
    await db().database("db-2").from("deals").select();
    expect(sent().url).toBe(`${URL}/storage/databases/db-2/rows/select`);
  });
});

describe("transport", () => {
  it("sends only the bearer key and the JSON content type", async () => {
    await db().from("deals").select();
    expect(sent().headers).toEqual({
      Authorization: `Bearer ${KEY}`,
      "Content-Type": "application/json",
    });
  });

  it("sends one request per await and none before", async () => {
    const query = db().from("deals").select();
    expect(fetchMock).not.toHaveBeenCalled();
    await query;
    await query;
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("sends a refused write once", async () => {
    answers.push(json(500, { message: "boom", slug: "internal-error" }));
    const result = await db().from("deals").insert({ name: "a" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result).toEqual({
      data: null,
      error: { message: "boom", code: "internal-error", hints: [] },
      count: null,
      status: 500,
    });
  });
});

describe("answers", () => {
  it("answers rows, the count and the one row of single", async () => {
    answers.push(
      json(200, { rows: [{ id: 1 }, { id: 2 }], count: 2 }),
      json(200, { rows: [{ id: 1 }] }),
    );
    expect(await db().from("deals").select("id", { count: "exact" })).toEqual({
      data: [{ id: 1 }, { id: 2 }],
      error: null,
      count: 2,
      status: 200,
    });
    expect(await db().from("deals").select("id").eq("id", 1).single()).toEqual({
      data: { id: 1 },
      error: null,
      count: null,
      status: 200,
    });
  });

  it("maps a refusal to its status, slug, message and hints", async () => {
    answers.push(
      json(404, {
        message: "no access",
        slug: "storage-database-access-denied",
        hints: ["ask the owner"],
      }),
    );
    expect(await db().from("deals").select()).toEqual({
      data: null,
      error: {
        message: "no access",
        code: "storage-database-access-denied",
        hints: ["ask the owner"],
      },
      count: null,
      status: 404,
    });
  });

  it("maps a refusal without an OAIZ body to its status and an empty code", async () => {
    answers.push({ status: 502, body: "<html>bad gateway</html>", contentType: "text/html" });
    const result = await db().from("deals").select();
    expect(result.status).toBe(502);
    expect(result.error).toEqual({ message: "HTTP 502", code: "", hints: [] });
  });

  it("maps a rejected fetch and a timeout to status 0", async () => {
    fetchMock.mockRejectedValueOnce(new TypeError("fetch failed"));
    expect(await db().from("deals").select()).toEqual({
      data: null,
      error: { message: "fetch failed", code: "", hints: [] },
      count: null,
      status: 0,
    });

    fetchMock.mockRejectedValueOnce(new DOMException("The operation was aborted.", "AbortError"));
    const timedOut = await db().from("deals").select();
    expect(timedOut.status).toBe(0);
    expect(timedOut.error?.code).toBe("");
  });

  it("maps an undecodable answer to status 0", async () => {
    answers.push({ status: 200, body: "not json", contentType: "application/json" });
    const result = await db().from("deals").select();
    expect(result.status).toBe(0);
    expect(result.data).toBeNull();
    expect(result.error?.code).toBe("");
  });

  it("refuses a write with parts its request cannot carry without sending anything", async () => {
    const results = [
      // @ts-expect-error an insert takes no filters
      await db().from("deals").insert({ name: "a" }).eq("id", 1),
      // @ts-expect-error an upsert takes no filters
      await db().from("deals").upsert({ name: "a" }).or("id.eq.1"),
      // @ts-expect-error an update takes no limit
      await db().from("deals").update({ stage: "won" }).eq("id", 1).limit(1),
      // @ts-expect-error an update takes no order
      await db().from("deals").update({ stage: "won" }).eq("id", 1).order("id"),
      // @ts-expect-error a delete takes no range
      await db().from("deals").delete().eq("id", 1).range(0, 0),
    ];
    expect(fetchMock).not.toHaveBeenCalled();
    for (const result of results) {
      expect(result.status).toBe(400);
      expect(result.data).toBeNull();
      expect(result.error?.code).toBe("storage-table-request-invalid");
    }
  });

  it("refuses a limit or range that is not a whole number of rows without sending anything", async () => {
    const results = [
      await db().from("deals").select().limit(Number.NaN),
      await db().from("deals").select().limit(Number.POSITIVE_INFINITY),
      await db().from("deals").select().limit(-1),
      await db().from("deals").select().limit(1.5),
      await db().from("deals").select().range(0, Number.NaN),
      await db().from("deals").select().range(-1, 3),
      await db().from("deals").select().range(5, 2),
    ];
    expect(fetchMock).not.toHaveBeenCalled();
    for (const result of results) {
      expect(result.status).toBe(400);
      expect(result.error?.code).toBe("storage-table-request-invalid");
    }

    await db().from("deals").select().limit(0).range(3, 3);
    expect(sent().body).toEqual({ table: "deals", select: "*", offset: 3, limit: 1 });
  });

  it("refuses a filter string that does not parse without sending anything", async () => {
    const results = [
      await db().from("deals").select().or("stage.eq.open,and(amount.gt.1"),
      // @ts-expect-error an operator the type does not name still reaches the runtime check
      await db().from("deals").select().not("stage", "between", "1"),
    ];
    expect(fetchMock).not.toHaveBeenCalled();
    for (const result of results) {
      expect(result.status).toBe(400);
      expect(result.data).toBeNull();
      expect(result.error?.code).toBe("storage-table-request-invalid");
    }
  });
});

describe("rpc", () => {
  it("calls the function route with the name alone when no arguments are given", async () => {
    answers.push(json(200, { data: 3 }));
    expect(await db().rpc("task_count")).toEqual({ data: 3, error: null, count: null, status: 200 });
    const request = sent();
    expect(request.url).toBe(`${URL}/storage/databases/${DATABASE}/functions/call`);
    expect(request.body).toEqual({ name: "task_count" });
    expect(Object.keys(request.body as object)).toEqual(["name"]);
  });

  it("sends the arguments by name and answers rows, objects and void as they come", async () => {
    answers.push(
      json(200, { data: [{ id: "t1", title: "Draft" }] }),
      json(200, { data: { a: 1, z: "last" } }),
      json(200, { data: null }),
      json(200, {}),
    );
    expect(await db().rpc("my_tasks", { p_limit: 5, p_done: false })).toEqual({
      data: [{ id: "t1", title: "Draft" }],
      error: null,
      count: null,
      status: 200,
    });
    expect(sent().body).toEqual({ name: "my_tasks", args: { p_limit: 5, p_done: false } });
    expect((await db().rpc("sample", {})).data).toEqual({ a: 1, z: "last" });
    expect(sent(1).body).toEqual({ name: "sample", args: {} });
    expect(await db().rpc("nothing")).toEqual({ data: null, error: null, count: null, status: 200 });
    // An answer without data reads as null too.
    expect((await db().rpc("nothing")).data).toBeNull();
  });

  it("calls the function of the database the client is on", async () => {
    await db().database("db-2").rpc("task_count");
    expect(sent().url).toBe(`${URL}/storage/databases/db-2/functions/call`);
  });

  // Core's function call error messages, word for word.
  it.each([
    [404, "storage-function-not-found", "not-found: the function add_task does not exist in the database"],
    [403, "storage-database-edit-required", "forbidden: editing this database requires edit access"],
    [400, "storage-function-call-invalid", "incorrect-input: the function add_task requires argument p_title"],
  ])("maps a %i %s refusal to its status, slug and message", async (status, slug, message) => {
    answers.push(json(status, { message, slug }));
    expect(await db().rpc("add_task")).toEqual({
      data: null,
      error: { message, code: slug, hints: [] },
      count: null,
      status,
    });
  });
});

describe("record", () => {
  function clientWithoutDatabase() {
    return createClient({ url: URL, key: KEY });
  }

  function applySelectChain(entry: Pick<ReturnType<ReturnType<typeof clientWithoutDatabase>["record"]>, "select">) {
    return entry
      .select(" id, name ", { count: "exact" })
      .eq("stage", "open")
      .neq("name", "Archived")
      .gt("amount", 10)
      .gte("amount", 1.5)
      .lt("created_at", "2026-01-01")
      .lte("closed", false)
      .like("name", "Ac*e%")
      .ilike("name", "*corp")
      .in("tier", ["gold", "silver"])
      .is("deleted_at", null)
      .not("status", "eq", "blocked")
      .or("region.eq.eu,region.eq.us")
      .order("name", { ascending: false, nullsFirst: true })
      .order("id")
      .range(2, 4)
      .single();
  }

  it("exposes only select and getMany at runtime without write or get methods, including inherited ones", () => {
    const entry = clientWithoutDatabase().record(DEFINITION) as unknown as Record<string, unknown>;
    expect(typeof entry.select).toBe("function");
    expect(typeof entry.getMany).toBe("function");
    for (const forbidden of ["insert", "upsert", "update", "delete", "get"]) {
      expect(forbidden in entry).toBe(false);
    }
  });

  it("executes lazily and posts default and compacted selections without table, database or definitionId in body", async () => {
    const client = clientWithoutDatabase();
    const defaultQuery = client.record(DEFINITION).select();
    expect(fetchMock).not.toHaveBeenCalled();

    await defaultQuery;
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const first = sent(0);
    expect(first.method).toBe("POST");
    expect(first.url).toBe(`${URL}/storage/definitions/${DEFINITION}/rows/select`);
    expect(first.body).toEqual({ select: "*" });

    await defaultQuery;
    expect(fetchMock).toHaveBeenCalledTimes(2);

    await client
      .record("def/with space")
      .select(' id, name,\n "display name" ', { count: "exact" });
    const second = sent(2);
    expect(second.method).toBe("POST");
    expect(second.url).toBe(`${URL}/storage/definitions/def%2Fwith%20space/rows/select`);
    expect(second.body).toEqual({
      select: 'id,name,"display name"',
      count: "exact",
    });
  });

  it("compiles filters, descending order, inclusive range, limit, count and single identically to from minus table", async () => {
    await applySelectChain(db().from("open_deals"));
    await applySelectChain(clientWithoutDatabase().record(DEFINITION));

    const dbRequest = sent(0);
    const recordRequest = sent(1);
    const { table: _table, ...expectedBody } = dbRequest.body as Record<string, unknown>;
    expect(recordRequest.method).toBe("POST");
    expect(recordRequest.url).toBe(`${URL}/storage/definitions/${DEFINITION}/rows/select`);
    expect(recordRequest.body).toEqual(expectedBody);
    expect(recordRequest.body).toEqual({
      select: "id,name",
      count: "exact",
      single: true,
      filters: [
        { column: "stage", operator: "eq", value: "open" },
        { column: "name", operator: "neq", value: "Archived" },
        { column: "amount", operator: "gt", value: "10" },
        { column: "amount", operator: "gte", value: "1.5" },
        { column: "created_at", operator: "lt", value: "2026-01-01" },
        { column: "closed", operator: "lte", value: "false" },
        { column: "name", operator: "like", value: "Ac%e%" },
        { column: "name", operator: "ilike", value: "%corp" },
        { column: "tier", operator: "in", values: ["gold", "silver"] },
        { column: "deleted_at", operator: "is", value: "null" },
        { column: "status", operator: "eq", value: "blocked", not: true },
        {
          or: [
            { column: "region", operator: "eq", value: "eu" },
            { column: "region", operator: "eq", value: "us" },
          ],
        },
      ],
      order: [{ column: "name", ascending: false, nullsFirst: true }, { column: "id" }],
      offset: 2,
      limit: 3,
    });

    await clientWithoutDatabase().record(DEFINITION).select("id").limit(5);
    expect(sent(2).body).toEqual({ select: "id", limit: 5 });
  });

  it("preserves the definition target across single() copies and returns list and singular shapes", async () => {
    const list = clientWithoutDatabase().record(DEFINITION).select("id, name", { count: "exact" });
    const one = list.single();
    answers.push(
      json(200, { rows: [{ id: "c-1", name: "Ada" }, { id: "c-2", name: "Grace" }], count: 2 }),
      json(200, { rows: [{ id: "c-1", name: "Ada" }] }),
    );

    expect(await list).toEqual({
      data: [{ id: "c-1", name: "Ada" }, { id: "c-2", name: "Grace" }],
      error: null,
      count: 2,
      status: 200,
    });
    expect(await one).toEqual({
      data: { id: "c-1", name: "Ada" },
      error: null,
      count: null,
      status: 200,
    });
    expect(sent(0).url).toBe(`${URL}/storage/definitions/${DEFINITION}/rows/select`);
    expect(sent(0).body).toEqual({ select: "id,name", count: "exact" });
    expect(sent(1).url).toBe(`${URL}/storage/definitions/${DEFINITION}/rows/select`);
    expect(sent(1).body).toEqual({ select: "id,name", count: "exact", single: true });
  });

  it("refuses an invalid range without sending any request", async () => {
    const results = [
      await clientWithoutDatabase().record(DEFINITION).select("id").range(5, 2),
      await clientWithoutDatabase().record(DEFINITION).select("id").range(-1, 2),
    ];
    expect(fetchMock).not.toHaveBeenCalled();
    for (const result of results) {
      expect(result.status).toBe(400);
      expect(result.data).toBeNull();
      expect(result.count).toBeNull();
      expect(result.error?.code).toBe("storage-table-request-invalid");
    }
  });

  it("maps an unknown-column refusal to status 400, code, message, null data and null count", async () => {
    answers.push(
      json(400, {
        message: "column missing_col does not exist in this definition",
        slug: "storage-table-request-invalid",
      }),
    );
    expect(await clientWithoutDatabase().record(DEFINITION).select("id, missing_col")).toEqual({
      data: null,
      error: {
        message: "column missing_col does not exist in this definition",
        code: "storage-table-request-invalid",
        hints: [],
      },
      count: null,
      status: 400,
    });
  });

  it("sends a link with its alias and without whitespace outside quoted names", async () => {
    await clientWithoutDatabase()
      .record(DEFINITION)
      .select(' title, customer : customer_id ( name, "display name" ) ')
      .eq("customer_id", 42);
    expect(sent(0).body).toEqual({
      select: 'title,customer:customer_id(name,"display name")',
      filters: [{ column: "customer_id", operator: "eq", value: "42" }],
    });

    answers.push(json(200, { rows: [], keys: [] }));
    await clientWithoutDatabase().record(DEFINITION).getMany(["1"], "title, customer:customer_id( name )");
    expect(sent(1).body).toEqual({ select: "title,customer:customer_id(name)", keys: ["1"] });
  });

  it.each(["unavailable", "failed", "duplicate"])(
    "answers a link that is %s beside the rows of a list, single and getMany",
    async (problem) => {
      const row = { title: "Login issue", customer: null };
      const linkProblems = { customer: problem };
      answers.push(
        json(200, { rows: [row], count: 1, linkProblems }),
        json(200, { rows: [row], linkProblems }),
        json(200, { rows: [row], keys: ["1"], linkProblems }),
      );
      const record = clientWithoutDatabase().record(DEFINITION);
      const select = "title, customer:customer_id(name)";

      expect(await record.select(select, { count: "exact" })).toEqual({
        data: [row],
        error: null,
        count: 1,
        status: 200,
        linkProblems,
      });
      expect(await record.select(select).single()).toEqual({
        data: row,
        error: null,
        count: null,
        status: 200,
        linkProblems,
      });
      expect(await record.getMany(["2", "1"], select)).toEqual({
        data: [null, row],
        error: null,
        count: null,
        status: 200,
        linkProblems,
      });
    },
  );

  it("has no linkProblems when every link was read, on a refusal and on a database read", async () => {
    const row = { title: "Login issue", customer: { name: "Acme AB" } };
    answers.push(
      json(200, { rows: [row] }),
      json(200, { rows: [row] }),
      json(200, { rows: [row], keys: ["1"] }),
      json(403, { message: "forbidden", slug: "storage-definition-records-unavailable" }),
      json(200, { rows: [row] }),
    );
    const record = clientWithoutDatabase().record(DEFINITION);
    const select = "title, customer:customer_id(name)";
    const list = await record.select(select);
    expect(list.data).toEqual([row]);
    for (const response of [
      list,
      await record.select(select).single(),
      await record.getMany(["1"], select),
      await record.select(select),
      await db().from("tickets").select("title"),
    ]) {
      expect(response).not.toHaveProperty("linkProblems");
    }
  });

  it("getMany maps 50 tickets with repeated, missing, null and undefined keys in one request", async () => {
    const keys: (string | number | boolean | null | undefined)[] = [];
    for (let i = 0; i < 50; i++) {
      if (i % 10 === 0) keys.push(null);
      else if (i % 10 === 1) keys.push(undefined);
      else if (i % 10 === 2) keys.push(999); // missing
      else if (i % 2 === 0) keys.push(1);
      else keys.push("2");
    }
    answers.push(
      json(200, {
        rows: [
          { id: 2, name: "Globex" },
          { id: 1, name: "Acme" },
        ],
        keys: ["2", "1"],
      }),
    );

    const result = await clientWithoutDatabase().record(DEFINITION).getMany(keys, " id, name ");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const req = sent(0);
    expect(req.method).toBe("POST");
    expect(req.url).toBe(`${URL}/storage/definitions/${DEFINITION}/rows/select`);
    expect(req.body).toEqual({
      select: "id,name",
      keys: ["999", "2", "1"],
    });
    expect(result.error).toBeNull();
    expect(result.count).toBeNull();
    expect(result.status).toBe(200);
    expect(result.data).toHaveLength(50);
    for (let i = 0; i < 50; i++) {
      if (i % 10 === 0 || i % 10 === 1 || i % 10 === 2) {
        expect(result.data![i]).toBeNull();
      } else if (i % 2 === 0) {
        expect(result.data![i]).toEqual({ id: 1, name: "Acme" });
      } else {
        expect(result.data![i]).toEqual({ id: 2, name: "Globex" });
      }
    }
  });

  it("getMany sends distinct text keys, defaults select to *, and sends empty keys for [] and [null]", async () => {
    answers.push(
      json(200, { rows: [{ id: true, name: "Yes" }], keys: ["true"] }),
      json(200, { rows: [], keys: [] }),
      json(200, { rows: [], keys: [] }),
    );

    const mixed = await clientWithoutDatabase().record(DEFINITION).getMany([true, "true", false, null, undefined]);
    expect(sent(0).body).toEqual({ select: "*", keys: ["true", "false"] });
    expect(mixed).toEqual({
      data: [{ id: true, name: "Yes" }, { id: true, name: "Yes" }, null, null, null],
      error: null,
      count: null,
      status: 200,
    });

    const empty = await clientWithoutDatabase().record(DEFINITION).getMany([]);
    expect(sent(1).body).toEqual({ select: "*", keys: [] });
    expect(empty).toEqual({ data: [], error: null, count: null, status: 200 });

    const onlyNull = await clientWithoutDatabase().record(DEFINITION).getMany([null, undefined]);
    expect(sent(2).body).toEqual({ select: "*", keys: [] });
    expect(onlyNull).toEqual({ data: [null, null], error: null, count: null, status: 200 });
  });

  it.each([
    [403, "storage-definition-records-unavailable", "forbidden: no access to this definition"],
    [409, "storage-definition-record-ambiguous", "conflict: multiple records match the key"],
  ])("getMany maps %i %s refusals and never throws", async (status, slug, message) => {
    answers.push(json(status, { message, slug }));
    expect(await clientWithoutDatabase().record(DEFINITION).getMany(["1", "2"])).toEqual({
      data: null,
      error: { message, code: slug, hints: [] },
      count: null,
      status,
    });
  });

  it("getMany never throws when fetch rejects", async () => {
    fetchMock.mockRejectedValueOnce(new TypeError("offline"));
    const result = await clientWithoutDatabase().record(DEFINITION).getMany(["1"]);
    expect(result.data).toBeNull();
    expect(result.count).toBeNull();
    expect(result.error).not.toBeNull();
    expect(result.error?.message).toContain("offline");
  });

  it.each([
    ["missing keys with rows", { rows: [{ id: 1, name: "Acme" }] }],
    ["missing keys with empty rows", { rows: [] }],
    ["null keys", { rows: [{ id: 1, name: "Acme" }], keys: null }],
    [
      "fewer keys than rows",
      { rows: [{ id: 1, name: "Acme" }, { id: 2, name: "Globex" }], keys: ["1"] },
    ],
    [
      "more keys than rows",
      { rows: [{ id: 1, name: "Acme" }], keys: ["1", "2"] },
    ],
  ])("getMany resolves to an error via failureFrom on %s instead of null records", async (_label, body) => {
    answers.push(json(200, body));
    const result = await clientWithoutDatabase().record(DEFINITION).getMany(["1", "2"]);
    expect(result.data).toBeNull();
    expect(result.count).toBeNull();
    expect(result.status).toBe(0);
    expect(result.error).toEqual({
      message: expect.any(String),
      code: "",
      hints: [],
    });
    expect(result.error?.message.length).toBeGreaterThan(0);
  });

  it("getMany refuses unsafe whole-number keys before any request without repeating the value", async () => {
    const unsafePositive = 2 ** 53 + 2; // 9007199254740994: exact IEEE 754 number, not a safe integer
    const unsafeNegative = -(2 ** 53 + 2);
    const cases: readonly (string | number | boolean | null | undefined)[][] = [
      [unsafePositive],
      [unsafeNegative],
      ["1", unsafePositive, "2"],
    ];

    for (const keys of cases) {
      const result = await clientWithoutDatabase().record(DEFINITION).getMany(keys);
      expect(result).toEqual({
        data: null,
        error: {
          message: expect.any(String),
          code: "",
          hints: [],
        },
        count: null,
        status: 0,
      });
      expect(result.error!.message).toContain("2^53");
      expect(result.error!.message.toLowerCase()).toContain("text");
      expect(result.error!.message.toLowerCase()).toContain("view");
      expect(result.error!.message).not.toContain(String(unsafePositive));
      expect(result.error!.message).not.toContain(String(unsafeNegative));
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("getMany sends MAX_SAFE_INTEGER, fractions and long text keys with every digit", async () => {
    answers.push(
      json(200, {
        rows: [
          { id: Number.MAX_SAFE_INTEGER, name: "MaxSafe" },
          { id: Number.MIN_SAFE_INTEGER, name: "MinSafe" },
          { id: 1.5, name: "Fraction" },
          { id: "9007199254740993", name: "BigText" },
        ],
        keys: [
          String(Number.MAX_SAFE_INTEGER),
          String(Number.MIN_SAFE_INTEGER),
          "1.5",
          "9007199254740993",
        ],
      }),
    );

    const result = await clientWithoutDatabase()
      .record(DEFINITION)
      .getMany([Number.MAX_SAFE_INTEGER, Number.MIN_SAFE_INTEGER, 1.5, "9007199254740993"]);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(sent(0).body).toEqual({
      select: "*",
      keys: [
        String(Number.MAX_SAFE_INTEGER),
        String(Number.MIN_SAFE_INTEGER),
        "1.5",
        "9007199254740993",
      ],
    });
    expect(result).toEqual({
      data: [
        { id: Number.MAX_SAFE_INTEGER, name: "MaxSafe" },
        { id: Number.MIN_SAFE_INTEGER, name: "MinSafe" },
        { id: 1.5, name: "Fraction" },
        { id: "9007199254740993", name: "BigText" },
      ],
      error: null,
      count: null,
      status: 200,
    });
  });
});
