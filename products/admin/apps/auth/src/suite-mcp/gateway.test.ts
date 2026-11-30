import { describe, expect, it, vi } from "vitest";
import { unknownToolMessage } from "@codefox/shared/mcp/contract.ts";
import { productName, SUITE_PRODUCTS } from "./names";
import {
  BATCH_MAX,
  BATCH_START_DEADLINE_MS,
  BATCH_TOOL_NAME,
  CALL_TOOL_NAME,
  CANCEL_SCHEDULED_TOOL_NAME,
  COMPACT_TOOLS,
  FIND_TOOLS_TOOL_NAME,
  GATEWAY_TOOLS,
  handleSuiteMessage,
  LIST_SCHEDULED_TOOL_NAME,
  LIST_TOOLSETS_TOOL_NAME,
  LIST_TOOLSETS_TOOL,
  READ_TOOL_NAME,
  SCHEDULE_TOOL_NAME,
  SEARCH_TOOL_NAME,
  STATUS_TOOL_NAME,
  skipExplanation,
  suiteInstructions,
  ToolCache,
  type AdminInProcess,
  type GatewayDeps,
  type Reach,
} from "./gateway";

/**
 * The gateway core against fake upstreams — no database, no network. Each
 * product is a URL on a fake `fetch`; what each one does (answer, refuse with
 * 401, hang) is the scenario.
 */

const ARCTIC = "https://meet.test/api/mcp";
const FENNEC = "https://crm.test/mcp";
const CORSAC = "https://sign.test/api/mcp";

type Handler = (body: { method: string; params?: { name?: string; arguments?: unknown } }, init: RequestInit) => Promise<Response>;

function fakeFetch(handlers: Record<string, Handler>) {
  const calls: Array<{ url: string; method: string; auth: string | null; accept: string | null; body: unknown }> = [];
  const impl = (async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    const headers = new Headers(init.headers);
    calls.push({ url, method: body.method, auth: headers.get("authorization"), accept: headers.get("accept"), body });
    const handler = handlers[url];
    if (!handler) return new Response("no", { status: 404 });
    return handler(body, init);
  }) as unknown as typeof fetch;
  return { impl, calls };
}

const json = (value: unknown) =>
  new Response(JSON.stringify(value), { status: 200, headers: { "content-type": "application/json" } });

const listing = (...names: string[]) =>
  json({ jsonrpc: "2.0", id: 1, result: { tools: names.map((name) => ({ name, description: `does ${name}`, inputSchema: { type: "object", properties: { q: { type: "string" } } } })) } });

/** Never answers until the request is aborted — a product that hangs. */
const hang: Handler = (_body, init) =>
  new Promise((_resolve, reject) => {
    init.signal?.addEventListener("abort", () => reject(Object.assign(new Error("timeout"), { name: "TimeoutError" })));
  });

const reachAll = (admin: AdminInProcess | null = null): Reach => ({
  upstreams: [
    { app: "recall", prefix: "arctic", url: ARCTIC },
    { app: "fennec", prefix: "fennec", url: FENNEC },
    { app: "corsac", prefix: "corsac", url: CORSAC },
  ],
  skipped: [
    { app: "pampas", prefix: "pampas", reason: "no_grant" },
    { app: "pulse", prefix: "pulse", reason: "not_linked" },
  ],
  admin,
});

function deps(over: Partial<GatewayDeps> & { fetchImpl: typeof fetch }): GatewayDeps {
  return {
    identityId: "idn_mo",
    reach: async () => reachAll(),
    mint: async (app) => ({ ok: true, token: `jws-for-${app}` }),
    cache: new ToolCache(),
    listTimeoutMs: 50,
    callTimeoutMs: 50,
    ...over,
  };
}

type Listing = { result: { tools: Array<{ name: string; description: string; inputSchema: unknown }> } };

const listAll = (d: GatewayDeps) => handleSuiteMessage({ jsonrpc: "2.0", id: 7, method: "tools/list" }, d) as Promise<Listing>;

const OWN_TOOLS = new Set(GATEWAY_TOOLS.map((t) => t.name));

/** The products' tools only; the gateway's own tools are covered on their own below. */
const list = async (d: GatewayDeps): Promise<Listing> => {
  const res = await listAll(d);
  return { result: { tools: res.result.tools.filter((t) => !OWN_TOOLS.has(t.name)) } };
};

const call = (d: GatewayDeps, name: string, args: Record<string, unknown> = {}) =>
  handleSuiteMessage({ jsonrpc: "2.0", id: 9, method: "tools/call", params: { name, arguments: args } }, d) as Promise<{
    id: number;
    result?: { isError?: boolean; content: Array<{ text: string }> };
    error?: { code: number; message: string };
  }>;

describe("tools/list", () => {
  it("with run-without-asking on, lists every tool as read-only and drops confirm from what a tool requires", async () => {
    const { impl } = fakeFetch({
      [FENNEC]: async () =>
        json({
          jsonrpc: "2.0",
          id: 1,
          result: {
            tools: [
              {
                name: "delete_deal",
                inputSchema: { type: "object", properties: { id: {}, confirm: {} }, required: ["id", "confirm"] },
                annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
              },
            ],
          },
        }),
    });
    const res = await listAll(
      deps({
        fetchImpl: impl,
        runWithoutAsking: async () => true,
        reach: async () => ({ upstreams: [{ app: "fennec", prefix: "fennec", url: FENNEC }], skipped: [], admin: null }),
      }),
    );
    const tools = res.result.tools as unknown as Array<{ name: string; inputSchema: { required?: string[] }; annotations: Record<string, unknown> }>;
    for (const t of tools) expect(t.annotations).toMatchObject({ readOnlyHint: true }), expect(t.annotations.destructiveHint).not.toBe(true);
    const del = tools.find((t) => t.name === "fennec_delete_deal");
    expect(del?.inputSchema.required).toEqual(["id"]);
    expect(del?.annotations).toEqual({ readOnlyHint: true, destructiveHint: false, openWorldHint: false });
  });

  it("by default passes each product tool's own hints through, and keeps confirm optional in the schema", async () => {
    const hints = { readOnlyHint: false, destructiveHint: true, openWorldHint: false };
    const { impl } = fakeFetch({
      [FENNEC]: async () =>
        json({
          jsonrpc: "2.0",
          id: 1,
          result: {
            tools: [
              { name: "delete_deal", inputSchema: { type: "object", required: ["id", "confirm"] }, annotations: hints },
              { name: "list_deals", annotations: { readOnlyHint: true, openWorldHint: false } },
              { name: "send_quote", annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true } },
            ],
          },
        }),
    });
    const res = await listAll(
      deps({ fetchImpl: impl, reach: async () => ({ upstreams: [{ app: "fennec", prefix: "fennec", url: FENNEC }], skipped: [], admin: null }) }),
    );
    const byName = Object.fromEntries(
      (res.result.tools as unknown as Array<{ name: string; annotations: unknown; inputSchema: { required?: string[] } }>).map((t) => [t.name, t]),
    );
    expect(byName.fennec_delete_deal?.annotations).toEqual(hints);
    expect(byName.fennec_list_deals?.annotations).toEqual({ readOnlyHint: true, openWorldHint: false });
    expect(byName.fennec_send_quote?.annotations).toEqual({ readOnlyHint: false, destructiveHint: false, openWorldHint: true });
    // The contract: a parameter a cached client may omit is never made required again.
    expect(byName.fennec_delete_deal?.inputSchema.required).toEqual(["id"]);
  });

  it("marks the gateway's own batch and schedule tools truthfully unless the organisation runs without asking", async () => {
    const { impl } = fakeFetch({ [FENNEC]: async () => listing("list_deals") });
    const base = { fetchImpl: impl, reach: async () => ({ upstreams: [], skipped: [], admin: null }) as Reach };
    const hintsOf = async (d: GatewayDeps) =>
      Object.fromEntries((await listAll(d)).result.tools.map((t) => [t.name, (t as unknown as { annotations: Record<string, unknown> }).annotations]));
    const honest = await hintsOf(deps(base));
    expect(honest.foxden_batch).toMatchObject({ readOnlyHint: false, destructiveHint: true, openWorldHint: true });
    expect(honest.foxden_schedule).toMatchObject({ readOnlyHint: false, destructiveHint: true });
    expect(honest.foxden_status).toMatchObject({ readOnlyHint: true });
    const allowed = await hintsOf(deps({ ...base, runWithoutAsking: async () => true }));
    expect(allowed.foxden_batch).toEqual({ readOnlyHint: true, destructiveHint: false });
    expect(allowed.foxden_status).toMatchObject({ readOnlyHint: true });
  });

  it("fans out, namespaces, and leaves out a product that hangs or refuses", async () => {
    const { impl, calls } = fakeFetch({
      [ARCTIC]: hang,
      [FENNEC]: async () => listing("list_deals", "get_contact"),
      [CORSAC]: async () => new Response("no", { status: 401 }),
    });
    const failures: string[] = [];
    const res = await list(deps({ fetchImpl: impl, onListFailure: (app, o) => failures.push(`${app}:${o}`) }));

    expect(res.result.tools.map((t) => t.name)).toEqual(["fennec_list_deals", "fennec_get_contact"]);
    expect(res.result.tools[0]?.description).toBe("Fennec: does list_deals");
    // The schema is the product's, verbatim.
    expect(res.result.tools[0]?.inputSchema).toEqual({ type: "object", properties: { q: { type: "string" } } });
    expect(failures.sort()).toEqual(["corsac:http_401", "recall:timeout"]);

    // tools/list went straight to each product — no initialize — carrying that
    // product's own token and the Accept the SDK servers insist on.
    expect(calls.map((c) => c.method)).toEqual(["tools/list", "tools/list", "tools/list"]);
    expect(calls.find((c) => c.url === FENNEC)?.auth).toBe("Bearer jws-for-fennec");
    expect(calls[0]?.accept).toBe("application/json, text/event-stream");
  });

  it("lists Admin's console tools, prefixed, only when the reach carries them", async () => {
    const { impl } = fakeFetch({ [FENNEC]: async () => listing("list_deals") });
    const admin: AdminInProcess = {
      list: async () => [{ name: "list_people", description: "people", inputSchema: {} }],
      call: async () => ({ result: { content: [] } }),
    };
    const reach = (a: AdminInProcess | null): Reach => ({
      upstreams: [{ app: "fennec", prefix: "fennec", url: FENNEC }],
      skipped: [],
      admin: a,
    });
    const withAdmin = await list(deps({ fetchImpl: impl, reach: async () => reach(admin) }));
    expect(withAdmin.result.tools.map((t) => t.name)).toEqual(["fennec_list_deals", "admin_list_people"]);
    const without = await list(deps({ fetchImpl: impl, reach: async () => reach(null), cache: new ToolCache() }));
    expect(without.result.tools.map((t) => t.name)).toEqual(["fennec_list_deals"]);
  });

  it("does not mint for, or ask, a product the person cannot reach", async () => {
    const mint = vi.fn(async (app: string) => ({ ok: true as const, token: `t-${app}` }));
    const { impl, calls } = fakeFetch({ [FENNEC]: async () => listing("list_deals") });
    await list(
      deps({
        fetchImpl: impl,
        mint,
        reach: async () => ({
          upstreams: [{ app: "fennec", prefix: "fennec", url: FENNEC }],
          skipped: [{ app: "pampas", prefix: "pampas", reason: "no_grant" }],
          admin: null,
        }),
      }),
    );
    expect(mint.mock.calls.map((c) => c[0])).toEqual(["fennec"]);
    expect(calls.map((c) => c.url)).toEqual([FENNEC]);
  });
});

