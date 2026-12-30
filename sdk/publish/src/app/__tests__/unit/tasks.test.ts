import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createClient,
  type DtoHumanWorkTaskDetail,
  type DtoHumanWorkTaskList,
  type DtoHumanWorkTaskSummary,
  type OaizTaskSendBackPreview,
  OaizTasks,
} from "../../index";

const ORIGIN = "https://cases.example.com";
const URL = `${ORIGIN}/__oaiz/api`;
const APP = "7e570000-0000-4000-8000-0000000000a1";
const TASK_ID = "7e570000-0000-4000-8000-000000000101";
const WORKFLOW_ID = "7e570000-0000-4000-8000-000000000201";
const TRACE_ID = "7e570000-0000-4000-8000-000000000301";
const VERSION_ID = "7e570000-0000-4000-8000-000000000401";
const STEP_ID = "7e570000-0000-4000-8000-000000000501";
const EXEC_ID = "7e570000-0000-4000-8000-000000000601";
const USER_ID = "7e570000-0000-4000-8000-000000000701";
const REQUEST_ID = "7e570000-0000-4000-8000-000000000801";
const GENERATED_REQUEST_ID = "7e570000-0000-4000-8000-000000000802";

const summaryTask: DtoHumanWorkTaskSummary = {
  uuid: TASK_ID,
  revision: 1,
  status: "open",
  jobName: "Review request",
  workflowId: WORKFLOW_ID,
  workflowName: "Case intake",
  workflowTraceId: TRACE_ID,
  actionExecutionUuid: EXEC_ID,
  instructions: "Check details",
  assignee: { subjectKind: "user", subjectId: USER_ID },
  createdAt: "2026-12-20T09:00:00Z",
};

const detailTask: DtoHumanWorkTaskDetail = {
  ...summaryTask,
  outcomes: ["Approved", "Rejected"],
  answerFields: { note: { type: "string", required: false } },
  permissions: {
    answer: true,
    take: false,
    release: false,
    reassign: true,
    openRun: true,
  },
};

let fetchMock: ReturnType<typeof vi.fn>;

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function sent(index = 0): {
  url: string;
  method: string;
  body: unknown;
  headers: Record<string, string>;
  signal: AbortSignal | null | undefined;
} {
  const [url, init] = fetchMock.mock.calls[index] as [string, RequestInit];
  return {
    url: String(url),
    method: init.method ?? "GET",
    body: typeof init.body === "string" ? JSON.parse(init.body) : init.body,
    headers: init.headers as Record<string, string>,
    signal: init.signal,
  };
}

function appClient() {
  vi.stubGlobal("location", { origin: ORIGIN, href: `${ORIGIN}/`, assign: vi.fn() });
  return createClient({ app: APP });
}

