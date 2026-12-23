import { beforeEach, expect, it, vi } from "vitest";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import { bothFilters, keyFilter, parseToolFilter } from "./toolsets";
import type { GatewayDeps } from "./types";

vi.mock("@/db/client", () => ({ db: {} }));
const { bodyOf, describeApi, operationName, runOperation } = await import("./api");
const { ToolCache } = await import("./listing");

let answer: () => Response | Promise<Response>;
let sent: string[];
/** Corsac, which lists one read and two writes, as the gateway reaches it. */
const deps = (more: Partial<GatewayDeps> = {}): GatewayDeps => ({
  identityId: "idn_bot",
  cache: new ToolCache(),
  reach: async () => ({ upstreams: [{ app: "corsac", prefix: "corsac", url: "https://corsac/api/suite/tools" }], skipped: [{ app: "fennec", prefix: "fennec", reason: "no_grant" }], admin: null }),
  mint: async () => ({ ok: true, token: "t" }),
  runWithoutAsking: async () => true,
  fetchImpl: (async (_url: string, init: { body: string }) => {
    const { method, params } = JSON.parse(init.body) as { method: string; params: { name: string } };
    if (method === "tools/list") {
      return Response.json({ result: { tools: [
        { name: "list_documents", title: "List documents", description: "Every document.", inputSchema: { type: "object", properties: { status: { type: "string" } } }, annotations: { readOnlyHint: true } },
        { name: "archive_document", inputSchema: { type: "object" } },
        { name: "send_document", inputSchema: { type: "object" } },
      ] } });
    }
    sent.push(params.name);
    return answer();
  }) as unknown as typeof fetch,
  waiting: { on: async () => true, keep: async () => ({ id: "hld_1", again: false }), list: async () => [], url: "https://admin/waiting" },
  ...more,
}) as unknown as GatewayDeps;
const said = (result: object) => () => Response.json({ result });
const run = async (name: string, d = deps()) => {
  const { response, mayHaveRun } = await runOperation(name, {}, d, { "x-kept": "1" });
  expect(response.headers.get("x-kept")).toBe("1");
  return { status: response.status, body: (await response.json()) as Record<string, unknown>, mayHaveRun };
};

beforeEach(() => {
  sent = [];
  answer = said({ content: [{ type: "text", text: '{"rows":[]}' }] });
});

it("names only an app's operation, never a folder's verb or another of the gateway's own tools", () => {
  expect(operationName("fennec", "list_deals")).toBe("fennec_list_deals");
  expect(operationName("foxden", "upload_file")).toBe("foxden_upload_file");
  for (const [app, op] of [["foxden", "shell"], ["foxden", "call"], ["nobody", "list_deals"], ["pampas", "files.forms.write"], ["fennec", "../x"], ["fennec", ""]] as const) expect(operationName(app, op), `${app}/${op}`).toBeNull();
});

it("answers a read as its JSON, however the app put it, and names a file by its id", async () => {
  expect(await run("corsac_list_documents")).toMatchObject({ status: 200, body: { rows: [] } });
  expect(bodyOf({ structuredContent: { a: 1 }, content: [{ type: "text", text: "{}" }] })).toEqual({ a: 1 });
  expect(bodyOf({ content: [{ type: "text", text: "Done." }] })).toEqual({ text: "Done." });
  expect(bodyOf({ content: [{ type: "text", text: '{"ok":true}' }, { type: "resource_link", uri: "foxden://files/sfl_1" }] })).toEqual({ ok: true, foxden_file_id: "sfl_1" });
});

it("sends nothing outside the company: it answers 202 and says where a person decides", async () => {
  expect(await run("corsac_send_document")).toMatchObject({ status: 202, body: { sent: false, waiting: true, id: "hld_1", decide_at: "https://admin/waiting" } });
  expect(sent).toEqual([]);
});

it("tells an operation that is not there from one the app refused, and from an app the agent may not use", async () => {
  answer = said({ isError: true, content: [{ type: "text", text: "It is already signed." }] });
  expect(await run("corsac_archive_document")).toMatchObject({ status: 422, body: { code: "refused_by_app", detail: "It is already signed." } });
  expect(await run("corsac_no_such_thing")).toMatchObject({ status: 404, body: { code: "no_such_operation" } });
  expect(await run("fennec_list_deals")).toMatchObject({ status: 403, body: { code: "no_grant" } });
  expect(await run("corsac_archive_document", deps({ enforce: async () => "tool_disabled" }))).toMatchObject({ status: 403, body: { code: "tool_disabled" } });
});