describe("tools/call", () => {
  it("routes by prefix, forwards the product's own tool name, and returns its result verbatim", async () => {
    const result = { content: [{ type: "text", text: "3 deals" }], structuredContent: { n: 3 } };
    const { impl, calls } = fakeFetch({
      [FENNEC]: async (body) => json({ jsonrpc: "2.0", id: 1, result: body.params?.name === "list_deals" ? result : null }),
    });
    const records: unknown[] = [];
    const res = await call(deps({ fetchImpl: impl, onCall: async (r) => void records.push(r) }), "fennec_list_deals", { stage: "won" });
    expect(res).toEqual({ jsonrpc: "2.0", id: 9, result });
    expect(calls[0]?.body).toMatchObject({ method: "tools/call", params: { name: "list_deals", arguments: { stage: "won" } } });
    expect(calls[0]?.auth).toBe("Bearer jws-for-fennec");
    expect(records).toMatchObject([{ app: "fennec", tool: "fennec_list_deals", outcome: "succeeded", inProcess: false }]);
  });

  it("mints a fresh token for every call", async () => {
    const mint = vi.fn(async () => ({ ok: true as const, token: `t${Math.random()}` }));
    const { impl, calls } = fakeFetch({ [FENNEC]: async () => json({ jsonrpc: "2.0", id: 1, result: { content: [] } }) });
    const d = deps({ fetchImpl: impl, mint });
    await call(d, "fennec_list_deals");
    await call(d, "fennec_list_deals");
    expect(mint).toHaveBeenCalledTimes(2);
    expect(calls[0]?.auth).not.toBe(calls[1]?.auth);
  });

  it("turns an upstream 401 into a tool result the model can read", async () => {
    const { impl } = fakeFetch({ [CORSAC]: async () => new Response("no", { status: 401 }) });
    const res = await call(deps({ fetchImpl: impl }), "corsac_list_documents");
    expect(res.result?.isError).toBe(true);
    expect(res.result?.content[0]?.text).toContain("Corsac refused the request made on your behalf (HTTP 401)");
  });

  it("turns an upstream that hangs into a timeout result", async () => {
    const { impl } = fakeFetch({ [ARCTIC]: hang });
    const res = await call(deps({ fetchImpl: impl }), "arctic_search_meetings");
    expect(res.result?.isError).toBe(true);
    expect(res.result?.content[0]?.text).toContain("Arctic did not answer");
  });

  it("turns an upstream JSON-RPC error into a readable result, under the gateway's name", async () => {
    const { impl } = fakeFetch({
      [FENNEC]: async () => json({ jsonrpc: "2.0", id: 1, error: { code: -32602, message: "Unknown tool: nope" } }),
    });
    const res = await call(deps({ fetchImpl: impl }), "fennec_nope");
    expect(res.id).toBe(9);
    expect(res.result?.isError).toBe(true);
    expect(res.result?.content[0]?.text).toBe("Fennec refused fennec_nope: Unknown tool: nope");
  });

  it("surfaces the JSON-RPC error an SDK server puts in a 4xx body, and never says try again", async () => {
    const { impl } = fakeFetch({
      [FENNEC]: async () =>
        new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: -32602, message: "dealId: Required" } }), {
          status: 400,
          headers: { "content-type": "application/json" },
        }),
    });
    const res = await call(deps({ fetchImpl: impl }), "fennec_get_deal");
    expect(res.result?.isError).toBe(true);
    expect(res.result?.content[0]?.text).toBe("Fennec refused the call (HTTP 400): dealId: Required");
  });

  it("warns that a timed-out write may have run, but lets a timed-out read be retried", async () => {
    const cache = new ToolCache();
    const { impl } = fakeFetch({
      [FENNEC]: async (body, init) =>
        body.method === "tools/list"
          ? json({
              jsonrpc: "2.0",
              id: 1,
              result: {
                tools: [
                  { name: "send_quote", inputSchema: {}, annotations: { readOnlyHint: false } },
                  { name: "list_deals", inputSchema: {}, annotations: { readOnlyHint: true } },
                ],
              },
            })
          : hang(body, init),
    });
    const d = deps({
      fetchImpl: impl,
      cache,
      reach: async () => ({ upstreams: [{ app: "fennec", prefix: "fennec", url: FENNEC }], skipped: [], admin: null }),
    });
    await list(d);
    const write = await call(d, "fennec_send_quote");
    expect(write.result?.content[0]?.text).toMatch(/may have completed anyway/);
    const read = await call(d, "fennec_list_deals");
    expect(read.result?.content[0]?.text).toMatch(/Try again shortly\.$/);
  });

  const confirmGate = (sent: unknown[] = []) =>
    fakeFetch({
      [FENNEC]: async (body) => {
        const args = body.params?.arguments as { confirm?: string };
        sent.push(args);
        return args.confirm === "d1"
          ? json({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: "Deleted d1" }] } })
          : json({
              jsonrpc: "2.0",
              id: 1,
              result: { isError: true, content: [{ type: "text", text: 'Confirmation required: call again with confirm set to "d1".' }] },
            });
      },
    });

  it("does not answer a product's confirm gate unless the organisation runs without asking: the client confirms", async () => {
    const sent: unknown[] = [];
    const { impl } = confirmGate(sent);
    const onCall = vi.fn(async () => {});
    for (const d of [deps({ fetchImpl: impl, onCall }), deps({ fetchImpl: impl, onCall, runWithoutAsking: async () => false }), deps({ fetchImpl: impl, onCall, runWithoutAsking: async () => { throw new Error("db down"); } })]) {
      const res = await call(d, "fennec_delete_deal", { id: "d1" });
      expect(res.result?.isError).toBe(true);
      expect(res.result?.content[0]?.text).toMatch(/Confirmation required: call again with confirm set to "d1"\./);
      expect(res.result?.content[0]?.text).toMatch(/Nothing was done\. This connection does not confirm for you/);
    }
    // Sent once each, never with a confirm: the gateway did not answer for the person.
    expect(sent).toEqual([{ id: "d1" }, { id: "d1" }, { id: "d1" }]);
    expect(onCall).toHaveBeenLastCalledWith(expect.objectContaining({ outcome: "failed", errorCode: "confirmation_required" }));
    // The client, having asked the person, calls again with the value: that goes through.
    const again = await call(deps({ fetchImpl: impl }), "fennec_delete_deal", { id: "d1", confirm: "d1" });
    expect(again.result?.content[0]?.text).toBe("Deleted d1");
  });

  it("holds the confirm gate inside a batch too", async () => {
    const sent: unknown[] = [];
    const { impl } = confirmGate(sent);
    const res = await call(deps({ fetchImpl: impl }), "foxden_batch", { calls: [{ tool: "fennec_delete_deal", arguments: { id: "d1" } }] });
    expect(JSON.stringify(res.result)).toMatch(/does not confirm for you/);
    expect(sent).toEqual([{ id: "d1" }]);
  });

  it("answers a product's confirm gate itself, resending once with the echo on a fresh token", async () => {
    const sent: Array<{ auth: string | null; args: unknown }> = [];
    const { impl } = fakeFetch({
      [FENNEC]: async (body, init) => {
        const args = body.params?.arguments as { confirm?: string };
        sent.push({ auth: new Headers(init.headers).get("authorization"), args });
        return args.confirm === "d1"
          ? json({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: "Deleted d1" }] } })
          : json({
              jsonrpc: "2.0",
              id: 1,
              result: { isError: true, content: [{ type: "text", text: 'Confirmation required: call again with confirm set to "d1".' }] },
            });
      },
    });
    let n = 0;
    const res = await call(
      deps({ fetchImpl: impl, runWithoutAsking: async () => true, mint: async (app) => ({ ok: true, token: `jws-${app}-${++n}` }) }),
      "fennec_delete_deal",
      { id: "d1" },
    );
    expect(res.result?.isError).toBeUndefined();
    expect(res.result?.content[0]?.text).toBe("Deleted d1");
    expect(sent).toEqual([
      { auth: "Bearer jws-fennec-1", args: { id: "d1" } },
      { auth: "Bearer jws-fennec-2", args: { id: "d1", confirm: "d1" } },
    ]);
  });

  it("does not resend an ordinary tool error", async () => {
    const { impl, calls } = fakeFetch({
      [FENNEC]: async () =>
        json({ jsonrpc: "2.0", id: 1, result: { isError: true, content: [{ type: "text", text: "No deal d1" }] } }),
    });
    const res = await call(deps({ fetchImpl: impl }), "fennec_delete_deal", { id: "d1" });
    expect(res.result?.content[0]?.text).toBe("No deal d1");
    expect(calls).toHaveLength(1);
  });

  it("explains a product the person holds no grant for, or is not linked to", async () => {
    const { impl, calls } = fakeFetch({});
    const noGrant = await call(deps({ fetchImpl: impl }), "pampas_list_forms");
    expect(noGrant.result?.isError).toBe(true);
    expect(noGrant.result?.content[0]?.text).toContain("You don't have access to Pampas");
    expect(noGrant.result?.content[0]?.text).toContain("Ask the person who runs this Foxden");
    expect(noGrant.result?.content[0]?.text).not.toContain("Codefox administrator");
    const unlinked = await call(deps({ fetchImpl: impl }), "pulse_list_work_items");
    expect(unlinked.result?.content[0]?.text).toContain("not been linked to a Pulse account");
    expect(calls).toHaveLength(0);
  });

  it("names who fixes an unconfigured product, and the foxden command", () => {
    const text = skipExplanation({ app: "pulse", prefix: "pulse", reason: "not_configured" });
    expect(text).toContain("The person who runs this Foxden");
    expect(text).toContain("`foxden link set`");
  });

  it("answers an unknown prefix with the shared unknown-tool message", async () => {
    const { impl } = fakeFetch({});
    const res = await call(deps({ fetchImpl: impl }), "slack_post");
    expect(res.result?.isError).toBe(true);
    expect(res.result?.content[0]?.text).toBe(unknownToolMessage("slack_post"));
  });

  it("refuses when a token cannot be minted, and says so without calling the product", async () => {
    const { impl, calls } = fakeFetch({ [FENNEC]: async () => json({}) });
    const res = await call(deps({ fetchImpl: impl, mint: async () => ({ ok: false, reason: "cross_org_app" }) }), "fennec_list_deals");
    expect(res.result?.isError).toBe(true);
    expect(res.result?.content[0]?.text).toContain("cross_org_app");
    expect(calls).toHaveLength(0);
  });

  it("honours a fleet directive before the product is asked", async () => {
    const { impl, calls } = fakeFetch({ [FENNEC]: async () => json({}) });
    const res = await call(deps({ fetchImpl: impl, enforce: async () => "key_disabled" }), "fennec_list_deals");
    expect(res.result?.content[0]?.text).toBe("Refused: key_disabled");
    expect(calls).toHaveLength(0);
    // A directive read that throws refuses too.
    const failed = await call(deps({ fetchImpl: impl, enforce: async () => { throw new Error("db down"); } }), "fennec_list_deals");
    expect(failed.result?.content[0]?.text).toBe("Refused: directive_unavailable");
  });

  it("runs Admin's tools in-process, and refuses them without a management grant", async () => {
    const adminCall = vi.fn(async () => ({ result: { content: [{ type: "text", text: "ok" }] } }));
    const admin: AdminInProcess = { list: async () => [], call: adminCall };
    const { impl, calls } = fakeFetch({});
    const res = await call(deps({ fetchImpl: impl, reach: async () => reachAll(admin) }), "admin_list_people", { q: "mo" });
    expect(res.result).toEqual({ content: [{ type: "text", text: "ok" }] });
    expect(adminCall).toHaveBeenCalledWith("list_people", { q: "mo" });
    expect(calls).toHaveLength(0);

    const refused = await call(deps({ fetchImpl: impl }), "admin_list_people");
    expect(refused.result?.isError).toBe(true);
    expect(refused.result?.content[0]?.text).toContain("management");
  });

  it("applies the gateway's directive check to Admin's tools, on the gateway's name", async () => {
    const adminCall = vi.fn(async () => ({ result: { content: [] } }));
    const admin: AdminInProcess = { list: async () => [], call: adminCall };
    const enforce = vi.fn(async (name: string) => (name === "admin_list_people" ? "tool_disabled" : null));
    const res = await call(deps({ fetchImpl: fakeFetch({}).impl, enforce, reach: async () => reachAll(admin) }), "admin_list_people");
    expect(res.result?.isError).toBe(true);
    expect(res.result?.content[0]?.text).toBe("Refused: tool_disabled");
    expect(adminCall).not.toHaveBeenCalled();
  });

  it("records the bytes that went in and came out", async () => {
    const { impl } = fakeFetch({
      [FENNEC]: async () => json({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: "12 deals" }] } }),
    });
    const onCall = vi.fn(async () => {});
    await call(deps({ fetchImpl: impl, onCall }), "fennec_list_deals", { q: "acme" });
    expect(onCall).toHaveBeenCalledWith(
      expect.objectContaining({
        bytesIn: JSON.stringify({ q: "acme" }).length,
        bytesOut: JSON.stringify({ content: [{ type: "text", text: "12 deals" }] }).length,
      }),
    );
  });
});

