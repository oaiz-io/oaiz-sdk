import { Client, type ListOaizChatMessagesParams, type RequestOptions } from "../client";
import type {
  DtoOaizChatDraftFrame,
  DtoOaizChatDraftRemovedFrame,
  DtoOaizChatMessage,
  DtoOaizChatMessagePage,
  DtoOaizChatSendMessageReceipt,
  DtoOaizChatSendMessageRequest,
  DtoOaizChatThreadStateFrame,
} from "../models";
import { sendRaw } from "./raw-request";
import { failure, failureFrom, type OaizResponse } from "./response";
import { readSseStream, type OpenStream } from "./sse-stream";

export type OaizConversationHistoryOptions = ListOaizChatMessagesParams & { signal?: AbortSignal };

export interface OaizConversationTokenScope {
  connectionId: string;
  threadId: string;
  signal?: AbortSignal;
}

/** Returns the thread token from your server for a request or a reopened stream. */
export type OaizConversationTokenProvider = (scope: OaizConversationTokenScope) => Promise<string>;

export interface OaizConversationFollowOptions {
  /** Resume after the cursor on a message frame or the first history page's `latestCursor`. */
  after?: string;
  /** Closes the stream. The Conversation agent keeps running. */
  signal?: AbortSignal;
}

/**
 * One committed message, a change in the thread's state, or the answer the agent is writing. A
 * draft frame carries the whole text so far of draft `id`: the stream sends only new text, and
 * `follow` adds it to the draft with the same ID or starts again for a new ID. Show the latest
 * draft in place of the previous one. The agent's next message replaces the draft. Remove draft
 * `id` on `draftRemoved`. Browser follow also emits this frame to clear the display before
 * reconnecting, when the same draft may still be active. Only a message advances the cursor.
 */
export type OaizConversationFrame =
  | { type: "message"; message: DtoOaizChatMessage; after: string }
  | { type: "state"; state: DtoOaizChatThreadStateFrame["state"] }
  | { type: "draft"; id: DtoOaizChatDraftFrame["id"]; text: DtoOaizChatDraftFrame["text"] }
  | { type: "draftRemoved"; id: DtoOaizChatDraftRemovedFrame["id"] };

/** OAIZ Chat operations for a customer-owned chat. */
export class OaizConversations {
  /** @internal */
  constructor(
    private readonly client: Client,
    private readonly open: OpenStream,
    private readonly getToken?: OaizConversationTokenProvider,
  ) {}

  /** Accepts a message for delivery. Reuse its `clientMessageId` when resending. */
  async send(
    connectionId: string,
    threadId: string,
    message: DtoOaizChatSendMessageRequest,
    options?: { signal?: AbortSignal },
  ): Promise<OaizResponse<DtoOaizChatSendMessageReceipt>> {
    try {
      const requestOptions = await this.requestOptions({ connectionId, threadId, signal: options?.signal });
      const data = await this.client.sendOaizChatMessage(connectionId, threadId, message, requestOptions);
      return { data, error: null, count: null, status: 202 };
    } catch (error) {
      return failureFrom(error);
    }
  }

  /** Gets committed messages newest first. Pass `nextCursor` as `cursor` to read an older page. */
  async history(
    connectionId: string,
    threadId: string,
    { signal, ...params }: OaizConversationHistoryOptions = {},
  ): Promise<OaizResponse<DtoOaizChatMessagePage>> {
    try {
      const requestOptions = await this.requestOptions({ connectionId, threadId, signal });
      const data = await this.client.listOaizChatMessages(connectionId, threadId, params, requestOptions);
      return { data, error: null, count: null, status: 200 };
    } catch (error) {
      return failureFrom(error);
    }
  }

