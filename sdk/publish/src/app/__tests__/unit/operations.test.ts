import { describe, expect, it } from "vitest";

import { rawOperations } from "../../raw-request";
import { generatedOperations, sources } from "../operations";

describe("published operations", () => {
  const operations = generatedOperations();
  const byId = new Map([...operations.values()].map((operation) => [operation.id, operation]));

  it("sends each raw request with the method and path of its operation", () => {
    for (const [id, { method, path }] of Object.entries(rawOperations)) {
      expect({ id, method, path }).toEqual(byId.get(id));
    }
  });

  it("sends requests only through raw-request.ts and auth.ts, whose fetch the app client hands the generated client", () => {
    const transports = /\b(?:fetch|XMLHttpRequest|EventSource|WebSocket|sendBeacon|importScripts)\b/g;
    // The test mode is the Node dev server's, not the page's.
    const senders = [...sources()]
      .filter(([path, source]) => !path.startsWith("testmode/") && source.search(transports) >= 0)
      .map(([path]) => path);
    expect(senders.sort()).toEqual(["auth.ts", "client.ts", "raw-request.ts"]);
    // client.ts only passes auth.ts's fetch along; it calls none itself.
    expect(sources().get("client.ts")).not.toMatch(/\bfetch\s*\(/);
  });

  it("never sends an app token: no source reads or writes browser storage or sets Authorization for an app", () => {
    for (const [path, source] of sources()) {
      expect(source, path).not.toMatch(/\b(?:sessionStorage|localStorage|indexedDB|document\.cookie)\b/);
    }
    const auth = sources().get("auth.ts") ?? "";
    expect(auth).not.toMatch(/Bearer|access_token|refresh_token/);
  });
});