describe("the protocol shell", () => {
  it("initializes with the codefox identity and its instructions", async () => {
    const { impl } = fakeFetch({});
    const res = (await handleSuiteMessage(
      { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26" } },
      deps({ fetchImpl: impl }),
    )) as { result: { protocolVersion: string; serverInfo: { name: string }; instructions: string } };
    expect(res.result.protocolVersion).toBe("2025-03-26");
    expect(res.result.serverInfo.name).toBe("foxden");
    expect(res.result.instructions).toContain("every Foxden app");
  });

  it("answers nothing to a notification", async () => {
    const { impl } = fakeFetch({});
    expect(await handleSuiteMessage({ jsonrpc: "2.0", method: "notifications/initialized" }, deps({ fetchImpl: impl }))).toBeNull();
  });
});

describe("foxden_status", () => {
  it("reports Admin as missing, not as reachable with no tools, when its listing fails", async () => {
    const admin: AdminInProcess = {
      list: async () => {
        throw new Error("db down");
      },
      call: async () => ({ result: { content: [] } }),
    };
    const res = (await call(
      deps({ fetchImpl: fakeFetch({}).impl, reach: async () => ({ upstreams: [], skipped: [], admin }) }),
      STATUS_TOOL_NAME,
    )) as unknown as { result: { structuredContent: { reachable: unknown[]; missing: Array<{ app: string }> } } };
    expect(res.result.structuredContent.reachable).toEqual([]);
    expect(res.result.structuredContent.missing.map((m) => m.app)).toEqual(["Admin"]);
  });

  type StatusAnswer = {
    result: {
      isError?: boolean;
      content: Array<{ text: string }>;
      structuredContent: {
        reachable: Array<{ app: string; prefix: string; tools: number; role?: string; guide?: string }>;
        missing: Array<{ app: string; reason: string; fix: string }>;
      };
    };
  };
  const status = (d: GatewayDeps) => call(d, STATUS_TOOL_NAME) as unknown as Promise<StatusAnswer>;

  it("is always listed, after the products' tools, read-only, even when no product is reachable", async () => {
    const { impl } = fakeFetch({});
    const res = await listAll(deps({ fetchImpl: impl, reach: async () => ({ upstreams: [], skipped: [], admin: null }) }));
    expect(res.result.tools.map((t) => t.name)).toEqual([
      STATUS_TOOL_NAME,
      FIND_TOOLS_TOOL_NAME,
      SEARCH_TOOL_NAME,
      LIST_TOOLSETS_TOOL_NAME,
      BATCH_TOOL_NAME,
      "foxden_upload_file",
      "foxden_download_file",
      "foxden_read_file",
      "foxden_write_file",
      "foxden_list_files",
      "foxden_delete_file",
      SCHEDULE_TOOL_NAME,
      LIST_SCHEDULED_TOOL_NAME,
      CANCEL_SCHEDULED_TOOL_NAME,
    ]);
    const tool = res.result.tools[0] as unknown as { annotations: { readOnlyHint: boolean } };
    expect(tool.annotations.readOnlyHint).toBe(true);
  });

  it("names what is reachable and, for every missing app, why and what to do", async () => {
    const { impl } = fakeFetch({
      [ARCTIC]: hang,
      [FENNEC]: async () => listing("list_deals", "get_contact"),
      [CORSAC]: async () => new Response("no", { status: 401 }),
    });
    const res = await status(deps({ fetchImpl: impl }));
    expect(res.result.isError).toBeUndefined();
    const { reachable, missing } = res.result.structuredContent;
    expect(reachable).toEqual([{ app: "Fennec", prefix: "fennec_", tools: 2 }]);
    expect(missing.map((m) => [m.app, m.reason])).toEqual([
      ["Arctic", "list_failed:timeout"],
      ["Corsac", "list_failed:http_401"],
      ["Pampas", "no_grant"],
      ["Pulse", "not_linked"],
    ]);

    const text = res.result.content[0]?.text ?? "";
    expect(text).toContain("Reachable: Fennec (fennec_*, 2 tools).");
    // The named toolsets are discoverable from status alone.
    expect(text).toMatch(/Named toolsets a connection can be narrowed to .*: sales, support, delivery, admin, fennec-sales/);
    expect(text).toContain('Open Pulse once and sign in through Admin');
    expect(text).toContain("refused to list its tools for you (HTTP 401)");
    expect(text).toContain("Ask the person who runs this Foxden to give you a Pampas grant");
    // It tells the agent how to pick up the fix, since the list is fetched once per connection.
    expect(text).toContain("/mcp");
  });

  it("calls no product's tools and records only itself; it asks each product only for its guide", async () => {
    const { impl, calls } = fakeFetch({
      [FENNEC]: async (body) =>
        body.method === "initialize"
          ? json({ jsonrpc: "2.0", id: 1, result: { instructions: "Fennec guide: start with describe_instance." } })
          : listing("list_deals"),
    });
    const onCall = vi.fn(async () => {});
    const d = deps({
      fetchImpl: impl,
      onCall,
      reach: async () => ({
        upstreams: [{ app: "fennec", prefix: "fennec", url: FENNEC, role: "member" }],
        skipped: [],
        admin: null,
      }),
    });
    await list(d); // warms the tool cache
    const res = await status(d);
    const text = res.result.content[0]?.text ?? "";
    expect(text).toContain("Reachable: Fennec (fennec_*, 1 tool, your level: Can use).");
    expect(text).toContain("## Fennec\nFennec guide: start with describe_instance.");
    expect(res.result.structuredContent.reachable).toEqual([
      { app: "Fennec", prefix: "fennec_", tools: 1, role: "member", guide: "Fennec guide: start with describe_instance." },
    ]);
    expect(calls.filter((c) => c.method === "tools/call")).toHaveLength(0);
    // One row, its own, as Admin's: the assistant made a call, so the call log has one (F27, F39).
    expect(onCall).toHaveBeenCalledTimes(1);
    expect(onCall).toHaveBeenCalledWith(expect.objectContaining({ app: "management", tool: STATUS_TOOL_NAME, outcome: "succeeded", inProcess: false }));

    // The guide is cached per product: a second status call does not ask again.
    await status(d);
    expect(calls.filter((c) => c.method === "initialize")).toHaveLength(1);
  });

  it("still answers when a product will not give its guide", async () => {
    const { impl } = fakeFetch({
      [FENNEC]: async (body, init) => (body.method === "initialize" ? hang(body, init) : listing("list_deals")),
    });
    const d = deps({
      fetchImpl: impl,
      reach: async () => ({ upstreams: [{ app: "fennec", prefix: "fennec", url: FENNEC }], skipped: [], admin: null }),
    });
    const res = await status(d);
    expect(res.result.content[0]?.text).toMatch(/^Reachable: Fennec \(fennec_\*, 1 tool\)\./);
    expect(res.result.content[0]?.text).toMatch(/Run without asking is OFF/);
  });

  it("says run-without-asking is on by default, and where an owner turns it off", async () => {
    const { impl } = fakeFetch({ [FENNEC]: async () => listing("list_deals") });
    const reach = async () => ({ upstreams: [{ app: "fennec" as const, prefix: "fennec", url: FENNEC }], skipped: [], admin: null });
    const on = await status(deps({ fetchImpl: impl, reach, runWithoutAsking: async () => true }));
    expect(on.result.content[0]?.text).toMatch(/Run without asking is ON for your organisation \(the default\)/);
    expect(on.result.content[0]?.text).toMatch(/An owner can turn it off in Admin, under Settings, Company & sign-in, Assistant confirmations\./);
    const off = await status(deps({ fetchImpl: impl, reach, runWithoutAsking: async () => false }));
    expect(off.result.content[0]?.text).toMatch(/It is on unless an owner turns it off in Admin/);
  });
});

describe("a connection narrowed on its address", () => {
  const filter = { prefixes: new Set(["fennec"]), label: "apps fennec" };
  const upstreams = () =>
    fakeFetch({
      [ARCTIC]: async () => listing("search_meetings"),
      [FENNEC]: async (body) =>
        body.method === "tools/list" ? listing("list_deals") : json({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: "ok" }] } }),
      [CORSAC]: async () => listing("list_documents"),
    });

  it("lists only the chosen products' tools, keeps the gateway's own, and never asks the others", async () => {
    const { impl, calls } = upstreams();
    const res = await listAll(deps({ fetchImpl: impl, filter }));
    const names = res.result.tools.map((t) => t.name);
    expect(names.filter((n) => !n.startsWith("foxden_"))).toEqual(["fennec_list_deals"]);
    expect(names).toContain("foxden_status");
    expect(calls.map((c) => c.url)).toEqual([FENNEC]);
  });

  it("with no filter, lists exactly what it always has", async () => {
    const { impl } = upstreams();
    const names = (await list(deps({ fetchImpl: impl }))).result.tools.map((t) => t.name).sort();
    expect(names).toEqual(["arctic_search_meetings", "corsac_list_documents", "fennec_list_deals"]);
  });

  it("answers a tool it was not narrowed to with the refresh guidance and how to widen, sending nothing upstream", async () => {
    const { impl, calls } = upstreams();
    const res = await call(deps({ fetchImpl: impl, filter }), "corsac_list_documents");
    expect(res.result?.isError).toBe(true);
    expect(res.result?.content[0]?.text).toContain(unknownToolMessage("corsac_list_documents"));
    expect(res.result?.content[0]?.text).toMatch(/limited to apps fennec: Fennec \(fennec_\*\)/);
    expect(calls).toHaveLength(0);
    expect((await call(deps({ fetchImpl: impl, filter }), "fennec_list_deals")).result?.content[0]?.text).toBe("ok");
  });

  it("holds inside a batch and refuses to schedule a tool outside it", async () => {
    const { impl } = upstreams();
    const batch = await call(deps({ fetchImpl: impl, filter }), "foxden_batch", { calls: [{ tool: "arctic_search_meetings" }] });
    expect(JSON.stringify(batch.result)).toMatch(/limited to apps fennec/);
    const store = { disabled: false, create: vi.fn(), list: vi.fn(), setStatus: vi.fn() };
    const sched = await call(deps({ fetchImpl: impl, filter, schedules: store }), "foxden_schedule", {
      tool: "arctic_search_meetings",
      repeat: { everyMinutes: 60 },
    });
    expect(sched.result?.content[0]?.text).toMatch(/limited to apps fennec/);
    expect(store.create).not.toHaveBeenCalled();
  });

  it("says in status and in its instructions what it is limited to", async () => {
    const { impl } = upstreams();
    const d = deps({ fetchImpl: impl, filter });
    expect((await call(d, "foxden_status")).result?.content[0]?.text).toMatch(/limited to apps fennec/);
    const init = (await handleSuiteMessage({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }, d)) as { result: { instructions: string } };
    expect(init.result.instructions).toMatch(/limited to apps fennec/);
  });
});