  /** Follows committed messages, thread state, and drafts. Browser mode reconnects with a fresh token. */
  async *follow(
    connectionId: string,
    threadId: string,
    { after, signal }: OaizConversationFollowOptions = {},
  ): AsyncGenerator<OaizResponse<OaizConversationFrame>> {
    let rapidClosures = 0;
    do {
      const started = performance.now();
      const startingCursor = after;
      const query = new URLSearchParams();
      if (after !== undefined) query.set("after", after);
      const frames = readSseStream<
        DtoOaizChatMessage | DtoOaizChatThreadStateFrame | DtoOaizChatDraftFrame | DtoOaizChatDraftRemovedFrame
      >(
        this.open,
        { operation: "followOaizChatThread", params: { connectionId, threadId }, query },
        undefined,
        signal,
        ["message", "state", "draft", "draftRemoved"],
        undefined,
        { closeOnReadError: this.getToken !== undefined, requireFrame: this.getToken === undefined },
      );
      // The first draft frame of each connection carries the whole text so far.
      let draftId = "";
      let draftText = "";
      for await (const frame of frames) {
        if (this.getToken && signal?.aborted) return;
        if (frame.error !== null) {
          yield frame;
          return;
        }
        const { data, name, id } = frame.data;
        const object = typeof data === "object" && data !== null;
        if (name === "state" && object && "state" in data) {
          yield { ...frame, data: { type: "state", state: data.state } };
        } else if (name === "message" && id && object && "role" in data) {
          after = id;
          if (data.role === "agent") draftId = "";
          yield { ...frame, data: { type: "message", message: data, after: id } };
        } else if (name === "draft" && object && "id" in data && typeof data.id === "string" && "text" in data && typeof data.text === "string") {
          draftText = draftId === data.id ? draftText + data.text : data.text;
          draftId = data.id;
          yield { ...frame, data: { type: "draft", id: draftId, text: draftText } };
        } else if (name === "draftRemoved" && object && "id" in data && typeof data.id === "string") {
          if (draftId === data.id) draftId = "";
          yield { ...frame, data: { type: "draftRemoved", id: data.id } };
        } else {
          yield failure(0, { code: "", message: "Invalid OAIZ Chat stream frame.", hints: [] });
          return;
        }
      }
      if (!this.getToken || signal?.aborted) return;

      // Rapid closures without message progress can otherwise keep minting tokens.
      rapidClosures = after === startingCursor && performance.now() - started < 1_000 ? rapidClosures + 1 : 0;
      if (draftId) {
        // A new stream cannot report removals for drafts shown on the old stream.
        yield { data: { type: "draftRemoved", id: draftId }, error: null, count: null, status: 200 };
        if (signal?.aborted) return;
      }
      if (rapidClosures === 3) {
        yield failure(0, { code: "", message: "OAIZ Chat stream repeatedly closed after opening.", hints: [] });
        return;
      }
    } while (true);
  }

  private async requestOptions(scope: OaizConversationTokenScope): Promise<RequestOptions> {
    return {
      signal: scope.signal,
      headers: this.getToken ? await threadAuthorization(this.getToken, scope) : undefined,
    };
  }
}

export function createBrowserConversations(url: string, getToken: OaizConversationTokenProvider): OaizConversations {
  const client = new Client({
    baseUrl: url,
    authMode: "transport",
    hooks: {
      request: [(_context, init) => {
        init.credentials = "omit";
      }],
    },
  });
  const open: OpenStream = async (request, _body, signal) => {
    if (request.operation !== "followOaizChatThread") throw new TypeError("Expected an OAIZ Chat stream request.");
    const headers = await threadAuthorization(getToken, { ...request.params, signal });
    return sendRaw(url, request, {
      headers: { ...headers, Accept: "text/event-stream" },
      signal,
      credentials: "omit",
    });
  };
  return new OaizConversations(client, open, getToken);
}

async function threadAuthorization(getToken: OaizConversationTokenProvider, scope: OaizConversationTokenScope) {
  scope.signal?.throwIfAborted();
  const token = await getToken(scope);
  scope.signal?.throwIfAborted();
  if (typeof token !== "string" || token.length === 0) throw new TypeError("OAIZ Chat requires a thread token.");
  return { Authorization: `Bearer ${token}` };
}
