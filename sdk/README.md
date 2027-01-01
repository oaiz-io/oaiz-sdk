# @oaiz/sdk

[![CI](https://github.com/oaiz-io/oaiz-sdk/actions/workflows/ci.yaml/badge.svg?branch=main)](https://github.com/oaiz-io/oaiz-sdk/actions/workflows/ci.yaml)

The TypeScript client for apps built on [OAIZ](https://oaiz.io). It reads and writes the rows of
an OAIZ database, runs your integrations and OAIZ's built-in tools, starts workflows, publishes
events, calls a model, creates embeddings, and chats with an OAIZ agent, in the browser as a
signed-in member of your organisation or on your server with an API key.

```sh
npm install @oaiz/sdk
```

## In the browser, in an OAIZ app

Give the client your app ID. It signs in a member of your organisation, and every request then runs
as that member, with their access. Where the IDs come from, and where sign-in returns, is under
[Setup](#setup).

```ts
// src/oaiz.ts
import { createClient } from "@oaiz/sdk";

export const oaiz = createClient({
  database: "<database id>",
  app: "<app id>",
});

export async function openTodos() {
  // Every request needs a signed-in member; without one OAIZ answers 401.
  const { data: session } = await oaiz.auth.getSession();
  if (session === null) {
    // The browser leaves for OAIZ here and comes back to this page, signed in.
    const { error } = await oaiz.auth.signIn();
    if (error) throw new Error(error.message);
    return [];
  }
  const { data, error } = await oaiz.from("todos").select("id, title").eq("done", false);
  if (error) throw new Error(error.message);
  return data;
}
```

```ts
// src/session.ts
import { oaiz } from "./oaiz";

export async function whoIsSignedIn() {
  const { data: session } = await oaiz.auth.getSession();
  if (session === null) return null;
  const { data: user } = await oaiz.auth.getUser();
  // user carries { id, name, email, emailVerified, avatarUrl, organisationRole, teams } when present in OAIZ.
  return user;
}

export async function listAppPeople() {
  // Returns { items: [{ id, name, avatarUrl }], hasMore, nextCursor } for verified people who can use the app.
  const { data, error } = await oaiz.listUsers();
  if (error) throw new Error(error.message);
  return data.items;
}

export async function signOut() {
  await oaiz.auth.signOut();
}
```

The client calls OAIZ at `/__oaiz/api` on the page's own origin. OAIZ runs the sign-in on the
app's host and keeps the session in `HttpOnly` cookies there, so no token reaches the page: the
client stores nothing in the browser and sends no `Authorization` header. The session lasts across
reloads and new tabs until the browser closes, and `signOut()` ends it in every tab of the app.

`user.teams` lists the member's teams as `{ id, name }`, and `user.organisationRole` is
`administrator`, `member` or `app_user`. Row rules read the same teams and role from
`oaiz_private.oaiz_teams()` and `oaiz_private.oaiz_organisation_role()`. To show a part of the app to
one group, such as managers, compare a team's `id`, which stays the same when the team is renamed:

```ts
// src/managers.ts
import type { OaizUser } from "@oaiz/sdk";

const MANAGERS_TEAM_ID = "<team id>";

export function isManager(user: OaizUser) {
  return user.teams?.some((team) => team.id === MANAGERS_TEAM_ID) ?? false;
}
```

Use `administrator` only for the people who administer OAIZ. Each member has one role, so a check for
`member` leaves administrators out. A hidden button protects nothing; put the same check in a row
rule. The role and teams give the app no extra access in OAIZ. After either changes, the client
renews the session on its next call, and `getUser()` answers the new ones without another sign-in. A
change to or from `app_user` signs the member out instead. A page that is already open keeps what it read
until it calls `getUser()` again; the app kit's `SessionGate` does so whenever the tab is shown.

## On the server, with an API key

Give the client an API key instead of an app ID. Keep the key on the server; never ship it to a
browser. This client has no `auth` and no `chat`; everything else on this page works with both.

```ts
// server/oaiz.ts
import { createClient } from "@oaiz/sdk";

export const oaiz = createClient({
  url: "https://api.oaiz.io",
  database: "<database id>",
  key: process.env.OAIZ_API_KEY ?? "",
});
```

## Query a database

```ts
// src/todos.ts
import { oaiz } from "./oaiz";

export async function addTodo(title: string) {
  return oaiz.from("todos").insert({ title, done: false }).select("id, title").single();
}

export async function finishTodo(id: string) {
  return oaiz.from("todos").update({ done: true }).eq("id", id);
}

export async function latestTodos() {
  return oaiz.from("todos").select("id, title, done").order("created_at", { ascending: false }).limit(20);
}
```

`upsert` and `delete` work the same way. A database view only reads.

`oaiz db types <database id> -o src/databases/<database id>.ts` writes a `Database` type for your
tables. Pass it as `createClient<Database>({ ... })` to check table names, columns and values as
you type.

`rpc` calls a function you created in the database with `create function`, with its arguments by
name. See [queries](https://oaiz.io/docs/databases/queries#rpc).

```ts
// src/functions.ts
import { oaiz } from "./oaiz";

export async function openCount() {
  const { data, error } = await oaiz.rpc("count_open_todos", { owner_id: "<member id>" });
  return error ? 0 : data;
}
```

Ask for `count` to get the number of matching rows:

```ts
// server/report.ts
import { oaiz } from "./oaiz.js";

export async function doneCount() {
  const { count, error } = await oaiz.from("todos").select("id", { count: "exact" }).eq("done", true);
  return error ? null : count;
}
```

### Read records of a definition

A definition is a named kind of record in your organisation, such as Ticket or Customer, that one
team keeps in its own database. `oaiz definitions list` prints their IDs. `oaiz.record(id)` reads
its records with `select` and the filters of a query, or with `getMany` for up to 100 keys. The app
reads only definitions shared with it, and only the records that the row rules show to the signed-in
member. A field that links to another definition gives you that record too, also when it is in
another database: name the field, then its columns.

```ts
// src/tickets.ts
import { oaiz } from "./oaiz";

const tickets = oaiz.record("<ticket definition id>");

export async function showTickets(ids: string[]) {
  // One entry for each id, in the same order, and null for a ticket the member cannot see.
  const { data, error, linkProblems } = await tickets.getMany(ids, "title, customer:customer_id(name)");
  if (error) throw new Error(error.message);
  // Without this check, a customer that could not be read looks like no customer.
  const problem = linkProblems?.customer;
  const noCustomer =
    problem === undefined ? "None" : problem === "failed" ? "Could not be read, try again" : "Unavailable";
  return data
    .filter((ticket) => ticket !== null)
    .map((ticket) => ({ title: ticket.title, customer: ticket.customer?.name ?? noCustomer }));
}

export async function ticketsOfCustomer(customerId: string) {
  const { data, error } = await tickets.select("id, title").eq("customer_id", customerId).order("id");
  if (error) throw new Error(error.message);
  return data;
}
```

`linkProblems` is there only when a link could not be read, and its value is then null in every
record. `unavailable` means that the app has no access to the linked definition, or that it is gone;
`failed` may work later; `duplicate` means that two of its records have the same key. A link gives
no access, so share the linked definition with the app too.

### Files on rows

Declare a file column as `photo oaiz_file` in a migration; for a list of files, use a child table
with one `oaiz_file` column per row (`oaiz_file[]` is refused). Upload a file (at most 30 MiB) with
`oaiz.files.upload(file)` (or `oaiz.database(id).files.upload(file)` when targeting another
database), then save `uploaded.id` or `{ id: uploaded.id }` on the row. Selecting the row returns
`{ id, name, contentType, size, readUrl }`: show images directly in `<img src={row.photo.readUrl}>`
(or wrap with the app kit's `useFileUrl` to refresh expired URLs and handle unavailable files),
refresh a URL with `files.get(id)`, and save a file in the browser with `files.download(row.photo)`.
Use `oaiz_private.oaiz_file_copy(id)` in SQL or an `rpc` function to put an existing file on a
second row. OAIZ deletes a file 14 days after its row lets it go and an unsaved upload after 24
hours. Never store base64 file data in rows or events, and keep `oaiz.files` (database rows)
separate from `oaiz.eventFiles` (run and event transfers). See
[database files](https://oaiz.io/docs/databases/files).

```ts
// src/photos.ts
import type { OaizFile } from "@oaiz/sdk";
import { oaiz } from "./oaiz";

export async function savePhoto(propertyId: string, file: File) {
  const uploaded = await oaiz.files.upload(file);
  if (uploaded.error) return uploaded;
  return oaiz
    .from("properties")
    .update({ photo: uploaded.data.id })
    .eq("id", propertyId)
    .select("id, photo")
    .single();
}

export async function refreshPhoto(photo: OaizFile) {
  return oaiz.files.get(photo.id);
}
```

## Use your integrations

Every integration you connect in OAIZ (Gmail, Slack, HubSpot, ...) is a set of tools. `tools.run`
runs one by `<integration id>:<action>`, with the action's arguments. Reads and writes are separate
switches: `executeIntegrationQuery` lets the call read from the provider and
`executeIntegrationCommand` lets it write. A switch that is off makes the call return the
provider's sample output instead, so a script cannot write by accident.

On the server, read the latest unread emails, have a model write a reply, and save it as a draft.
For a longer job, start a workflow instead (see [Run a workflow](#run-a-workflow)).

```ts
// server/inbox.ts
import { oaiz } from "./oaiz.js";

const gmail = "<gmail integration id>";

export async function unreadEmails() {
  const { data, error } = await oaiz.tools.run(`${gmail}:search_emails`, {
    arguments: { query: "is:unread newer_than:1d", limit: 5 },
    executeIntegrationQuery: true,
    executeIntegrationCommand: false,
  });
  if (error) throw new Error(error.message);
  return data.result?.emails;
}

export async function writeReply(email: unknown) {
  const { data, error } = await oaiz.llm.call({
    model: "openai/gpt-6-luna",
    system: "You answer customer email for Acme. Write only the reply, brief and concrete.",
    input: JSON.stringify(email),
  });
  if (error) throw new Error(error.message);
  return data.text;
}

export async function saveDraft(to: string, subject: string, body: string) {
  return oaiz.tools.run(`${gmail}:create_draft`, {
    arguments: { to: [to], subject, body },
    executeIntegrationQuery: true,
    executeIntegrationCommand: true,
  });
}
```

In the browser, give the agent the Gmail tools and let it read and draft itself. A tool with
`requireApproval` does not run until the member approves the call: the turn ends with a
`tool.approvalRequired` event, and `chat.approve` or `chat.decline`, with the same agent settings,
continues it. The app reaches only the integration actions shared with it (see [Setup](#setup)).

```ts
// src/inbox.ts
import { oaiz } from "./oaiz";

const gmail = "<gmail integration id>";
const agent = {
  systemPrompt: "You answer customer email for Acme. Be brief and concrete.",
  integrationTools: [
    { integrationUuid: gmail, actionType: "search_emails" },
    { integrationUuid: gmail, actionType: "create_draft", requireApproval: true },
  ],
};

// Returns the draft call that waits for the member, or null when the agent saved none.
export async function draftReplies() {
  let waiting: { sessionId: string; toolCallId: string } | null = null;
  for await (const { data: event, error } of oaiz.chat.send({ ...agent, content: "Draft replies to today's unread email." })) {
    if (error) throw new Error(error.message);
    if (event.type === "tool.approvalRequired") {
      waiting = { sessionId: event.sessionId ?? "", toolCallId: event.toolApprovalInfo?.toolCallId ?? "" };
    }
  }
  return waiting;
}

export async function decide(call: { sessionId: string; toolCallId: string }, approved: boolean) {
  const turn = approved ? oaiz.chat.approve({ ...agent, ...call }) : oaiz.chat.decline({ ...agent, ...call });
  for await (const { error } of turn) {
    if (error) throw new Error(error.message);
  }
}
```

Built-in OAIZ tools run the same way, by name. In the browser, a chat turn names them in
`nativeTools`, and `chat.tools()` lists the built-in tools and integration actions the app may use.

```ts
// server/places.ts
import { oaiz } from "./oaiz.js";

export async function coffeeNearby() {
  const { data, error } = await oaiz.tools.run("google_maps_search", {
    arguments: { query: "coffee near Stureplan, Stockholm", limit: 3 },
    executeIntegrationQuery: true,
    executeIntegrationCommand: false,
  });
  return error ? null : data.result;
}
```

## Run a workflow

`runs.start` takes a workflow ID and an event. The event's `properties` are the workflow's input.
Pass `job` to select a job explicitly. In the browser, the app starts only workflows shared with it.
Call `result()` for the last snapshot, or iterate the run handle first to read progress.

```ts
// server/runs.ts
import { oaiz } from "./oaiz.js";

export async function weeklyReport(week: number) {
  const run = oaiz.runs.start({
    workflow: "<workflow id>",
    event: { eventType: { provider: "reports", name: "report-requested" }, properties: { week } },
  });
  const { data, error } = await run.result();
  if (error) throw new Error(error.message);
  return { status: data.status, events: data.events };
}

export async function readRun(runId: string, publishEvents = true) {
  const { data, error } = await oaiz.runs.get(runId, { publishEvents });
  return error ? null : data.status;
}
```

The `root_start` frame carries the run ID as `actionExecutionLogUuid`. Save it and the latest
`after` cursor. `runs.follow(runId, { after })` reads on from that cursor without starting another
run. When reading by ID, pass the same `publishEvents` you used at start. It defaults to `true`.
`runs.list({ triggeringEventUuid })` lists the runs a published event started.

## Human work tasks

`tasks` is on an app client only. It works with the Human work tasks of the person signed in to the
app: their own tasks and their Teams' tasks, from workflows shared with the app at View or Edit. `list` takes
`view` (`mine`, `teams`, `all` or `done`), `workflowId`, `search`, `sort`, `pageSize` and `cursor`;
without `view` it lists all open tasks. `get` returns the task's `outcomes`, `answerFields` and
`permissions`. Pass `revision` with `take`, `answer`, `release` and `reassign`; a `409` means the task
changed and must be read again.

The keys of `answers` are the keys of `answerFields`; the example's task has one text field, `note`.
Check the values against each field's `type`, `enum` and `required` before you send them. When OAIZ
refuses the answer with `error.code` `human-work-answer-invalid`, show `error.message`; the error does
not name the field.
When `answer` fails with `error.code` `human-work-task-completion-unconfirmed`, OAIZ stored the answer:
read the task again and do not ask the person to answer again.

Reassign to a person with an ID from `listUsers()`. The person who reassigns and App users are refused.
Reassigning to a Team needs the Team's ID because no app call lists Teams.

```ts
// src/tasks.ts
import { oaiz } from "./oaiz";

export async function listTeamTasks(workflowId?: string) {
  const { data, error } = await oaiz.tasks.list({ view: "teams", workflowId });
  if (error) throw new Error(error.message);
  return data.items;
}

export async function takeAndAnswer(taskId: string, outcome: string, note: string) {
  const opened = await oaiz.tasks.get(taskId);
  if (opened.error) throw new Error(opened.error.message);

  let revision = opened.data.revision;
  if (opened.data.permissions.take) {
    const taken = await oaiz.tasks.take(taskId, { revision });
    if (taken.error) throw new Error(taken.error.message);
    revision = taken.data.revision;
  }

  const answered = await oaiz.tasks.answer(taskId, { revision, outcome, answers: { note } });
  if (answered.error) throw new Error(answered.error.message);
  return answered.data;
}
```

Only the person who holds a task can answer it or send its run back; `permissions.answer` is then
true. For anyone else `sendBackSteps` and `sendBack` answer `404`. `sendBackSteps(task)` returns the
earlier steps and `workflowVersionId` that `sendBack` needs, and `sendBack` closes the task and
restarts the run from the chosen step on the same version. When the run did not go back, `sendBack`
has no `error`: `data.result` is `stayed` and `data.reason` says why. Pass `requestId` to repeat a
send back safely.

```ts
// src/task-send-back.ts
import type { OaizTaskRef } from "@oaiz/sdk";
import { oaiz } from "./oaiz";

export async function sendRunBack(task: OaizTaskRef) {
  const preview = await oaiz.tasks.sendBackSteps(task);
  if (preview.error) throw new Error(preview.error.message);
  const previous = preview.data.steps[0];
  if (!preview.data.canSendBack || !previous) return null;

  const moved = await oaiz.tasks.sendBack(task, {
    step: previous.jobId,
    workflowVersionId: preview.data.workflowVersionId,
  });
  if (moved.error) throw new Error(moved.error.message);
  if (moved.data.result === "stayed") throw new Error(`The run stayed: ${moved.data.reason}`);
  return moved.data;
}
```

An app cannot decide approvals or move runs to a new workflow version, and service accounts cannot
perform task actions. See [Tasks](https://oaiz.io/docs/tasks).

## Send files to a run

Upload a file with `eventFiles.upload(file, { name, onProgress, signal })`, then pass
`files: [{ fileId }]` to `events.publish` or `runs.start`. Each upload gets its own file ID and
name. `runs.files(run)` lists the output files on a run snapshot, each paired with its
`executionUuid`, so you can read the bytes with `eventFiles.blob(ref)` or save the file in the
browser with `eventFiles.download(ref)` using the signed-in session.

```ts
// src/files.ts
import {
  FileNotAttachableError,
  FileNotAvailableError,
  FileTooLargeError,
  FileTypeNotAllowedError,
  TooManyFilesError,
} from "@oaiz/sdk";
import { oaiz } from "./oaiz";

export async function runWithFile(file: File, workflow: string) {
  const uploaded = await oaiz.eventFiles.upload(file);
  if (uploaded.error) {
    if (uploaded.error instanceof FileTooLargeError) return { error: "File exceeds 30 MiB." };
    if (uploaded.error instanceof FileTypeNotAllowedError) return { error: "File type not allowed." };
    return { error: uploaded.error.message };
  }

  const fileRefs = [{ fileId: uploaded.data.fileId }];
  const published = await oaiz.events.publish({
    eventType: { provider: "reports", name: "file-uploaded" },
    files: fileRefs,
  });
  if (published.error) {
    if (published.error instanceof TooManyFilesError) return { error: "Too many files." };
    if (published.error instanceof FileNotAttachableError) {
      return { error: `Cannot attach: ${published.error.fileIds.join(", ")}` };
    }
    return { error: published.error.message };
  }

  const run = oaiz.runs.start({
    workflow,
    event: { eventType: { provider: "reports", name: "report-requested" }, files: fileRefs },
  });
  const { data, error } = await run.result();
  if (error) return { error: error.message };

  const outputs = oaiz.runs.files(data);
  const first = outputs[0];
  if (first) {
    const content = await oaiz.eventFiles.blob(first);
    if (content.error instanceof FileNotAvailableError) return { error: "File is no longer available." };
    await oaiz.eventFiles.download(first);
  }
  return { outputs };
}
```

In an app, a member reads and attaches their own uploads from that same app without a parent. To
read or attach another member's or integration's file, pass a readable parent event
(`fileParentEventUuid` when attaching, `eventUuid` when reading) or execution
(`fileParentExecutionUuid` when attaching, `executionUuid` when reading). App callers receive
`FileNotAttachableError` (422 `file-not-attachable`, with `fileIds`) for unreachable attachments
and `FileNotAvailableError` (404 `file-not-found`) for unreadable reads, while key callers receive
400 `file-parent-required` or 404 `file-not-found`. Upload and count refusals resolve to
`FileTooLargeError` (413 `file-too-large`), `FileTypeNotAllowedError` (415
`file-type-not-allowed`) and `TooManyFilesError` (400 `too-many-files`).

Run files are kept for 90 days. Never store a run file ID on a database row; use an `oaiz_file`
column and `oaiz.files` for record files (see [Files on rows](#files-on-rows)). See
[run files](https://oaiz.io/docs/runs#files) for upload limits and accepted types.

## Publish an event

An event's type is a `provider` and a `name`, each made of letters, digits and hyphens. Name the
provider after your app and the name after what happened, both lowercase with hyphens, for example
`orders/order-created`. `storage`, `schedule`, `oaiz-internal` and integration providers such as
`gmail` are reserved. Workflows that listen for the type start on it.

A publish names its owner. An app publishes as itself. On your server, set `integrationUuid` to a
custom integration whose Edit the key's person or service account holds, or use a key the
integration created, which names it without the field. Any other publish is refused with
`event-owner-required`, and OAIZ never picks an integration from the type's name. The first
integration or app to publish a type owns it. An integration's publish into a type another owner
holds is refused with a 409, and an app needs Edit on such a type.

```ts
// server/events.ts
import { oaiz } from "./oaiz.js";

export async function orderCreated(orderId: string, total: number) {
  const { data, error } = await oaiz.events.publish({
    eventType: { provider: "orders", name: "order-created" },
    integrationUuid: "<integration id>",
    properties: { orderId, total },
  });
  if (error) throw new Error(error.message);
  return data.uuid;
}
```

## Call a model

`llm.call` asks a model for one answer to `input`, under an optional `system` instruction, and
returns the `text`, the `model` that answered and the `usage` in tokens. The call runs as the key's
or the signed-in member's organisation, within its budget, on a model the organisation permits in
both chat and workflows; a refusal is `error.code` `budget-exceeded` or `llm-model-not-permitted`.
An `input` longer than the model's context answers `llm-call-context-length`. The call waits up to
five minutes for the answer.

```ts
// server/summary.ts
import { oaiz } from "./oaiz.js";

export async function summarise(text: string) {
  const { data, error } = await oaiz.llm.call({
    model: "openai/gpt-6-luna",
    system: "Summarise the text in one sentence.",
    input: text,
  });
  if (error) throw new Error(error.message);
  return data.text;
}
```

## Create embeddings

`embeddings.create` turns each text into a vector, with `text-embedding-3-small` or
`text-embedding-3-large`; `dimensions` asks for shorter vectors. Vectors from different models, or
from one model at different dimensions, are not comparable, so store the model beside each vector.
`JSON.stringify(vector)` is the text a pgvector column takes.

```ts
// server/embeddings.ts
import { oaiz } from "./oaiz.js";

export async function saveArticle(title: string, text: string) {
  const { data, error } = await oaiz.embeddings.create({ model: "text-embedding-3-small", input: [text] });
  if (error) throw new Error(error.message);
  // data: { model, dimensions, embeddings, inputTokens }
  return oaiz.from("articles").insert({ title, model: data.model, embedding: JSON.stringify(data.embeddings[0]) });
}
```

## Chat with an agent

In the browser, as the signed-in member. `chat.send` streams the agent's answer as events.
`message.delta` events carry the text; `session.created` carries the ID of a new chat, which you
pass as `sessionId` to continue it.

```ts
// src/chat.ts
import { oaiz } from "./oaiz";

export async function ask(question: string, onText: (text: string) => void) {
  let answer = "";
  const turn = oaiz.chat.send({ content: question, systemPrompt: "You help the team plan their week." });
  for await (const { data: event, error } of turn) {
    if (error) throw new Error(error.message);
    if (event.type === "message.delta") {
      answer += event.delta?.content ?? "";
      onText(answer);
    }
  }
  return answer;
}
```

## Test mode: `@oaiz/sdk/test`

Test mode runs your app against local copies of your databases, with no network. You need an OAIZ
account once, to write each database's schema file and each definition's file. The `oaizTest` Vite
plugin serves sign-in, rows, records of definitions and database functions from
[PGlite](https://pglite.dev) while the dev server runs as `vite --mode oaiz-test`. It runs in Node
only.

```sh
npm install --save-dev vite @electric-sql/pglite @electric-sql/pglite-pgvector
```

```ts
// vite.config.ts
import { oaizTest } from "@oaiz/sdk/test";
import { defineConfig } from "vite";

export default defineConfig({ plugins: [oaizTest()] });
```

In any other mode the same plugin sends `/__oaiz/` to the OAIZ API, as described under
[Setup](#setup). The plugin reads your app's `tests/` folder:

- `tests/databases/<database id>.sql`, the database's schema. Write it with
  `oaiz db test-schema <database id> -o tests/databases/<database id>.sql`; a hand-written
  `create table` file does not work, because the file also sets up the roles test mode signs in
  with.
- `tests/databases/<database id>.seed.sql` (optional), SQL that inserts the starting rows.
- `tests/definitions/<definition id>.json`, a definition the app reads with `oaiz.record`. Write it
  with this command, which leaves out the names of databases, views and Owners. `-o` does not:

  ```sh
  oaiz definitions describe <id> --fields id,name,key,title,fields,relationships --json > tests/definitions/<id>.json
  ```

- `tests/definitions/<definition id>.seed.json` (optional), a JSON list of its records, each keyed
  by field name. A linked definition without its own file answers `unavailable`. A field whose type
  only the home database has, such as its own enum, is text: it sorts as text and takes any filter
  value.
- `tests/members.json`, the people who can sign in:

  ```json
  {
    "teams": [{ "id": "7e570000-0000-4000-8000-000000000101", "name": "Sales" }],
    "members": [
      {
        "id": "7e570000-0000-4000-8000-000000000001",
        "name": "Ada Lovelace",
        "email": "ada@example.test",
        "teams": ["7e570000-0000-4000-8000-000000000101"],
        "role": "administrator"
      }
    ],
    "grants": { "<database id>": "view" }
  }
  ```

  Only `members` is required. Member and team IDs are UUIDs, as in OAIZ. A member's `role` is
  `member` (the default), `administrator` or `app_user`, and its `teams` lists IDs from the top-level
  `teams`; both reach `auth.getUser()` and row rules as they do on OAIZ. Its optional `avatar` names a
  relative image file under `tests/` (`.png`, `.jpg`, `.jpeg`, `.webp`, or `.avif`) served at
  `/__oaiz/api/user/{id}/avatar` and exposed as `avatarUrl` on `auth.getSession()`,
  `auth.getUser()`, and `listUsers()`. `grants` sets the app's access per database; a database left
  out gets `edit`.

The plugin reads the folder on the first request, so after you change a file in `tests/`, restart
the dev server.

In test mode the client needs no change: the plugin answers `/__oaiz/auth` and `/__oaiz/api` on
the dev server with a local session cookie, and `signIn()` opens a local page where you pick a
member. Database row files (`files.upload`, `files.get`, `files.download`, `oaiz_file` cells with
session-bound `readUrl`, attach checks, `oaiz_private.oaiz_file_copy` and release) run against PGlite
and an in-memory object store with the 30 MiB size limit, without background image sizes or purge.
Run file uploads (`eventFiles.upload`), same-app own-file reads (`eventFiles.blob` and
`eventFiles.download`) and `events.publish` run in test mode with the 30 MiB size limit, 50-file
cap and same-app uploader checks, without file-type checking. Chat, tools, model calls, embeddings, workflow runs and tasks are not
supported there and answer `501` with `error.code` `test-mode-unsupported`.
File bucket `search`, `text` and `reindex` check each request and answer refusals as OAIZ does.
Test mode runs no text extraction or OCR, so objects stay `pending`, `search` returns no hits, `text` returns
no units and `reindex` counts the objects it selects as reindexed and none as skipped.
Record reads answer as OAIZ does, except that test mode applies no row rules to them: every member
reads every record of a definition's file. It also never answers the link problem `failed`, so handle
that in your app without a test-mode case.
When a file in `tests/` does not load, the request answers `500` with `error.code`
`test-mode-setup` and the reason in `error.message`, and the dev server prints the reason.

## Setup

Each ID comes from the `oaiz` command-line tool or the OAIZ web app.

1. **An OAIZ account.** Install the CLI ([install](https://oaiz.io/docs/cli#install)) and sign in
   with `oaiz login` ([authentication](https://oaiz.io/docs/cli#authentication)).
2. **A database ID.** `oaiz db create --name todos` creates a database and prints its ID. See
   [databases](https://oaiz.io/docs/databases) for tables and migrations.
3. **An app ID**, for code that runs in the browser. `oaiz app create "Todos"` creates the app
   and prints its ID; the CLI saves the ID as `appId` in `.oaiz/app.json`. Give the app access
   to the database with
   `oaiz db access grant <database id> --subject-kind app --subject-id <app id> --capability edit`
   (or `view` for read only).
4. **An API key**, for code that runs on your server only. Create one in the OAIZ web app under
   Settings → API → API keys ([API keys](https://oaiz.io/docs/api-keys#create)).

**What the app reaches.** In the browser, the app reaches only what you share with it, and the
member only what they may use:

- definitions: `oaiz definitions access grant <definition id> --subject-kind app --subject-id <app id> --capability view`;
- integration actions:
  `oaiz integration access grant <integration id> --subject-kind app --subject-id <app id> --capability edit --tool-scope selected --action-types search_emails,create_draft`;
- workflows: `oaiz workflow access grant <workflow id> --subject-kind app --subject-id <app id> --capability view`;
- built-in tools: `oaiz app tools set <app id> --body '{"tools":["google_maps_search"]}'`.

**Where sign-in returns.** `signIn()` sends the browser to OAIZ's sign-in on the page's own host,
and OAIZ sends it back to the same page, signed in. That page must be served from one of these
addresses:

- the app's published address; the member needs view access to the app;
- a draft's preview, or your local development server with the `oaizTest` Vite plugin, which
  sends `/__oaiz/` to the OAIZ API (`oaizTest({ api })`); the member needs edit access to the
  app. On your local development server, OAIZ asks them to approve every sign-in. The plugin
  sends the API's own host and forwards your server's host, so it works against
  `https://api.oaiz.io` and against a local OAIZ.

## Errors never throw

Every call resolves to `{ data, error, count, status }`. On success `error` is `null`. On failure
`data` is `null` and `error` is `{ message, code, hints }`: `code` names the reason in a stable
form such as `auth-signed-out`, so compare `error.code` rather than `message`. File refusals
resolve with a typed `OaizFileError` instance as `error` (`FileTooLargeError`,
`FileTypeNotAllowedError`, `TooManyFilesError`, `FileNotAttachableError` or
`FileNotAvailableError`), never throwing. `status` is the HTTP
status, or `0` when no answer arrived (offline, aborted). Auth calls resolve to `{ data, error }`
the same way. Streams (`chat.send`, `runs.start`) yield the same shape for each event. Only
`createClient` throws, when it gets both `key` and `app` or neither, or `app` with a `url`.

## Runtime support

Releases are tested on Node.js 26 and TypeScript 7.0. The package is ESM only.

**Tests**: every push to `main` and every pull request in the
[source repository](https://github.com/oaiz-io/oaiz-sdk) runs the unit and type tests, and
compiles every TypeScript example in this README, in
[CI](https://github.com/oaiz-io/oaiz-sdk/actions/workflows/ci.yaml). A release is published only
when the same tests pass.

- **Browsers**: current evergreen browsers, on a page served over HTTPS or from your own machine
  while you develop, which browsers treat as a secure context. The app client needs `fetch`,
  `crypto.randomUUID`, cookies and streams. Voice chat (`chat.voice`) also needs `RTCPeerConnection`,
  `getUserMedia` and `AudioContext`.
- **Node.js** 22.12 or newer (`engines`).
- **Not tested**: Bun, Deno and edge runtimes. They may work, but no release checks them.

## Stability and changes

The package is versioned `0.x`: any release can change or remove part of the API, so pin the exact
version you test with (`npm install --save-exact @oaiz/sdk`). Each release is one commit and one
tag in the [source repository](https://github.com/oaiz-io/oaiz-sdk); compare two `sdk-v*` tags to
see what changed.

Report a bug at [github.com/oaiz-io/oaiz-sdk/issues](https://github.com/oaiz-io/oaiz-sdk/issues).
Report a vulnerability by email to security@oaiz.io, as
[SECURITY.md](https://github.com/oaiz-io/oaiz-sdk/blob/main/SECURITY.md) describes, not in a public
issue.

## Source and provenance

The source is in the `sdk/` folder of [oaiz-io/oaiz-sdk](https://github.com/oaiz-io/oaiz-sdk).
Each release is published from there by the repository's publish workflow, with npm provenance;
run `npm audit signatures` in a project that installs the package to verify its signatures.

## Licence

MIT