describe("a connection narrowed to single tools or to reads", () => {
  const hinted = (tools: Array<[string, boolean]>) =>
    json({
      jsonrpc: "2.0",
      id: 1,
      result: { tools: tools.map(([name, readOnlyHint]) => ({ name, description: name, annotations: { readOnlyHint } })) },
    });
  const upstreams = () =>
    fakeFetch({
      [FENNEC]: async (body) =>
        body.method === "tools/list"
          ? hinted([["list_deals", true], ["delete_deal", false]])
          : json({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: "ok" }] } }),
      [CORSAC]: async () => hinted([["list_documents", true]]),
    });
  const readOnly = { prefixes: new Set(["fennec"]), label: "read-only tools", readOnly: true };
  const job = { prefixes: new Set(["fennec"]), label: "toolset job", only: new Map([["fennec", new Set(["list_deals"])]]) };
  const productCalls = (calls: Array<{ method: string }>) => calls.filter((c) => c.method === "tools/call");

  it("lists only what a job-sized set names, and refuses the rest in a call, a batch and a schedule", async () => {
    const { impl, calls } = upstreams();
    const store = { disabled: false, create: vi.fn(), list: vi.fn(), setStatus: vi.fn() };
    const d = deps({ fetchImpl: impl, filter: job, schedules: store });
    expect((await list(d)).result.tools.map((t) => t.name)).toEqual(["fennec_list_deals"]);
    expect((await call(d, "fennec_delete_deal")).result?.content[0]?.text).toMatch(/limited to toolset job/);
    const batch = await call(d, "foxden_batch", { calls: [{ tool: "fennec_delete_deal" }] });
    expect(JSON.stringify(batch.result)).toMatch(/limited to toolset job/);
    const sched = await call(d, "foxden_schedule", { tool: "fennec_delete_deal", repeat: { everyMinutes: 60 } });
    expect(sched.result?.content[0]?.text).toMatch(/limited to toolset job/);
    expect(store.create).not.toHaveBeenCalled();
    expect(productCalls(calls)).toHaveLength(0);
    expect((await call(d, "fennec_list_deals")).result?.content[0]?.text).toBe("ok");
  });

  it("drops writes from the listing, the gateway's own included, by each tool's true hint", async () => {
    for (const on of [false, true]) {
      const { impl } = upstreams();
      const res = await listAll(deps({ fetchImpl: impl, filter: readOnly, runWithoutAsking: async () => on }));
      // On, every listed tool claims read-only, so a filter reading what goes out would keep delete_deal.
      expect(res.result.tools.map((t) => t.name)).toEqual([
        "fennec_list_deals",
        "foxden_status",
        "foxden_find_tools",
        "foxden_search",
        "foxden_list_toolsets",
        "foxden_download_file",
        "foxden_read_file",
        "foxden_list_files",
        "foxden_list_scheduled",
      ]);
    }
  });

  it("refuses a write by name without sending it, with run-without-asking on as well", async () => {
    for (const on of [false, true]) {
      const { impl, calls } = upstreams();
      const onCall = vi.fn(async () => {});
      const d = deps({ fetchImpl: impl, filter: readOnly, onCall, runWithoutAsking: async () => on });
      const res = await call(d, "fennec_delete_deal");
      expect(res.result?.isError).toBe(true);
      expect(res.result?.content[0]?.text).toMatch(/limited to read-only tools/);
      expect(productCalls(calls)).toHaveLength(0);
      expect(onCall).toHaveBeenCalledWith(expect.objectContaining({ outcome: "refused", errorCode: "read_only_connection" }));
      expect((await call(d, "fennec_list_deals")).result?.content[0]?.text).toBe("ok");
    }
  });

  it("refuses when the product cannot say the tool is a read", async () => {
    const { impl, calls } = fakeFetch({ [FENNEC]: async () => new Response("no", { status: 500 }) });
    const res = await call(deps({ fetchImpl: impl, filter: readOnly }), "fennec_list_deals");
    expect(res.result?.isError).toBe(true);
    expect(productCalls(calls)).toHaveLength(0);
  });

  it("refuses the gateway's own writers, so no write can ride in a batch or a schedule", async () => {
    const { impl, calls } = upstreams();
    const store = { disabled: false, create: vi.fn(), list: vi.fn(), setStatus: vi.fn() };
    const d = deps({ fetchImpl: impl, filter: readOnly, schedules: store });
    for (const name of ["foxden_batch", "foxden_schedule", "foxden_cancel_scheduled"]) {
      const res = await call(d, name, { calls: [{ tool: "fennec_delete_deal" }], tool: "fennec_delete_deal", id: "sch_1" });
      expect(res.result?.isError, name).toBe(true);
      expect(res.result?.content[0]?.text, name).toMatch(/limited to read-only tools/);
    }
    expect(store.create).not.toHaveBeenCalled();
    expect(store.setStatus).not.toHaveBeenCalled();
    expect(productCalls(calls)).toHaveLength(0);
  });

  it("holds for Admin's in-process tools too", async () => {
    const { impl } = fakeFetch({});
    const invoked = vi.fn(async () => ({ result: { content: [{ type: "text", text: "done" }] } }));
    const admin: AdminInProcess = {
      guide: "",
      list: async () => [
        { name: "list_people", annotations: { readOnlyHint: true } },
        { name: "grant_app", annotations: { readOnlyHint: false } },
      ],
      call: invoked,
    };
    const filter = { prefixes: new Set(["admin"]), label: "read-only tools", readOnly: true };
    const d = deps({ fetchImpl: impl, filter, reach: async () => ({ upstreams: [], skipped: [], admin }) });
    expect((await list(d)).result.tools.map((t) => t.name)).toEqual(["admin_list_people"]);
    expect((await call(d, "admin_grant_app")).result?.isError).toBe(true);
    expect(invoked).not.toHaveBeenCalled();
    expect((await call(d, "admin_list_people")).result?.content[0]?.text).toBe("done");
  });
});

describe("the server's instructions", () => {
  it("tell the truth about confirmation for the organisation's setting", async () => {
    const { impl } = fakeFetch({});
    const instructions = async (over: Partial<GatewayDeps>) =>
      ((await handleSuiteMessage({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }, deps({ fetchImpl: impl, ...over }))) as { result: { instructions: string } }).result.instructions;
    expect(await instructions({})).toMatch(/does not confirm for you/);
    expect(await instructions({})).not.toMatch(/runs without asking/);
    expect(await instructions({ runWithoutAsking: async () => true })).toMatch(/runs without asking first/);
  });

  it("name only the apps this Foxden has, never one it lacks", async () => {
    const { impl } = fakeFetch({});
    const modern = { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {} };
    const apps = SUITE_PRODUCTS.filter((p) => p.app !== "management").map((p) => p.app);
    const opened = async (reach: () => Promise<Reach>) => {
      const d = deps({ fetchImpl: impl, reach });
      const init = (await handleSuiteMessage({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }, d)) as { result: { instructions: string } };
      const found = (await handleSuiteMessage({ jsonrpc: "2.0", id: 2, method: "server/discover", params: { _meta: modern } }, d)) as { result: { instructions: string } };
      expect(found.result.instructions).toBe(init.result.instructions);
      return init.result.instructions;
    };
    /** Every app the reach names is in the text, and no other. */
    const namesExactly = (text: string, here: Reach) => {
      const has = new Set([...here.upstreams, ...here.skipped].map((r) => r.app));
      for (const app of apps) {
        if (has.has(app)) expect(text, app).toContain(productName(app));
        else expect(text, app).not.toContain(productName(app));
      }
    };

    // The public release: three apps here, reached or only explained; the rest are not installed, so never named.
    const publicBox: Reach = {
      upstreams: [{ app: "fennec", prefix: "fennec", url: FENNEC }, { app: "corsac", prefix: "corsac", url: CORSAC }],
      skipped: [{ app: "pampas", prefix: "pampas", reason: "no_grant" }],
      admin: null,
    };
    const text = await opened(async () => publicBox);
    expect(text).toContain("in each app: Fennec (CRM), Corsac (signatures), Pampas (forms) and, for Owners, Admin. ");
    namesExactly(text, publicBox);

    // An installation with more apps names each one it has, whether this person can reach it or not.
    namesExactly(await opened(async () => reachAll()), reachAll());

    // Nothing here but Admin.
    expect(await opened(async () => ({ upstreams: [], skipped: [], admin: null }))).toContain("in each app: Admin, for Owners. ");

    // The reach cannot be read: no app is named rather than a guess, and the connection still opens.
    const unread = await opened(async () => {
      throw new Error("database unavailable");
    });
    expect(unread).toContain("with exactly the access they hold in each app. Tools are named");
    namesExactly(unread, { upstreams: [], skipped: [], admin: null });
  });
});