it("holds a key to the apps and the reading an Owner limited it to, however its address is narrowed", async () => {
  const limited = (onlyApps: AppId[] | null, readOnly = false) => deps({ filter: keyFilter({ onlyApps, readOnly }), files: {} as never });
  expect(await run("corsac_archive_document", limited(["fennec"]))).toMatchObject({ status: 403, body: { code: "app_not_on_key" } });
  expect(await run("corsac_archive_document", limited(null, true))).toMatchObject({ status: 403, body: { code: "read_only_key" } });
  expect(await run("corsac_send_document", limited(null, true))).toMatchObject({ status: 403, body: { code: "read_only_key" } });
  expect(await run("foxden_upload_file", limited(null, true))).toMatchObject({ status: 403, body: { code: "read_only_key" } });
  expect(sent).toEqual([]);
  expect(await run("corsac_list_documents", limited(["corsac"], true))).toMatchObject({ status: 200 });
  const doc = (await describeApi(limited(["corsac"], true), "https://admin", null)) as { paths: object };
  expect(Object.keys(doc.paths)).toEqual(["/corsac/list_documents", "/foxden/download_file"]);

  // Asked for more by its address, or by a job stored when the key could do more, it still gets only what both allow.
  const asked = parseToolFilter(new URLSearchParams("apps=corsac,fennec&toolset=fennec-sales"));
  const both = bothFilters(asked.ok ? asked.filter : null, keyFilter({ onlyApps: ["corsac"], readOnly: true }))!;
  expect([[...both.prefixes], both.readOnly, both.key]).toEqual([["corsac"], true, true]);
  expect([...bothFilters(keyFilter({ onlyApps: ["corsac"], readOnly: false }), keyFilter({ onlyApps: ["fennec"], readOnly: false }))!.prefixes]).toEqual([]);
  expect(keyFilter({ onlyApps: null, readOnly: false })).toBeNull();
});

it("says when a write may have been made, and only then", async () => {
  const lost = (code: string) => () => { throw Object.assign(new TypeError("fetch failed"), { cause: { code } }); };
  const cases: Array<[() => Response, number, string, boolean]> = [
    [() => { throw Object.assign(new Error(), { name: "TimeoutError" }); }, 504, "app_timeout", true],
    [() => new Response("", { status: 500 }), 502, "app_unavailable", true],
    [() => new Response("<html>"), 502, "app_unavailable", true],
    [lost("ECONNRESET"), 502, "app_unavailable", true],
    [lost("ECONNREFUSED"), 502, "app_unavailable", false],
    [() => new Response("", { status: 404 }), 502, "app_unavailable", false],
    [() => new Response("", { status: 429 }), 429, "app_rate_limited", false],
    [() => new Response("", { status: 401 }), 403, "app_refused_access", false],
  ];
  for (const [fails, status, code, maybe] of cases) {
    answer = fails;
    const got = await run("corsac_archive_document");
    expect(got, code).toMatchObject({ status, body: { code }, mayHaveRun: maybe });
    expect(got.body.may_have_run).toBe(maybe ? true : undefined);
  }
  // A read is only a read, once the app's list says so.
  answer = cases[0]![0];
  const known = deps();
  await describeApi(known, "https://admin", null);
  expect(await run("corsac_list_documents", known)).toMatchObject({ status: 504, mayHaveRun: false });
});

it("describes what this key reaches, one app or all, and names the app that did not answer", async () => {
  const doc = (await describeApi(deps(), "https://admin", "corsac")) as { paths: Record<string, { post: object }>; servers: object[]; info: object };
  expect(Object.keys(doc.paths)).toEqual(["/corsac/list_documents", "/corsac/archive_document", "/corsac/send_document"]);
  expect(doc.paths["/corsac/list_documents"]!.post).toMatchObject({ operationId: "corsac_list_documents", summary: "Corsac: List documents", requestBody: { content: { "application/json": { schema: { properties: { status: { type: "string" } } } } } } });
  expect(doc.servers).toEqual([{ url: "https://admin/api/v1" }]);
  const down = (await describeApi(deps({ fetchImpl: (async () => new Response("", { status: 500 })) as unknown as typeof fetch }), "https://admin", null)) as typeof doc;
  expect(Object.keys(down.paths)).toEqual(["/foxden/upload_file", "/foxden/download_file"]);
  expect(down.info).toMatchObject({ description: expect.stringContaining("Corsac") });
});
