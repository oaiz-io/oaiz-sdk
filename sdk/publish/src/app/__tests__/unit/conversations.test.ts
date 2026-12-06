import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createClient, type DtoOaizChatMessage } from "../../index";

const url = "https://api.oaiz.test";
const key = "oaiz_service_test_key";
const threadURL = `${url}/ingest/oaiz-chat/connection/threads/shop-thread`;
const message: DtoOaizChatMessage = {
  id: "message-uuid",
  sender: "",
  role: "agent",
  text: "We open at nine.",
  sentAt: "2026-11-24T08:00:00Z",
  data: { slots: [{ label: "09:00", free: true }] },
};

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => vi.unstubAllGlobals());

describe("conversations", () => {
  it("sends and reads a page using the same key and no database", async () => {
    const receipt = { threadId: "shop-thread", messageId: "visitor-message" };
    const page = { items: [message], hasMore: false, latestCursor: null, nextCursor: null };
    fetchMock.mockImplementationOnce(async () => Response.json(receipt, { status: 202 }));
    fetchMock.mockImplementationOnce(async () => Response.json(page));
    const { conversations } = createClient({ url, key });
    const input = { clientMessageId: "visitor-message", sender: "Visitor", text: "When do you open?" };
    const abortController = new AbortController();

    await expect(conversations.send("connection", "shop-thread", input)).resolves.toMatchObject({ data: receipt, status: 202 });
    const read = await conversations.history("connection", "shop-thread", { cursor: "older/", pageSize: 3, signal: abortController.signal });
    expect(read).toMatchObject({ data: page, status: 200 });
    expect(read.data?.items[0]?.data).toEqual(message.data);

    const [[sendURL, send], [historyURL, history]] = fetchMock.mock.calls as [string, RequestInit][];
    expect(sendURL).toBe(`${threadURL}/messages`);
    expect(send.method).toBe("POST");
    expect(new Headers(send.headers).get("Authorization")).toBe(`Bearer ${key}`);
    expect(JSON.parse(send.body as string)).toEqual(input);
    expect(new URL(historyURL).pathname).toBe(new URL(`${threadURL}/messages`).pathname);
    expect(Object.fromEntries(new URL(historyURL).searchParams)).toEqual({ cursor: "older/", pageSize: "3" });
    expect(history.signal).toBeInstanceOf(AbortSignal);
  });

  it("streams named frames, retains a message cursor, and cancels on return", async () => {
    let bodyController!: ReadableStreamDefaultController<Uint8Array>;
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({
      start(controller) { bodyController = controller; },
      cancel,
    });
    fetchMock.mockResolvedValueOnce(new Response(body, { headers: { "content-type": "text/event-stream" } }));
    const controller = new AbortController();
    const stream = createClient({ url, key }).conversations.follow("connection", "shop-thread", {
      after: "previous/", signal: controller.signal,
    });
    const encoder = new TextEncoder();
    bodyController.enqueue(encoder.encode(': ping\r\n\r\nevent: state\r\ndata: {"state":"work'));
    bodyController.enqueue(encoder.encode(`ing"}\r\n\r\nevent: message\nid: newest\ndata: ${JSON.stringify(message)}\n\n`));
    await expect(stream.next()).resolves.toMatchObject({ value: { data: { type: "state", state: "working" } } });
    const frame = await stream.next();
    expect(frame).toMatchObject({ value: { data: { type: "message", after: "newest", message } } });
    expect(frame.value?.data).toEqual({ type: "message", after: "newest", message });
    await stream.return(undefined);
    expect(cancel).toHaveBeenCalledOnce();
    const [requestURL, request] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(requestURL).toBe(`${threadURL}/events?after=previous%2F`);
    expect(request.headers).toMatchObject({ Authorization: `Bearer ${key}`, Accept: "text/event-stream" });
    expect(request.signal).toBe(controller.signal);
  });

  it("builds each draft from its frames and rejects a draft without an ID or text", async () => {
    const encoder = new TextEncoder();
    const stream = (body: string) => {
      fetchMock.mockResolvedValueOnce(new Response(encoder.encode(body), { headers: { "content-type": "text/event-stream" } }));
      return createClient({ url, key }).conversations.follow("connection", "shop-thread");
    };
    const frames = [
      'event: draft\ndata: {"id":"first","text":"Let me"}\n\n',
      'event: draft\ndata: {"id":"first","text":" check"}\n\n',
      'event: draftRemoved\ndata: {"id":"first"}\n\n',
      'event: draft\ndata: {"id":"second","text":"We open"}\n\n',
      'event: draftRemoved\ndata: {"id":"first"}\n\n',
      'event: draft\ndata: {"id":"second","text":" at nine."}\n\n',
      `event: message\nid: answer\ndata: ${JSON.stringify(message)}\n\n`,
      'event: draft\ndata: {"id":"second","text":"Anything"}\n\n',
      'event: draft\ndata: {"id":"third","text":"Else"}\n\n',
    ];
    const drafts = stream(frames.join(""));
    for (const want of [
      { type: "draft", id: "first", text: "Let me" },
      { type: "draft", id: "first", text: "Let me check" },
      { type: "draftRemoved", id: "first" },
      { type: "draft", id: "second", text: "We open" },
      { type: "draftRemoved", id: "first" },
      { type: "draft", id: "second", text: "We open at nine." },
      { type: "message", message, after: "answer" },
      { type: "draft", id: "second", text: "Anything" },
      { type: "draft", id: "third", text: "Else" },
    ]) {
      await expect(drafts.next()).resolves.toMatchObject({ value: { data: want } });
    }

    for (const body of ['event: draft\ndata: {"id":"first"}\n\n', 'event: draft\ndata: {"text":"We open"}\n\n', "event: draftRemoved\ndata: {}\n\n"]) {
      await expect(stream(body).next()).resolves.toMatchObject({
        value: { status: 0, error: { message: "Invalid OAIZ Chat stream frame." } },
      });
    }
  });

  it("reports a direct follow that closes before sending the initial state", async () => {
    fetchMock.mockResolvedValueOnce(new Response(": heartbeat\n\n"));
    const { conversations } = createClient({ url, key });
    await expect(conversations.follow("connection", "shop-thread").next()).resolves.toMatchObject({
      value: { status: 0, error: { code: "empty-sse-stream" } },
    });
  });

  it("returns API errors and handles an already canceled follow", async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ message: "Connection not found", slug: "integration-not-found" }, { status: 404 }));
    const { conversations } = createClient({ url, key });
    await expect(conversations.follow("connection", "shop-thread").next()).resolves.toMatchObject({
      value: { status: 404, error: { message: "Connection not found", code: "integration-not-found" } },
    });
    const controller = new AbortController();
    controller.abort();
    await expect(conversations.follow("connection", "shop-thread", { signal: controller.signal }).next()).resolves.toMatchObject({
      value: { status: 0 },
    });
    expect(fetchMock).toHaveBeenCalledOnce();
  });
});