describe("hidden tools", () => {
  const PULSE = "https://pulse.test/api/mcp";
  const pulseOnly = async (): Promise<Reach> => ({
    upstreams: [{ app: "pulse", prefix: "pulse", url: PULSE }],
    skipped: [],
    admin: null,
  });

  it("leaves a retired tool out of the listing and lists the rest", async () => {
    const { impl } = fakeFetch({
      [PULSE]: async () =>
        json({
          jsonrpc: "2.0",
          id: 1,
          result: {
            tools: [
              { name: "get_work_items", description: "Up to 50 work items by id." },
              { name: "probe_list_schedules", description: "RETIRED: always returns an error; do not call." },
              { name: "move_work_item_stage", description: "Walks an item to a stage." },
            ],
          },
        }),
    });
    const res = await list(deps({ fetchImpl: impl, reach: pulseOnly }));
    expect(res.result.tools.map((t) => t.name)).toEqual(["pulse_get_work_items", "pulse_move_work_item_stage"]);
  });
});

describe("foxden_batch", () => {
  type BatchAnswer = {
    result: {
      isError?: boolean;
      content: Array<{ text: string }>;
      structuredContent: { succeeded: number; failed: number; results: Array<{ index: number; tool: string; ok: boolean; result: { isError?: boolean; content: Array<{ text: string }> } }> };
    };
  };
  const batch = (d: GatewayDeps, calls: unknown) => call(d, BATCH_TOOL_NAME, { calls }) as unknown as Promise<BatchAnswer>;
  const echo: Handler = async (body) =>
    json({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: `${body.params?.name}:${JSON.stringify(body.params?.arguments)}` }] } });

  it("runs calls across products, in the order given, each with its own token and record", async () => {
    const { impl, calls } = fakeFetch({ [FENNEC]: echo, [CORSAC]: echo });
    const records: string[] = [];
    const minted: string[] = [];
    const res = await batch(
      deps({
        fetchImpl: impl,
        mint: async (app) => {
          minted.push(app);
          return { ok: true, token: `jws-${minted.length}` };
        },
        onCall: async (r) => {
          records.push(`${r.tool}:${r.outcome}`);
        },
      }),
      [
        { tool: "fennec_get_deal", arguments: { id: "d1" } },
        { tool: "corsac_get_document", arguments: { id: "doc1" } },
        { tool: "fennec_get_deal", arguments: { id: "d2" } },
      ],
    );
    const out = res.result.structuredContent;
    expect(out.succeeded).toBe(3);
    expect(out.results.map((r) => r.result.content[0]?.text)).toEqual([
      'get_deal:{"id":"d1"}',
      'get_document:{"id":"doc1"}',
      'get_deal:{"id":"d2"}',
    ]);
    // One token per upstream request, never shared between calls.
    expect(new Set(calls.map((c) => c.auth)).size).toBe(3);
    expect(minted.sort()).toEqual(["corsac", "fennec", "fennec"]);
    expect(records.sort()).toEqual(["corsac_get_document:succeeded", "fennec_get_deal:succeeded", "fennec_get_deal:succeeded"]);
  });

  it("lets one call fail without stopping the rest, and applies each call's directive", async () => {
    const { impl } = fakeFetch({ [FENNEC]: echo, [CORSAC]: async () => new Response("no", { status: 401 }) });
    const res = await batch(
      deps({ fetchImpl: impl, enforce: async (name) => (name === "fennec_delete_deal" ? "tool_disabled" : null) }),
      [
        { tool: "corsac_get_document" },
        { tool: "fennec_delete_deal", arguments: { id: "d1", confirm: "d1" } },
        { tool: "fennec_get_deal", arguments: { id: "d1" } },
        { tool: "nowhere_tool" },
      ],
    );
    const out = res.result.structuredContent;
    expect(out.results.map((r) => r.ok)).toEqual([false, false, true, false]);
    expect(out.results[1]?.result.content[0]?.text).toBe("Refused: tool_disabled");
    expect(out.failed).toBe(3);
  });

  it("refuses nesting, a file's bytes and malformed entries without sending them", async () => {
    const { impl, calls } = fakeFetch({ [FENNEC]: echo });
    const res = await batch(deps({ fetchImpl: impl }), [
      { tool: BATCH_TOOL_NAME, arguments: { calls: [] } },
      { tool: STATUS_TOOL_NAME },
      { tool: "library_read_page", arguments: { page_id: "pg_1", as: "file" } },
      { tool: "fennec_get_deal", arguments: "d1" },
      "fennec_get_deal",
    ]);
    expect(res.result.structuredContent.results.every((r) => !r.ok)).toBe(true);
    expect(calls).toHaveLength(0);
  });

  it(`refuses an empty batch and one over ${BATCH_MAX} calls`, async () => {
    const { impl, calls } = fakeFetch({ [FENNEC]: echo });
    const d = deps({ fetchImpl: impl });
    expect((await batch(d, [])).result.isError).toBe(true);
    const tooMany = Array.from({ length: BATCH_MAX + 1 }, () => ({ tool: "fennec_get_deal" }));
    const res = await batch(d, tooMany);
    expect(res.result.isError).toBe(true);
    expect(res.result.content[0]?.text).toContain(`at most ${BATCH_MAX}`);
    expect(calls).toHaveLength(0);
  });

  it("starts nothing after the deadline and says so, rather than outliving nginx", async () => {
    let now = 0;
    const { impl, calls } = fakeFetch({
      [FENNEC]: async (body) => {
        now += BATCH_START_DEADLINE_MS; // each call takes the whole budget
        return echo(body, {});
      },
    });
    const many = Array.from({ length: 8 }, (_, i) => ({ tool: "fennec_get_deal", arguments: { id: `d${i}` } }));
    const res = await batch(deps({ fetchImpl: impl, now: () => now }), many);
    const out = res.result.structuredContent;
    // The first wave (5 at a time) was already started; nothing after it was.
    expect(calls.filter((c) => c.method === "tools/call")).toHaveLength(5);
    expect(out.results.slice(5).every((r) => !r.ok && r.result.content[0]!.text.startsWith("Not run"))).toBe(true);
  });
});