beforeEach(() => {
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("tasks", () => {
  it("is on the app client, also after database(id), and not on a key client", () => {
    const app = appClient();
    expect(app.tasks).toBeInstanceOf(OaizTasks);
    expect(app.database("db-1").tasks).toBeInstanceOf(OaizTasks);

    const keyClient = createClient({ url: "https://api.oaiz.test", key: "oai_server_key" });
    expect("tasks" in keyClient).toBe(false);
    expect("tasks" in keyClient.database("db-1")).toBe(false);
    // @ts-expect-error A key client has no tasks.
    expect(keyClient.tasks).toBeUndefined();
  });

  it("lists tasks with query params", async () => {
    const page: DtoHumanWorkTaskList = {
      items: [summaryTask],
      totalCount: 1,
      hasMore: false,
      nextCursor: null,
    };
    fetchMock.mockResolvedValueOnce(jsonResponse(200, page));
    const client = appClient();

    const answer = await client.tasks.list({
      view: "teams",
      workflowId: WORKFLOW_ID,
      search: "case",
      sort: "oldest",
      pageSize: 25,
      cursor: "cur-1",
    });

    expect(answer).toEqual({ data: page, error: null, count: null, status: 200 });
    const req = sent();
    expect(req.method).toBe("GET");
    const parsed = new globalThis.URL(req.url);
    expect(parsed.pathname).toBe("/__oaiz/api/ingest/human-work-tasks");
    expect(Object.fromEntries(parsed.searchParams.entries())).toEqual({
      cursor: "cur-1",
      pageSize: "25",
      search: "case",
      sort: "oldest",
      view: "teams",
      workflowId: WORKFLOW_ID,
    });
  });

  it("gets one task by ID", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(200, detailTask));
    const client = appClient();

    const answer = await client.tasks.get(TASK_ID);

    expect(answer).toEqual({ data: detailTask, error: null, count: null, status: 200 });
    const req = sent();
    expect(req.method).toBe("GET");
    expect(req.url).toBe(`${URL}/ingest/human-work-tasks/${TASK_ID}`);
  });

  it("takes, answers, releases and reassigns a task with the generated bodies", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse(200, { uuid: TASK_ID, revision: 2 }))
      .mockResolvedValueOnce(jsonResponse(200, { uuid: TASK_ID, revision: 3, status: "done", outcome: "Approved" }))
      .mockResolvedValueOnce(jsonResponse(200, { uuid: TASK_ID, revision: 4 }))
      .mockResolvedValueOnce(jsonResponse(200, { uuid: TASK_ID, revision: 5 }));
    const client = appClient();

    const taken = await client.tasks.take(TASK_ID, { revision: 1 });
    const answered = await client.tasks.answer(TASK_ID, {
      revision: 2,
      outcome: "Approved",
      answers: { note: "Looks good" },
    });
    const released = await client.tasks.release(TASK_ID, { revision: 3 });
    const reassigned = await client.tasks.reassign(TASK_ID, {
      revision: 4,
      subjectKind: "user",
      subjectId: USER_ID,
    });

    expect(taken).toEqual({ data: { uuid: TASK_ID, revision: 2 }, error: null, count: null, status: 200 });
    expect(sent(0)).toMatchObject({
      method: "POST",
      url: `${URL}/ingest/human-work-tasks/${TASK_ID}/take`,
      body: { revision: 1 },
    });

    expect(answered).toEqual({
      data: { uuid: TASK_ID, revision: 3, status: "done", outcome: "Approved" },
      error: null,
      count: null,
      status: 200,
    });
    expect(sent(1)).toMatchObject({
      method: "POST",
      url: `${URL}/ingest/human-work-tasks/${TASK_ID}/answer`,
      body: { revision: 2, outcome: "Approved", answers: { note: "Looks good" } },
    });

    expect(released).toEqual({ data: { uuid: TASK_ID, revision: 4 }, error: null, count: null, status: 200 });
    expect(sent(2)).toMatchObject({
      method: "POST",
      url: `${URL}/ingest/human-work-tasks/${TASK_ID}/release`,
      body: { revision: 3 },
    });

    expect(reassigned).toEqual({ data: { uuid: TASK_ID, revision: 5 }, error: null, count: null, status: 200 });
    expect(sent(3)).toMatchObject({
      method: "POST",
      url: `${URL}/ingest/human-work-tasks/${TASK_ID}/reassign`,
      body: { revision: 4, subjectKind: "user", subjectId: USER_ID },
    });
  });

  it("previews send-back steps for a task from list or get", async () => {
    fetchMock
      .mockResolvedValueOnce(
        jsonResponse(200, {
          targetVersion: { workflowVersionId: VERSION_ID, versionNumber: 3 },
          totalRuns: 1,
          runs: [
            {
              workflowTraceId: TRACE_ID,
              humanWorkTaskId: TASK_ID,
              result: "canMove",
              sendBackSteps: [{ jobId: STEP_ID, name: "Check request" }],
            },
          ],
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse(200, {
          targetVersion: { workflowVersionId: VERSION_ID, versionNumber: 3 },
          totalRuns: 1,
          runs: [
            {
              workflowTraceId: TRACE_ID,
              humanWorkTaskId: TASK_ID,
              result: "stays",
              reason: "stepRanMoreThanOnce",
            },
          ],
        }),
      );
    const client = appClient();

    const movable = await client.tasks.sendBackSteps(summaryTask);
    const blocked = await client.tasks.sendBackSteps(detailTask);

    const expectedMovable: OaizTaskSendBackPreview = {
      canSendBack: true,
      steps: [{ jobId: STEP_ID, name: "Check request" }],
      workflowVersionId: VERSION_ID,
    };
    expect(movable).toEqual({ data: expectedMovable, error: null, count: null, status: 200 });
    expect(sent(0)).toMatchObject({
      method: "POST",
      url: `${URL}/ingest/workflows/${WORKFLOW_ID}/open-runs/move-preview`,
      body: { workflowTraceIds: [TRACE_ID], sendBack: true },
    });

    expect(blocked).toEqual({
      data: {
        canSendBack: false,
        reason: "stepRanMoreThanOnce",
        steps: [],
        workflowVersionId: VERSION_ID,
      },
      error: null,
      count: null,
      status: 200,
    });
  });

  it.each([
    ["task", { humanWorkTaskId: "7e570000-0000-4000-8000-000000000102" }],
    ["approval", { approvalId: "7e570000-0000-4000-8000-000000000103" }],
  ])("does not offer the steps of a later %s when the run left the given task", async (_kind, wait) => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(200, {
        targetVersion: { workflowVersionId: VERSION_ID, versionNumber: 3 },
        totalRuns: 1,
        runs: [
          {
            workflowTraceId: TRACE_ID,
            ...wait,
            result: "canMove",
            sendBackSteps: [{ jobId: STEP_ID, name: "Check request" }],
          },
        ],
      }),
    );
    const client = appClient();

    const preview = await client.tasks.sendBackSteps(summaryTask);

    expect(preview).toEqual({
      data: { canSendBack: false, reason: "changedSinceReview", steps: [], workflowVersionId: VERSION_ID },
      error: null,
      count: null,
      status: 200,
    });
  });

  it("sends a run back with a default random requestId or a caller-provided requestId and no client timeout", async () => {
    vi.spyOn(crypto, "randomUUID").mockReturnValue(GENERATED_REQUEST_ID);
    fetchMock
      .mockResolvedValueOnce(
        jsonResponse(200, {
          targetVersion: { workflowVersionId: VERSION_ID, versionNumber: 3 },
          runs: [{ workflowTraceId: TRACE_ID, result: "moved" }],
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse(200, {
          targetVersion: { workflowVersionId: VERSION_ID, versionNumber: 3 },
          runs: [{ workflowTraceId: TRACE_ID, result: "stayed", reason: "changedSinceReview" }],
        }),
      );
    const client = appClient();

    const withDefault = await client.tasks.sendBack(summaryTask, {
      step: STEP_ID,
      workflowVersionId: VERSION_ID,
    });
    const withExplicit = await client.tasks.sendBack(detailTask, {
      step: STEP_ID,
      workflowVersionId: VERSION_ID,
      requestId: REQUEST_ID,
    });

    expect(withDefault).toEqual({
      data: { workflowTraceId: TRACE_ID, result: "moved" },
      error: null,
      count: null,
      status: 200,
    });
    const first = sent(0);
    expect(first.method).toBe("POST");
    expect(first.url).toBe(`${URL}/ingest/workflows/${WORKFLOW_ID}/open-runs/move`);
    expect(first.body).toEqual({
      requestUuid: GENERATED_REQUEST_ID,
      targetWorkflowVersionId: VERSION_ID,
      targetJobId: STEP_ID,
      runs: [{ workflowTraceId: TRACE_ID, humanWorkTaskId: TASK_ID }],
    });
    expect(first.signal).toBeNull();

    expect(withExplicit).toEqual({
      data: { workflowTraceId: TRACE_ID, result: "stayed", reason: "changedSinceReview" },
      error: null,
      count: null,
      status: 200,
    });
    expect(sent(1).body).toEqual({
      requestUuid: REQUEST_ID,
      targetWorkflowVersionId: VERSION_ID,
      targetJobId: STEP_ID,
      runs: [{ workflowTraceId: TRACE_ID, humanWorkTaskId: TASK_ID }],
    });
    expect(sent(1).signal).toBeNull();
  });

  it.each<[string, (tasks: OaizTasks) => Promise<unknown>]>([
    ["list", (tasks) => tasks.list()],
    ["get", (tasks) => tasks.get(TASK_ID)],
    ["take", (tasks) => tasks.take(TASK_ID, { revision: 1 })],
    ["answer", (tasks) => tasks.answer(TASK_ID, { revision: 1, outcome: "Approved" })],
    ["release", (tasks) => tasks.release(TASK_ID, { revision: 1 })],
    ["reassign", (tasks) => tasks.reassign(TASK_ID, { revision: 1, subjectKind: "user", subjectId: USER_ID })],
    ["sendBackSteps", (tasks) => tasks.sendBackSteps(summaryTask)],
    ["sendBack", (tasks) => tasks.sendBack(summaryTask, { step: STEP_ID, workflowVersionId: VERSION_ID })],
  ])("%s returns an error answer and never throws on an HTTP refusal or a network error", async (_name, call) => {
    fetchMock
      .mockResolvedValueOnce(
        jsonResponse(409, {
          message: "Someone else took this task",
          slug: "human-work-task-taken",
          hints: ["Reload the task"],
        }),
      )
      .mockRejectedValueOnce(new TypeError("network down"));
    const { tasks } = appClient();

    const conflict = await call(tasks);
    const offline = await call(tasks);

    expect(conflict).toEqual({
      data: null,
      error: {
        message: "Someone else took this task",
        code: "human-work-task-taken",
        hints: ["Reload the task"],
      },
      count: null,
      status: 409,
    });
    expect(offline).toEqual({
      data: null,
      error: { message: "network down", code: "", hints: [] },
      count: null,
      status: 0,
    });
  });

  it("returns an error answer without sending a request when a task has no workflowId", async () => {
    const client = appClient();
    const withoutWorkflow = { ...summaryTask, workflowId: undefined };

    const preview = await client.tasks.sendBackSteps(withoutWorkflow);
    const moved = await client.tasks.sendBack(
      { uuid: TASK_ID, workflowId: "", workflowTraceId: TRACE_ID },
      { step: STEP_ID, workflowVersionId: VERSION_ID },
    );

    expect(preview.data).toBeNull();
    expect(preview.status).toBe(0);
    expect(preview.error).toMatchObject({ code: "workflow-uuid-required" });

    expect(moved.data).toBeNull();
    expect(moved.status).toBe(0);
    expect(moved.error).toMatchObject({ code: "workflow-uuid-required" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns an error answer when a send-back response omits the run entry", async () => {
    fetchMock
      .mockResolvedValueOnce(
        jsonResponse(200, {
          targetVersion: { workflowVersionId: VERSION_ID, versionNumber: 1 },
          totalRuns: 0,
          runs: [],
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse(200, {
          targetVersion: { workflowVersionId: VERSION_ID, versionNumber: 1 },
          runs: null,
        }),
      );
    const client = appClient();

    const preview = await client.tasks.sendBackSteps(summaryTask);
    const moved = await client.tasks.sendBack(summaryTask, {
      step: STEP_ID,
      workflowVersionId: VERSION_ID,
    });

    expect(preview).toMatchObject({ data: null, status: 0, error: { code: "" } });
    expect(moved).toMatchObject({ data: null, status: 0, error: { code: "" } });
  });
});