describe("browser conversations", () => {
  it("only exposes conversations and sends fresh credentials in headers without cookies", async () => {
    const getConversationToken = vi.fn()
      .mockResolvedValueOnce("send-token")
      .mockResolvedValueOnce("history-token");
    const client = createClient({ url, getConversationToken });
    expect(Object.keys(client)).toEqual(["conversations"]);
    const controller = new AbortController();
    const input = { clientMessageId: "visitor-message", sender: "Visitor", text: "When do you open?" };
    fetchMock.mockResolvedValueOnce(Response.json({ threadId: "shop-thread", messageId: "visitor-message" }, { status: 202 }));
    fetchMock.mockResolvedValueOnce(Response.json({ items: [message] }));

    await expect(client.conversations.send("connection", "shop-thread", input, { signal: controller.signal }))
      .resolves.toMatchObject({ status: 202, error: null });
    await expect(client.conversations.history("connection", "shop-thread", { cursor: "older/", signal: controller.signal }))
      .resolves.toMatchObject({ status: 200, error: null });

    const scope = { connectionId: "connection", threadId: "shop-thread", signal: controller.signal };
    expect(getConversationToken.mock.calls).toEqual([[scope], [scope]]);
    const [[sendURL, send], [historyURL, history]] = fetchMock.mock.calls as [string, RequestInit][];
    expect(sendURL).toBe(`${threadURL}/messages`);
    expect(historyURL).toBe(`${threadURL}/messages?cursor=older%2F`);
    expect(JSON.parse(send.body as string)).toEqual(input);
    expect(history.body).toBeNull();
    expect(new Headers(send.headers).get("Authorization")).toBe("Bearer send-token");
    expect(new Headers(history.headers).get("Authorization")).toBe("Bearer history-token");
    expect(send.credentials).toBe("omit");
    expect(history.credentials).toBe("omit");
  });

  it.each(["clean close", "read error"])("reopens after %s with a fresh token and the last complete message cursor", async (end) => {
    const getConversationToken = vi.fn().mockResolvedValueOnce("first-token").mockResolvedValueOnce("second-token");
    const nextMessage = { ...message, id: "next-message" };
    const nextFrame = `event: message\nid: next\ndata: ${JSON.stringify(nextMessage)}\n\n`;
    const firstBatch = `event: message\nid: first\ndata: ${JSON.stringify(message)}\n\nevent: state\nid: ignored\ndata: {"state":"working"}\n\n${nextFrame.slice(0, -1)}`;
    let delivered = false;
    fetchMock.mockResolvedValueOnce(new Response(new ReadableStream<Uint8Array>({
      pull(controller) {
        if (!delivered) {
          delivered = true;
          controller.enqueue(new TextEncoder().encode(firstBatch));
        } else if (end === "read error") {
          controller.error(new TypeError("stream disconnected"));
        } else {
          controller.close();
        }
      },
    })));
    fetchMock.mockResolvedValueOnce(new Response(nextFrame));
    const controller = new AbortController();
    const stream = createClient({ url, getConversationToken }).conversations.follow("connection", "shop-thread", {
      after: "older/", signal: controller.signal,
    });

    await expect(stream.next()).resolves.toMatchObject({ value: { data: { type: "message", after: "first", message } } });
    await expect(stream.next()).resolves.toMatchObject({ value: { data: { type: "state", state: "working" } } });
    await expect(stream.next()).resolves.toMatchObject({ value: { data: { type: "message", after: "next", message: nextMessage } } });
    controller.abort();
    await expect(stream.next()).resolves.toMatchObject({ done: true });

    const scope = { connectionId: "connection", threadId: "shop-thread", signal: controller.signal };
    expect(getConversationToken.mock.calls).toEqual([[scope], [scope]]);
    const [[firstURL, first], [secondURL, second]] = fetchMock.mock.calls as [string, RequestInit][];
    expect(firstURL).toBe(`${threadURL}/events?after=older%2F`);
    expect(secondURL).toBe(`${threadURL}/events?after=first`);
    expect(first).toMatchObject({ credentials: "omit", signal: controller.signal, headers: { Authorization: "Bearer first-token" } });
    expect(second).toMatchObject({ credentials: "omit", signal: controller.signal, headers: { Authorization: "Bearer second-token" } });
  });

  it("stops on a refusal before asking for another token", async () => {
    const getConversationToken = vi.fn().mockResolvedValue("thread-token");
    fetchMock.mockResolvedValueOnce(Response.json({ message: "Connection not found", slug: "integration-not-found" }, { status: 404 }));
    const stream = createClient({ url, getConversationToken }).conversations.follow("connection", "shop-thread");
    await expect(stream.next()).resolves.toMatchObject({ value: { status: 404, error: { code: "integration-not-found" } } });
    await expect(stream.next()).resolves.toMatchObject({ done: true });
    expect(getConversationToken).toHaveBeenCalledOnce();
  });

  it("clears the old draft and uses a fresh snapshot after reconnecting without moving the message cursor", async () => {
    const getConversationToken = vi.fn().mockResolvedValueOnce("first-token").mockResolvedValueOnce("second-token");
    const { signal } = new AbortController();
    fetchMock.mockResolvedValueOnce(new Response('event: draft\ndata: {"id":"draft","text":"We open"}\n\n'));
    fetchMock.mockResolvedValueOnce(new Response(
      'event: draft\ndata: {"id":"draft","text":"We open at nine"}\n\n' +
      'event: draftRemoved\ndata: {"id":"draft"}\n\n',
    ));
    const stream = createClient({ url, getConversationToken }).conversations.follow("connection", "shop-thread", { after: "committed", signal });

    await expect(stream.next()).resolves.toMatchObject({ value: { data: { type: "draft", id: "draft", text: "We open" } } });
    await expect(stream.next()).resolves.toMatchObject({ value: { data: { type: "draftRemoved", id: "draft" } } });
    await expect(stream.next()).resolves.toMatchObject({ value: { data: { type: "draft", id: "draft", text: "We open at nine" } } });
    await expect(stream.next()).resolves.toMatchObject({ value: { data: { type: "draftRemoved", id: "draft" } } });
    await stream.return(undefined);

    const scope = { connectionId: "connection", threadId: "shop-thread", signal };
    expect(getConversationToken.mock.calls).toEqual([[scope], [scope]]);
    expect(fetchMock.mock.calls.map(([requestURL]) => requestURL)).toEqual([
      `${threadURL}/events?after=committed`, `${threadURL}/events?after=committed`,
    ]);
  });

  it("does not fetch after the signal aborts during token acquisition", async () => {
    const controller = new AbortController();
    const getConversationToken = vi.fn(async () => {
      controller.abort();
      return "thread-token";
    });
    const stream = createClient({ url, getConversationToken }).conversations.follow("connection", "shop-thread", { signal: controller.signal });
    await expect(stream.next()).resolves.toMatchObject({ done: true });
    expect(getConversationToken).toHaveBeenCalledOnce();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("stops after repeated immediate stream closures", async () => {
    const now = vi.spyOn(performance, "now").mockReturnValue(0);
    try {
      const getConversationToken = vi.fn().mockResolvedValue("thread-token");
      fetchMock.mockImplementation(async () => new Response(""));
      const stream = createClient({ url, getConversationToken }).conversations.follow("connection", "shop-thread");
      await expect(stream.next()).resolves.toMatchObject({
        value: { status: 0, error: { message: "OAIZ Chat stream repeatedly closed after opening." } },
      });
      await expect(stream.next()).resolves.toMatchObject({ done: true });
      expect(getConversationToken).toHaveBeenCalledTimes(3);
    } finally {
      now.mockRestore();
    }
  });

  it("keeps reopening short streams while their message cursor advances", async () => {
    const now = vi.spyOn(performance, "now").mockReturnValue(0);
    const getConversationToken = vi.fn().mockResolvedValue("thread-token");
    const stream = createClient({ url, getConversationToken }).conversations.follow("connection", "shop-thread");
    try {
      for (const id of ["one", "two", "three", "four"]) {
        fetchMock.mockResolvedValueOnce(new Response(`event: message\nid: ${id}\ndata: ${JSON.stringify(message)}\n\n`));
        await expect(stream.next()).resolves.toMatchObject({ value: { data: { type: "message", after: id } } });
      }
      expect(fetchMock.mock.calls.map(([requestURL]) => requestURL)).toEqual([
        `${threadURL}/events`, `${threadURL}/events?after=one`, `${threadURL}/events?after=two`, `${threadURL}/events?after=three`,
      ]);
    } finally {
      await stream.return(undefined);
      now.mockRestore();
    }
  });
});