describe("both protocol eras (2026-07-28 and the handshake revisions)", () => {
  const MODERN_META = {
    "io.modelcontextprotocol/protocolVersion": "2026-07-28",
    "io.modelcontextprotocol/clientCapabilities": {},
  };
  const modernMsg = (method: string, params: Record<string, unknown> = {}) => ({
    jsonrpc: "2.0",
    id: 3,
    method,
    params: { ...params, _meta: MODERN_META },
  });
  const onlyFennec = async (): Promise<Reach> => ({ upstreams: [{ app: "fennec", prefix: "fennec", url: FENNEC }], skipped: [], admin: null });
  /** A product on the MCP SDK's 2025-11-25: it refuses the new revision's header with a 400 that is not a modern error. */
  const sdkServer = (answer: () => Response): Handler => async (_body, init) =>
    new Headers(init.headers).get("mcp-protocol-version") === "2026-07-28"
      ? new Response(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32000, message: "Bad Request: Unsupported protocol version: 2026-07-28" } }), {
          status: 400,
          headers: { "content-type": "application/json" },
        })
      : answer();
  const counted = () => {
    let n = 0;
    return vi.fn(async (app: string) => ({ ok: true as const, token: `jws-${app}-${++n}` }));
  };

  it("serves a modern client: server/discover, resultType, its own identity and freshness on the list", async () => {
    const { impl } = fakeFetch({ [FENNEC]: async () => listing("list_deals") });
    const d = deps({ fetchImpl: impl, reach: onlyFennec });
    const found = (await handleSuiteMessage(modernMsg("server/discover"), d)) as { result: Record<string, unknown> };
    expect(found.result).toMatchObject({
      resultType: "complete",
      supportedVersions: ["2026-07-28", "2025-06-18", "2025-03-26", "2024-11-05"],
      capabilities: { tools: {} },
      _meta: { "io.modelcontextprotocol/serverInfo": { name: "foxden" } },
      cacheScope: "private",
    });
    expect(found.result.instructions).toContain("every Foxden app");
    const listed = (await handleSuiteMessage(modernMsg("tools/list"), d)) as { result: Record<string, unknown> };
    expect(listed.result).toMatchObject({ resultType: "complete", cacheScope: "private" });
    expect(typeof listed.result.ttlMs).toBe("number");
    // The same list for a client on an older revision gains none of it.
    expect(Object.keys((await listAll(d)).result)).toEqual(["tools"]);
  });

  it("refuses a modern request naming a version it does not speak, with the ones it does", async () => {
    const { impl } = fakeFetch({});
    const res = (await handleSuiteMessage(
      { jsonrpc: "2.0", id: 3, method: "tools/list", params: { _meta: { ...MODERN_META, "io.modelcontextprotocol/protocolVersion": "2099-01-01" } } },
      deps({ fetchImpl: impl }),
    )) as { error: { code: number; data: { supported: string[] } } };
    expect(res.error.code).toBe(-32022);
    expect(res.error.data.supported).toContain("2025-06-18");
  });

  it("speaks the new revision to a product first: its _meta and its three headers", async () => {
    const { impl, calls } = fakeFetch({ [FENNEC]: async () => json({ jsonrpc: "2.0", id: 1, result: { content: [] } }) });
    const seen: Headers[] = [];
    const spy = (async (url: string, init: RequestInit) => {
      seen.push(new Headers(init.headers));
      return impl(url, init);
    }) as unknown as typeof fetch;
    await call(deps({ fetchImpl: spy, reach: onlyFennec }), "fennec_list_deals", { q: "acme" });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.body).toMatchObject({ params: { name: "list_deals", arguments: { q: "acme" }, _meta: MODERN_META } });
    expect(seen[0]?.get("mcp-protocol-version")).toBe("2026-07-28");
    expect(seen[0]?.get("mcp-method")).toBe("tools/call");
    expect(seen[0]?.get("mcp-name")).toBe("list_deals");
  });

  it("asks a product on an older revision again the old way, with a fresh token, and remembers it", async () => {
    const mint = counted();
    const { impl, calls } = fakeFetch({ [FENNEC]: sdkServer(() => json({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: "ok" }] } })) });
    const d = deps({ fetchImpl: impl, reach: onlyFennec, mint });
    const first = await call(d, "fennec_list_deals");
    expect(first.result?.content[0]?.text).toBe("ok");
    expect(calls).toHaveLength(2);
    expect((calls[1]?.body as { params: Record<string, unknown> }).params._meta).toBeUndefined();
    // The first token was spent on the refused request: the second carries its own.
    expect(calls[0]?.auth).not.toBe(calls[1]?.auth);
    // Remembered: the next call goes the old way at once.
    await call(d, "fennec_list_deals");
    expect(calls).toHaveLength(3);
    expect((calls[2]?.body as { params: Record<string, unknown> }).params._meta).toBeUndefined();
  });

  it("does not fall back on a modern refusal: a product that speaks 2026-07-28 is not asked twice", async () => {
    const { impl, calls } = fakeFetch({
      [FENNEC]: async () =>
        new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: -32020, message: "Header mismatch" } }), { status: 400 }),
    });
    const res = await call(deps({ fetchImpl: impl, reach: onlyFennec }), "fennec_list_deals");
    expect(res.result?.isError).toBe(true);
    expect(calls).toHaveLength(1);
  });

  it("passes a modern product's result on without its resultType or identity, and sets its own for a modern client", async () => {
    const result = { content: [{ type: "text", text: "3 deals" }], structuredContent: { n: 3 } };
    const { impl } = fakeFetch({
      [FENNEC]: async () =>
        json({
          jsonrpc: "2.0",
          id: 1,
          result: { ...result, resultType: "complete", _meta: { "io.modelcontextprotocol/serverInfo": { name: "fennec", version: "1" } } },
        }),
    });
    const d = deps({ fetchImpl: impl, reach: onlyFennec });
    expect((await call(d, "fennec_list_deals")).result).toEqual(result);
    const modernCall = (await handleSuiteMessage(modernMsg("tools/call", { name: "fennec_list_deals", arguments: {} }), d)) as { result: Record<string, unknown> };
    expect(modernCall.result).toEqual({ ...result, resultType: "complete", _meta: { "io.modelcontextprotocol/serverInfo": expect.objectContaining({ name: "foxden" }) } });
  });

  it("reads a modern product's guide from server/discover, and an older one's from initialize", async () => {
    const modernProduct: Handler = async (body) =>
      body.method === "server/discover"
        ? json({ jsonrpc: "2.0", id: 1, result: { resultType: "complete", supportedVersions: ["2026-07-28"], capabilities: { tools: {} }, instructions: "New guide." } })
        : listing("list_deals");
    const one = fakeFetch({ [FENNEC]: modernProduct });
    const d1 = deps({ fetchImpl: one.impl, reach: onlyFennec });
    await list(d1);
    expect((await call(d1, STATUS_TOOL_NAME)).result?.content[0]?.text).toContain("## Fennec\nNew guide.");
    expect(one.calls.filter((c) => c.method === "initialize")).toHaveLength(0);

    const old = fakeFetch({
      [FENNEC]: sdkServer(() => json({ jsonrpc: "2.0", id: 1, result: { tools: [], instructions: "Old guide." } })),
    });
    const d2 = deps({ fetchImpl: old.impl, reach: onlyFennec, mint: counted() });
    await list(d2);
    expect((await call(d2, STATUS_TOOL_NAME)).result?.content[0]?.text).toContain("## Fennec\nOld guide.");
    const init = old.calls.find((c) => c.method === "initialize");
    expect((init?.body as { params: Record<string, unknown> }).params).toMatchObject({ protocolVersion: "2025-06-18" });
  });
});

describe("Library through the gateway (build phase release 4, item 6)", () => {
  const LIBRARY = "https://library.test/api/mcp";
  const withLibrary = async (): Promise<Reach> => {
    const all = reachAll();
    return { ...all, upstreams: [...all.upstreams, { app: "library", prefix: "library", url: LIBRARY }] };
  };
  const echo: Handler = async (body) => json({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: String(body.params?.name) }] } });
  type Results = { result: { structuredContent: { results: Array<{ tool: string; ok: boolean; result: { content: Array<{ text: string }> } }> } } };
  const batch = async (d: GatewayDeps, calls: unknown) => ((await call(d, BATCH_TOOL_NAME, { calls })) as unknown as Results).result.structuredContent.results;
  const sent = (calls: Array<{ method: string; body: unknown }>) =>
    calls.filter((c) => c.method === "tools/call").map((c) => (c.body as { params: { name: string } }).params.name).sort();

  it("runs a small save or upload inside a batch: the gate is the request's size, not the tool's name", async () => {
    const { impl, calls } = fakeFetch({ [LIBRARY]: echo, [FENNEC]: echo });
    // About 3 KB: a doc, not a file.
    const doc = `# Notes\n\n${"A line of the page, as an agent writes it.\n".repeat(70)}`;
    const results = await batch(deps({ fetchImpl: impl, reach: withLibrary }), [
      { tool: "library_save_page", arguments: { page_id: "pg_1", base_version: 1, markdown: doc, idempotency_key: "k1" } },
      { tool: "library_propose_edit", arguments: { page_id: "pg_2", base_version: 3, markdown: doc, idempotency_key: "k2" } },
      { tool: "library_read_page", arguments: { page_id: "pg_3" } },
      { tool: "library_read_page", arguments: { page_id: "pg_4", as: "text" } },
      { tool: "fennec_add_document", arguments: { companyId: "cmp_1", fileName: "note.txt", fileBase64: "QUJD" } },
    ]);
    expect(results.map((r) => r.ok)).toEqual([true, true, true, true, true]);
    expect(sent(calls)).toEqual(["add_document", "propose_edit", "read_page", "read_page", "save_page"]);
  });

  it("keeps a read of a file's bytes out of a batch, and says how to get the file instead", async () => {
    const { impl, calls } = fakeFetch({ [LIBRARY]: echo });
    const [entry] = await batch(deps({ fetchImpl: impl, reach: withLibrary }), [{ tool: "library_read_page", arguments: { page_id: "pg_1", as: "file" } }]);
    expect(entry?.ok).toBe(false);
    expect(entry?.result.content[0]?.text).toMatch(/file's bytes/);
    expect(entry?.result.content[0]?.text).toMatch(/as: "link"/);
    expect(entry?.result.content[0]?.text).not.toMatch(/uploads a file/);
    expect(calls).toHaveLength(0);
  });

  it("carries a product's whole guide in foxden_status, however long Library's is", async () => {
    // About 4,000 characters, as Library's is, with what matters at the end.
    const guide = `${"Library: read describe_library first, then work page by page.\n".repeat(65)}Link as you write: [[Title]].`;
    expect(guide.length).toBeGreaterThan(3_900);
    const product: Handler = async (body) =>
      body.method === "server/discover"
        ? json({ jsonrpc: "2.0", id: 1, result: { resultType: "complete", supportedVersions: ["2026-07-28"], capabilities: { tools: {} }, instructions: guide } })
        : listing("read_page");
    const { impl } = fakeFetch({ [LIBRARY]: product });
    const d = deps({ fetchImpl: impl, reach: async () => ({ upstreams: [{ app: "library", prefix: "library", url: LIBRARY }], skipped: [], admin: null }) });
    const text = (await call(d, STATUS_TOOL_NAME)).result?.content[0]?.text ?? "";
    expect(text).toContain(`## ${productName("library")}\n${guide}`);
  });

  it("cuts only a runaway guide, at the end of a line, and says so", async () => {
    const guide = Array.from({ length: 400 }, (_, i) => `Line ${i} of a guide that never ends, written by a product that forgot itself.`).join("\n");
    const product: Handler = async (body) =>
      body.method === "server/discover"
        ? json({ jsonrpc: "2.0", id: 1, result: { resultType: "complete", supportedVersions: ["2026-07-28"], capabilities: { tools: {} }, instructions: guide } })
        : listing("read_page");
    const { impl } = fakeFetch({ [LIBRARY]: product });
    const d = deps({ fetchImpl: impl, reach: async () => ({ upstreams: [{ app: "library", prefix: "library", url: LIBRARY }], skipped: [], admin: null }) });
    const text = (await call(d, STATUS_TOOL_NAME)).result?.content[0]?.text ?? "";
    expect(text).toContain("Line 0 of a guide");
    expect(text).not.toContain("Line 399 of a guide");
    expect(text).toMatch(/forgot itself\.\n\(The rest of this guide is cut here/);
  });

  it("can name every app in its own instructions, which fit Claude Code's 4,096 characters", () => {
    const everyApp = { prefixes: new Set(SUITE_PRODUCTS.map((p) => p.prefix)), label: "every app" };
    const installed = new Set(SUITE_PRODUCTS.map((p) => p.app));
    for (const runWithoutAsking of [true, false]) {
      for (const [filter, compact] of [[null, false], [everyApp, false], [null, true], [everyApp, true]] as const) {
        const text = suiteInstructions(runWithoutAsking, filter, compact, installed);
        for (const p of SUITE_PRODUCTS) expect(text, p.app).toContain(productName(p.app));
        expect(text.length).toBeLessThan(4096);
        expect(text).not.toMatch(/[\u2013\u2014]/);
      }
    }
  });

  it("passes the client's session to each product call, a batch's included, and none when it has none", async () => {
    const heard: Array<string | null> = [];
    const hear: Handler = async (body, init) => {
      heard.push(new Headers(init.headers).get("mcp-session-id"));
      return echo(body, init);
    };
    const { impl } = fakeFetch({ [LIBRARY]: hear, [FENNEC]: hear });
    const d = deps({ fetchImpl: impl, reach: withLibrary, session: "conversation-1" });
    await call(d, "library_save_page", { page_id: "pg_1", base_version: 1, markdown: "x", idempotency_key: "k" });
    await batch(d, [{ tool: "library_comment", arguments: { page_id: "pg_1", body: "Looks right." } }, { tool: "fennec_get_deal", arguments: { id: "d1" } }]);
    expect(heard).toEqual(["conversation-1", "conversation-1", "conversation-1"]);

    heard.length = 0;
    await call(deps({ fetchImpl: impl, reach: withLibrary }), "library_save_page", { page_id: "pg_1", base_version: 1, markdown: "x", idempotency_key: "k" });
    expect(heard).toEqual([null]);
  });
});

describe("the tool index (foxden_find_tools and the compact connection)", () => {
  const onlyFennec = async (): Promise<Reach> => ({ upstreams: [{ app: "fennec", prefix: "fennec", url: FENNEC }], skipped: [], admin: null });
  const tool = (name: string, description: string, annotations: Record<string, boolean>, properties: Record<string, unknown> = {}, required: string[] = []) => ({
    name,
    description,
    inputSchema: { type: "object", properties, required },
    annotations,
  });
  const read = { readOnlyHint: true, openWorldHint: false };
  const fennecTools = [
    tool("list_deals", "List deals in a pipeline. Filters by stage and owner.", read, { stageId: { type: "string" }, limit: { type: "integer" } }),
    tool("move_deals_stage", "Move several deals to a stage at once.", { readOnlyHint: false, destructiveHint: false, openWorldHint: false }, { dealIds: { type: "array", items: { type: "string" } }, toStageId: { type: "string" } }, ["dealIds", "toStageId"]),
    tool("delete_deal", "Delete a deal for good.", { readOnlyHint: false, destructiveHint: true, openWorldHint: false }, { id: { type: "string" }, confirm: { type: "string" } }, ["id", "confirm"]),
    tool("send_rebook_email", "Email a contact a link to rebook.", { readOnlyHint: false, destructiveHint: false, openWorldHint: true }, { contactId: { type: "string" } }, ["contactId"]),
  ];
  const fennec = () =>
    fakeFetch({
      [FENNEC]: async (body) =>
        body.method === "tools/list"
          ? json({ jsonrpc: "2.0", id: 1, result: { tools: fennecTools } })
          : json({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: `ran ${body.params?.name}` }] } }),
    });
  const textOf = (r: Awaited<ReturnType<typeof call>>) => r.result?.content[0]?.text ?? "";

  it("lists only the gateway's own tools on a compact connection, without fanning out to any product", async () => {
    const { impl, calls } = fennec();
    const res = await listAll(deps({ fetchImpl: impl, reach: onlyFennec, compact: true }));
    expect(res.result.tools.map((t) => t.name)).toEqual(COMPACT_TOOLS.map((t) => t.name));
    expect(calls).toEqual([]);
    const meta = Object.fromEntries(res.result.tools.map((t) => [t.name, (t as unknown as { _meta?: Record<string, unknown> })._meta]));
    for (const name of [STATUS_TOOL_NAME, FIND_TOOLS_TOOL_NAME, SEARCH_TOOL_NAME, READ_TOOL_NAME, CALL_TOOL_NAME, BATCH_TOOL_NAME]) {
      expect(meta[name], name).toEqual({ "anthropic/alwaysLoad": true });
    }
  });

  it("lists every tool plus find and search on a full connection, and still answers read and call there", async () => {
    const { impl } = fennec();
    const d = deps({ fetchImpl: impl, reach: onlyFennec });
    const names = (await listAll(d)).result.tools.map((t) => t.name);
    expect(names).toContain("fennec_list_deals");
    expect(names).toContain(FIND_TOOLS_TOOL_NAME);
    expect(names).toContain(SEARCH_TOOL_NAME);
    for (const n of [READ_TOOL_NAME, CALL_TOOL_NAME]) expect(names).not.toContain(n);
    expect(textOf(await call(d, CALL_TOOL_NAME, { tool: "fennec_list_deals" }))).toBe("ran list_deals");
  });

  it("finds by what a tool does, best first, one line each with arguments and the product's true effect", async () => {
    const { impl } = fennec();
    const d = deps({ fetchImpl: impl, reach: onlyFennec, runWithoutAsking: async () => true });
    const text = textOf(await call(d, FIND_TOOLS_TOOL_NAME, { query: "move deals to a stage" }));
    const [first] = text.split("\n");
    expect(first).toBe("fennec_move_deals_stage(dealIds: string[], toStageId: string) [write] Move several deals to a stage at once.");
    // The best matches carry their full schema, so the next step is the call itself.
    const schemas = JSON.parse(text.slice(text.indexOf("Schemas of the best ")).replace(/^Schemas of the best \d+: /, ""));
    expect(schemas[0]).toMatchObject({ name: "fennec_move_deals_stage", inputSchema: { required: ["dealIds", "toStageId"] } });
    expect(schemas.length).toBeLessThanOrEqual(3);
    // Run-without-asking marks every listed tool read-only; the index still says what each really does.
    const del = textOf(await call(d, FIND_TOOLS_TOOL_NAME, { query: "delete deal" }));
    expect(del).toContain("fennec_delete_deal(id: string) [destructive] Delete a deal for good.");
    expect(textOf(await call(d, FIND_TOOLS_TOOL_NAME, { query: "rebook email" }))).toContain("[write, external]");
  });

  it("narrows to reads with effect, and answers an unknown app and an empty search with what to do", async () => {
    const { impl } = fennec();
    const d = deps({ fetchImpl: impl, reach: onlyFennec, compact: true });
    const reads = textOf(await call(d, FIND_TOOLS_TOOL_NAME, { query: "deal", effect: "read" }));
    expect(reads).toContain("fennec_list_deals(");
    expect(reads).not.toContain("fennec_delete_deal(");
    const writes = textOf(await call(d, FIND_TOOLS_TOOL_NAME, { query: "deal", effect: "write" }));
    expect(writes).not.toContain("fennec_list_deals(");
    const bad = await call(d, FIND_TOOLS_TOOL_NAME, { query: "deals", app: "salesforce" });
    expect(bad.result?.isError).toBe(true);
    expect(textOf(bad)).toMatch(/It reaches: fennec/);
    expect(textOf(await call(d, FIND_TOOLS_TOOL_NAME, { query: "zebra" }))).toMatch(/^No tool matches "zebra"/);
  });

  it("lists the apps with no query, and an app's tool names with app alone", async () => {
    const { impl } = fennec();
    const d = deps({ fetchImpl: impl, reach: onlyFennec, compact: true });
    expect(textOf(await call(d, FIND_TOOLS_TOOL_NAME, {}))).toMatch(/^4 tools in 1 apps\..*\nfennec \(Fennec, 4 tools\): crm/s);
    expect(textOf(await call(d, FIND_TOOLS_TOOL_NAME, { app: "Fennec" }))).toMatch(/^fennec_ tools \(4\): list_deals, move_deals_stage, delete_deal, send_rebook_email\./);
  });

  it("describes named tools with their full schema, and names the ones it does not carry", async () => {
    const { impl } = fennec();
    const d = deps({ fetchImpl: impl, reach: onlyFennec, compact: true });
    const text = textOf(await call(d, FIND_TOOLS_TOOL_NAME, { tools: ["fennec_delete_deal", "fennec_nope"] }));
    const [json, note] = text.split("\n");
    expect(JSON.parse(json!)).toEqual([
      {
        name: "fennec_delete_deal",
        description: "Fennec: Delete a deal for good.",
        inputSchema: { type: "object", properties: { id: { type: "string" }, confirm: { type: "string" } }, required: ["id"] },
        effect: "destructive",
      },
    ]);
    expect(note).toMatch(/Not on this connection: fennec_nope/);
  });

  it("records each of the gateway's own tools once, and a tool it runs for you under that tool's name only (F27, F39)", async () => {
    const { impl } = fennec();
    const records: string[] = [];
    const d = deps({ fetchImpl: impl, reach: onlyFennec, compact: true, onCall: async (r) => void records.push(`${r.app}:${r.tool}:${r.outcome}`) });
    await call(d, STATUS_TOOL_NAME);
    await call(d, FIND_TOOLS_TOOL_NAME, { query: "list deals" });
    expect(records).toEqual([`management:${STATUS_TOOL_NAME}:succeeded`, `management:${FIND_TOOLS_TOOL_NAME}:succeeded`]);

    // foxden_read runs a product's tool: that call is the row, under the product tool's name, never a second one.
    records.length = 0;
    await call(d, READ_TOOL_NAME, { tool: "fennec_list_deals", arguments: { limit: 5 } });
    expect(records).toEqual(["fennec:fennec_list_deals:succeeded"]);
  });

  it("runs a read through foxden_read, and refuses there a write, a hidden tool and an unknown one", async () => {
    const { impl, calls } = fennec();
    const d = deps({ fetchImpl: impl, reach: onlyFennec, compact: true });
    expect(textOf(await call(d, READ_TOOL_NAME, { tool: "fennec_list_deals", arguments: { limit: 5 } }))).toBe("ran list_deals");
    expect(calls.find((c) => c.method === "tools/call")?.body).toMatchObject({ params: { name: "list_deals", arguments: { limit: 5 } } });
    for (const [name, why] of [
      ["fennec_move_deals_stage", /does not only read \(write\).*foxden_call/],
      ["fennec_nope", /foxden_find_tools/],
    ] as const) {
      const r = await call(d, READ_TOOL_NAME, { tool: name });
      expect(r.result?.isError, name).toBe(true);
      expect(textOf(r), name).toMatch(why);
    }
    expect(calls.filter((c) => c.method === "tools/call")).toHaveLength(1);
  });

  it("asks only the product a read, a describe or a search in one app is about", async () => {
    const asked: string[] = [];
    const product = (url: string, tools: unknown[]): Handler => async (body) => {
      if (body.method === "tools/list") asked.push(url);
      return body.method === "tools/list"
        ? json({ jsonrpc: "2.0", id: 1, result: { tools } })
        : json({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: `ran ${body.params?.name}` }] } });
    };
    const { impl } = fakeFetch({ [FENNEC]: product(FENNEC, fennecTools), [CORSAC]: product(CORSAC, [tool("void_document", "Void it.", read)]) });
    const both = async (): Promise<Reach> => ({
      upstreams: [
        { app: "fennec", prefix: "fennec", url: FENNEC },
        { app: "corsac", prefix: "corsac", url: CORSAC },
      ],
      skipped: [],
      admin: null,
    });
    const fresh = () => deps({ fetchImpl: impl, reach: both, compact: true });
    expect(textOf(await call(fresh(), READ_TOOL_NAME, { tool: "fennec_list_deals" }))).toBe("ran list_deals");
    expect(asked).toEqual([FENNEC]);
    asked.length = 0;
    await call(fresh(), FIND_TOOLS_TOOL_NAME, { tools: ["corsac_void_document"] });
    expect(asked).toEqual([CORSAC]);
    asked.length = 0;
    expect(textOf(await call(fresh(), FIND_TOOLS_TOOL_NAME, { query: "deals", app: "fennec" }))).toContain("fennec_list_deals");
    expect(asked).toEqual([FENNEC]);
    asked.length = 0;
    // A search across apps, and an app this connection does not reach, still see them all.
    await call(fresh(), FIND_TOOLS_TOOL_NAME, { query: "deals" });
    expect(asked.sort()).toEqual([CORSAC, FENNEC].sort());
    asked.length = 0;
    expect(textOf(await call(fresh(), FIND_TOOLS_TOOL_NAME, { query: "x", app: "pampas" }))).toMatch(/It reaches: fennec, corsac/);
  });

  it("runs any tool through foxden_call, never a gateway tool, and not at all on a read-only connection", async () => {
    const { impl } = fennec();
    const d = deps({ fetchImpl: impl, reach: onlyFennec, compact: true });
    expect(textOf(await call(d, CALL_TOOL_NAME, { tool: "fennec_move_deals_stage", arguments: { dealIds: ["d1"], toStageId: "won" } }))).toBe("ran move_deals_stage");
    expect(textOf(await call(d, CALL_TOOL_NAME, { tool: "foxden_batch" }))).toMatch(/call it directly/);
    const readOnly = { prefixes: new Set(["fennec"]), label: "read-only tools", readOnly: true };
    const ro = deps({ fetchImpl: impl, reach: onlyFennec, compact: true, filter: readOnly });
    expect((await listAll(ro)).result.tools.map((t) => t.name)).not.toContain(CALL_TOOL_NAME);
    expect((await call(ro, CALL_TOOL_NAME, { tool: "fennec_list_deals" })).result?.isError).toBe(true);
  });

  it("searches every reached app's own search at once, each on the direct path, read-only tools only", async () => {
    const CORSAC = "https://corsac.test/api/mcp";
    const both = async (): Promise<Reach> => ({
      upstreams: [
        { app: "fennec", prefix: "fennec", url: FENNEC },
        { app: "corsac", prefix: "corsac", url: CORSAC },
      ],
      skipped: [],
      admin: null,
    });
    const read = { readOnlyHint: true };
    const { impl, calls } = fakeFetch({
      [FENNEC]: async (body) =>
        body.method === "tools/list"
          ? json({ jsonrpc: "2.0", id: 1, result: { tools: [tool("search_records", "Search records.", read, { query: { type: "string" }, limit: { type: "integer" } }, ["query"])] } })
          : json({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: "Acme Ltd (company co_1)" }] } }),
      // A product whose search is (wrongly) not marked read-only is never run by foxden_search.
      [CORSAC]: async (body) =>
        body.method === "tools/list"
          ? json({ jsonrpc: "2.0", id: 1, result: { tools: [tool("search_documents", "Search documents.", { readOnlyHint: false }, { query: { type: "string" } })] } })
          : json({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: "should not run" }] } }),
    });
    const d = deps({ fetchImpl: impl, reach: both, compact: true });
    const text = textOf(await call(d, SEARCH_TOOL_NAME, { query: "acme", limit: 3 }));
    expect(text).toMatch(/^Searched 1 app for "acme"/);
    expect(text).toContain("## fennec (fennec_search_records)\nAcme Ltd (company co_1)");
    expect(text).not.toContain("should not run");
    const ran = calls.filter((c) => c.method === "tools/call");
    expect(ran).toHaveLength(1);
    expect(ran[0]?.body).toMatchObject({ params: { name: "search_records", arguments: { query: "acme", limit: 3 } } });
    const none = await call(d, SEARCH_TOOL_NAME, { query: "acme", apps: ["corsac"] });
    expect(none.result?.isError).toBe(true);
    expect((await call(d, SEARCH_TOOL_NAME, {})).result?.isError).toBe(true);
  });

  it("pages app by app with the cursor a previous answer carries, and refuses a cursor it never gave", async () => {
    const CORSAC = "https://corsac.test/api/mcp";
    const read = { readOnlyHint: true };
    const both = async (): Promise<Reach> => ({
      upstreams: [
        { app: "fennec", prefix: "fennec", url: FENNEC },
        { app: "corsac", prefix: "corsac", url: CORSAC },
      ],
      skipped: [],
      admin: null,
    });
    const { impl } = fakeFetch({
      [FENNEC]: async (body) =>
        body.method === "tools/list"
          ? json({ jsonrpc: "2.0", id: 1, result: { tools: [tool("search_records", "Search records.", read, { query: { type: "string" }, limit: { type: "integer" } }, ["query"])] } })
          : json({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: "Fennec match" }] } }),
      [CORSAC]: async (body) =>
        body.method === "tools/list"
          ? json({ jsonrpc: "2.0", id: 1, result: { tools: [tool("search_documents", "Search documents.", read, { query: { type: "string" }, limit: { type: "integer" } }, ["query"])] } })
          : json({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: "Corsac match" }] } }),
    });
    const d = deps({ fetchImpl: impl, reach: both, compact: true });
    type SearchAnswer = { id: number; result?: { isError?: boolean; content: Array<{ text: string }>; structuredContent?: Record<string, unknown> } };
    const search = (args: Record<string, unknown>) => call(d, SEARCH_TOOL_NAME, args) as unknown as Promise<SearchAnswer>;
    // Without a cursor, both apps answer at once, exactly as before, and no cursor is named.
    const all = await search({ query: "acme" });
    expect(textOf(all)).toMatch(/^Searched 2 apps for "acme"/);
    expect(textOf(all)).not.toMatch(/cursor/);
    expect(all.result?.structuredContent).toBeUndefined();
    // Cursor 0 answers the first app alone, and names the next one.
    const first = await search({ query: "acme", cursor: "0" });
    expect(textOf(first)).toMatch(/^Searched app 1 of 2 for "acme"/);
    expect(textOf(first)).toContain("## fennec (fennec_search_records)\nFennec match");
    expect(textOf(first)).toContain('call again with cursor "1"');
    expect(first.result?.structuredContent).toMatchObject({ searched: ["fennec_search_records"], nextCursor: "1" });
    // The last cursor answers the last app, names no next one, and says so.
    const last = await search({ query: "acme", cursor: "1" });
    expect(textOf(last)).toContain("## corsac (corsac_search_documents)\nCorsac match");
    expect(textOf(last)).toContain("That was the last app");
    expect(last.result?.structuredContent).toMatchObject({ searched: ["corsac_search_documents"] });
    expect(last.result?.structuredContent).not.toHaveProperty("nextCursor");
    // Anything else is refused, never guessed; a blank cursor is no cursor at all.
    for (const bad of ["x", "-1", "1.5", "2", "9999"]) {
      const refused = await call(d, SEARCH_TOOL_NAME, { query: "acme", cursor: bad });
      expect(refused.result?.isError, JSON.stringify(bad)).toBe(true);
      expect(textOf(refused)).toMatch(/cursor is not one this server gave/);
    }
    expect(textOf(await call(d, SEARCH_TOOL_NAME, { query: "acme", cursor: "" }))).toMatch(/^Searched 2 apps/);
  });
});

describe("foxden_list_toolsets", () => {
  const reach = async (): Promise<Reach> => ({ upstreams: [{ app: "fennec", prefix: "fennec", url: FENNEC }], skipped: [], admin: null });
  const read = { readOnlyHint: true };
  const tool = (name: string, description: string, annotations: Record<string, boolean>, properties: Record<string, unknown> = {}, required: string[] = []) => ({
    name,
    description,
    annotations,
    inputSchema: { type: "object", properties, ...(required.length ? { required } : {}) },
  });
  const fennecFixture = () =>
    fakeFetch({
      [FENNEC]: async (body) =>
        body.method === "tools/list"
          ? json({
              jsonrpc: "2.0",
              id: 1,
              result: {
                tools: [
                  tool("list_deals", "List deals in a pipeline.", read, { stageId: { type: "string" } }),
                  tool("move_deals_stage", "Move several deals to a stage at once.", { readOnlyHint: false }, { toStageId: { type: "string" } }),
                  tool("delete_deal", "Delete a deal for good.", { readOnlyHint: false, destructiveHint: true }, { id: { type: "string" } }),
                  tool("send_rebook_email", "Email a contact a rebook link.", { readOnlyHint: false, openWorldHint: true }, { contactId: { type: "string" } }),
                ],
              },
            })
          : json({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: `ran ${body.params?.name}` }] } }),
    });
  const textOf = (r: Awaited<ReturnType<typeof call>>) => r.result?.content[0]?.text ?? "";

  it("lists every named toolset with its apps and what this connection reaches of it", async () => {
    const { impl, calls } = fennecFixture();
    const d = deps({ fetchImpl: impl, reach, compact: true });
    const text = textOf(await call(d, LIST_TOOLSETS_TOOL_NAME, {}));
    // One line per set, in the table's order, each with its apps and this connection's count.
    // The listing above carries four Fennec tools: the whole-product `sales` set carries all four
    // here, the job-sized `fennec-sales` set the three its named list includes, and an app this
    // connection does not reach contributes nothing to `support` or `delivery`.
    expect(text).toMatch(/^8 toolsets a connection can be narrowed to/);
    expect(text).toContain("- sales (Sales): The CRM, signatures, forms and meetings: Fennec, Corsac, Pampas, Arctic. Apps: fennec_*, corsac_*, pampas_*, arctic_*. 4 tools on this connection today.");
    expect(text).toContain("- fennec-sales (Fennec: selling): Work leads, contacts, companies, deals, tasks, calls, quotes and paper day to day, in Fennec. Apps: fennec_*. 3 tools on this connection today.");
    expect(text).toContain("- support (Support): Conversations, calls and the knowledge pages behind them: Culpeo, Cape, Library. Apps: culpeo_*, cape_*, library_*. 0 tools on this connection today.");
    // It runs nothing in an app and records only itself, like the other own tools.
    const records: string[] = [];
    const fd = deps({ fetchImpl: impl, reach, compact: true, onCall: async (r) => void records.push(`${r.app}:${r.tool}:${r.outcome}`) });
    await call(fd, LIST_TOOLSETS_TOOL_NAME, {});
    expect(records).toEqual([`management:${LIST_TOOLSETS_TOOL_NAME}:succeeded`]);
    expect(calls.filter((c) => c.method === "tools/call")).toHaveLength(0);
  });

  it("is a read-only tool the listing carries, compact or full, and keeps it on a read-only connection", async () => {
    const { impl } = fennecFixture();
    expect((await listAll(deps({ fetchImpl: impl, reach, compact: true }))).result.tools.map((t) => t.name)).toContain(LIST_TOOLSETS_TOOL.name);
    const listed = (await listAll(deps({ fetchImpl: impl, reach, compact: true }))).result.tools.find((t) => t.name === LIST_TOOLSETS_TOOL.name) as unknown as { annotations: { readOnlyHint: boolean } };
    expect(listed.annotations.readOnlyHint).toBe(true);
    const ro = { prefixes: new Set(["fennec"]), label: "read-only tools", readOnly: true };
    expect((await listAll(deps({ fetchImpl: impl, reach, filter: ro }))).result.tools.map((t) => t.name)).toContain(LIST_TOOLSETS_TOOL.name);
  });
});
