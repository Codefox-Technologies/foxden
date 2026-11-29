import { describe, expect, it, vi } from "vitest";
import { createMcpDispatchHooks, type McpAuditRail } from "../src/mcp/audit-rail.ts";
import {
  handleMcpMessage,
  LATEST_PROTOCOL_VERSION,
  mcpGetResponse,
  serveMcpPost,
  type McpToolDef,
  type McpToolset,
} from "../src/mcp/server.ts";

/**
 * The shared JSON-RPC core. Corsac's and Pampas' own server tests pin each
 * product's wiring end to end; these pin the options that tell the two apart,
 * so neither product's behaviour leaks into the other through a default.
 */

type Ctx = { id: string; scope: "read" | "readwrite" };
type Def = McpToolDef & { scope: "read" | "readwrite" };

const ctx: Ctx = { id: "k1", scope: "read" };
const serverInfo = { name: "test", title: "Test", version: "0.0.0" };
const req = (method: string, params?: unknown) => ({ jsonrpc: "2.0", id: 1, method, params });

const tools: McpToolset<Ctx, Def> = [
  {
    def: { name: "look", description: "reads", inputSchema: {}, scope: "read" },
    handler: async () => ({ content: [{ type: "text", text: "seen" }] }),
  },
  {
    def: { name: "touch", description: "writes", inputSchema: {}, scope: "readwrite" },
    handler: async () => {
      throw Object.assign(new Error("password=hunter2 at db.internal:5432"), { code: "db_down" });
    },
  },
];

describe("handleMcpMessage options", () => {
  it("defaults to a tools-only server: no instructions, no prompt methods", async () => {
    const init = await handleMcpMessage(req("initialize", { protocolVersion: "1999-01-01" }), ctx, tools, { serverInfo });
    expect(init?.result).toEqual({ protocolVersion: LATEST_PROTOCOL_VERSION, capabilities: { tools: {} }, serverInfo });
    const list = await handleMcpMessage(req("prompts/list"), ctx, tools, { serverInfo });
    expect(list?.error).toEqual({ code: -32601, message: "Method not found: prompts/list" });
  });

  it("answers prompt methods once prompts are injected, even an empty set", async () => {
    const res = await handleMcpMessage(req("prompts/list"), ctx, tools, { serverInfo, prompts: [] });
    expect(res?.result).toEqual({ prompts: [] });
  });

  it("filters tools/list and denies a call before the refusal check, audited as failed", async () => {
    const audit = vi.fn();
    const checkRefusal = vi.fn(async () => "key_disabled");
    const options = {
      serverInfo,
      listFilter: (def: Def, c: Ctx) => c.scope === "readwrite" || def.scope === "read",
      authorizeCall: (def: Def, c: Ctx) =>
        def.scope === "readwrite" && c.scope !== "readwrite" ? { text: "no", errorCode: "scope_insufficient" } : null,
      hooks: { audit, checkRefusal },
    };
    const list = await handleMcpMessage(req("tools/list"), ctx, tools, options);
    expect(list?.result).toEqual({ tools: [tools[0]!.def] });

    const call = await handleMcpMessage(req("tools/call", { name: "touch" }), ctx, tools, options);
    expect(call?.result).toEqual({ content: [{ type: "text", text: "no" }], isError: true });
    expect(checkRefusal).not.toHaveBeenCalled();
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({ status: "failed", errorCode: "scope_insufficient" }));
  });

  it("never echoes a thrown error's message to the model — only a snake_case code", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await handleMcpMessage(req("tools/call", { name: "touch" }), { ...ctx, scope: "readwrite" }, tools, {
      serverInfo,
    });
    spy.mockRestore();
    expect(res?.result).toEqual({ content: [{ type: "text", text: "Tool touch failed (db_down)." }], isError: true });
    expect(JSON.stringify(res)).not.toContain("hunter2");
  });
});

describe("the directive poll", () => {
  it("is awaited before a tools/call, and only started for anything else", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const maintenance = vi.fn(() => gate);
    const options = { serverInfo, hooks: { maintenance } };

    // tools/list answers while the poll is still in flight…
    const list = await handleMcpMessage(req("tools/list"), ctx, tools, options);
    expect(list).toMatchObject({ result: { tools: expect.any(Array) } });
    expect(maintenance).toHaveBeenCalledTimes(1);

    // …a tools/call waits for it.
    let answered = false;
    const call = handleMcpMessage(req("tools/call", { name: tools[0]!.def.name, arguments: {} }), ctx, tools, options).then(
      (res) => {
        answered = true;
        return res;
      },
    );
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(answered).toBe(false);
    release();
    await call;
    expect(answered).toBe(true);
  });

  it("never fails a message when the poll throws, synchronously or not", async () => {
    const sync = vi.fn(() => {
      throw new Error("boom");
    });
    const res = await handleMcpMessage(req("ping"), ctx, tools, { serverInfo, hooks: { maintenance: sync } });
    expect(res).toMatchObject({ result: {} });
  });
});

describe("tools/call confirmation", () => {
  const handler = vi.fn(async () => ({ content: [{ type: "text" as const, text: "gone" }] }));
  const destructive: McpToolset<Ctx, Def> = [
    {
      def: {
        name: "drop",
        description: "deletes",
        inputSchema: {},
        scope: "read",
        annotations: { destructiveHint: true },
        confirm: { arg: "id" },
      },
      handler,
    },
    {
      // Declares confirm but is not destructive: the declaration is ignored.
      def: { name: "soft", description: "", inputSchema: {}, scope: "read", annotations: { destructiveHint: false }, confirm: { arg: "id" } },
      handler,
    },
  ];

  it("refuses without a matching confirm, before the refusal check and the handler", async () => {
    handler.mockClear();
    const audit = vi.fn();
    const checkRefusal = vi.fn(async () => null);
    const options = { serverInfo, hooks: { audit, checkRefusal } };
    for (const confirm of [undefined, "other", 42]) {
      const res = await handleMcpMessage(req("tools/call", { name: "drop", arguments: { id: 42, confirm } }), ctx, destructive, options);
      expect(res?.result).toEqual({
        content: [{ type: "text", text: 'Confirmation required: call again with confirm set to "42".' }],
        isError: true,
      });
    }
    expect(handler).not.toHaveBeenCalled();
    expect(checkRefusal).not.toHaveBeenCalled();
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({ status: "failed", errorCode: "confirmation_required" }));
  });

  it("dispatches once confirm repeats the id", async () => {
    handler.mockClear();
    const res = await handleMcpMessage(req("tools/call", { name: "drop", arguments: { id: 42, confirm: "42" } }), ctx, destructive, { serverInfo });
    expect(res?.result).toEqual({ content: [{ type: "text", text: "gone" }] });
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it("ignores confirm on a tool that is not destructive", async () => {
    handler.mockClear();
    await handleMcpMessage(req("tools/call", { name: "soft", arguments: { id: 1 } }), ctx, destructive, { serverInfo });
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it("fails closed when the directive read throws", async () => {
    handler.mockClear();
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const audit = vi.fn();
    const res = await handleMcpMessage(
      req("tools/call", { name: "drop", arguments: { id: 1, confirm: "1" } }),
      ctx,
      destructive,
      { serverInfo, hooks: { audit, checkRefusal: async () => { throw new Error("db down"); } } },
    );
    spy.mockRestore();
    expect(res?.result).toEqual({
      content: [{ type: "text", text: "Tool drop refused: directive_unavailable. Contact your workspace admin." }],
      isError: true,
    });
    expect(handler).not.toHaveBeenCalled();
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({ status: "refused", errorCode: "directive_unavailable" }));
  });
});

describe("Arctic's options (advertiseConfirm, exposeThrownMessage, maxByteCount)", () => {
  const gated: McpToolset<Ctx, Def> = [
    {
      def: {
        name: "drop",
        description: "deletes",
        inputSchema: { type: "object", properties: { id: { type: "string" } } },
        scope: "read",
        annotations: { destructiveHint: true },
        confirm: { arg: "id" },
      },
      handler: async () => ({ content: [{ type: "text", text: "x".repeat(50) }] }),
    },
    tools[0]!,
  ];

  it("advertiseConfirm strips the gate and adds the confirm property, without mutating the def", async () => {
    const res = await handleMcpMessage(req("tools/list"), ctx, gated, { serverInfo, advertiseConfirm: true });
    const [drop, look] = (res?.result as { tools: Record<string, unknown>[] }).tools;
    expect(drop).not.toHaveProperty("confirm");
    expect(drop!.inputSchema).toEqual({
      type: "object",
      properties: {
        id: { type: "string" },
        confirm: { type: "string", description: "Repeat the id value to confirm this irreversible action." },
      },
    });
    expect(look).toEqual(tools[0]!.def);
    expect(gated[0]!.def.inputSchema).toEqual({ type: "object", properties: { id: { type: "string" } } });
    expect(gated[0]!.def.confirm).toEqual({ arg: "id" });
  });

  it("exposeThrownMessage echoes the thrown message; the default never does", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const call = (exposeThrownMessage?: boolean) =>
      handleMcpMessage(req("tools/call", { name: "touch" }), ctx, tools, { serverInfo, exposeThrownMessage });
    expect((await call(true))?.result).toEqual({
      content: [{ type: "text", text: "Tool touch failed: password=hunter2 at db.internal:5432" }],
      isError: true,
    });
    expect((await call(false))?.result).toEqual({ content: [{ type: "text", text: "Tool touch failed (db_down)." }], isError: true });
    const plain: McpToolset<Ctx, Def> = [
      { def: tools[1]!.def, handler: async () => { throw "plain string"; } },
    ];
    const res = await handleMcpMessage(req("tools/call", { name: "touch" }), ctx, plain, { serverInfo, exposeThrownMessage: true });
    spy.mockRestore();
    expect(res?.result).toEqual({ content: [{ type: "text", text: "Tool touch failed: plain string" }], isError: true });
  });
});

describe("Admin's options (confirmValue, refusalText)", () => {
  const handler = vi.fn(async () => ({ content: [{ type: "text" as const, text: "done" }] }));
  const gated: McpToolset<Ctx, Def> = [
    {
      def: { name: "drop", description: "", inputSchema: {}, scope: "read", annotations: { destructiveHint: true }, confirm: { arg: "id" } },
      handler,
    },
    { def: { name: "bulk", description: "", inputSchema: {}, scope: "read" }, handler },
  ];
  // Admin's shape: the product decides, per call, and may ask for nothing.
  const confirmValue = (def: Def, args: Record<string, unknown>) =>
    def.name === "bulk" && Array.isArray(args.ids) ? `${args.ids.length} people` : null;

  it("confirmValue replaces the def.confirm rule for every tool", async () => {
    handler.mockClear();
    const audit = vi.fn();
    const bulk = await handleMcpMessage(req("tools/call", { name: "bulk", arguments: { ids: ["a", "b"] } }), ctx, gated, {
      serverInfo,
      confirmValue,
      hooks: { audit },
    });
    expect(bulk?.result).toEqual({
      content: [{ type: "text", text: 'Confirmation required: call again with confirm set to "2 people".' }],
      isError: true,
    });
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({ status: "failed", errorCode: "confirmation_required" }));
    // The def's own gate no longer applies once the product decides: null means none.
    await handleMcpMessage(req("tools/call", { name: "drop", arguments: { id: 1 } }), ctx, gated, { serverInfo, confirmValue });
    await handleMcpMessage(req("tools/call", { name: "bulk", arguments: { ids: ["a"], confirm: "1 people" } }), ctx, gated, {
      serverInfo,
      confirmValue,
    });
    expect(handler).toHaveBeenCalledTimes(2);
  });
});

describe("serveMcpPost", () => {
  const post = (body: string) => new Request("https://x.test/api/mcp", { method: "POST", body });
  const dispatch = (body: unknown) => handleMcpMessage(body, ctx, tools, { serverInfo });

  it("passes a refusal through untouched, with no discovery pointer", async () => {
    for (const status of [401, 403]) {
      const res = await serveMcpPost(post("{}"), {
        authenticate: async () =>
          new Response(JSON.stringify({ error: "unauthorized" }), { status, headers: { "WWW-Authenticate": "Bearer" } }),
        dispatch,
      });
      expect(res.status).toBe(status);
      expect(res.headers.get("WWW-Authenticate")).toBe("Bearer");
      expect(await res.json()).toEqual({ error: "unauthorized" });
    }
  });

  it("answers a parse error, a notification and a request", async () => {
    const options = { authenticate: async () => ctx, dispatch, responseHeaders: () => ({ "x-rl": "9" }) };
    const bad = await serveMcpPost(post("{nope"), options);
    expect(bad.status).toBe(400);
    expect(await bad.json()).toEqual({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });

    const note = await serveMcpPost(post(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })), options);
    expect(note.status).toBe(202);
    expect(note.headers.get("x-rl")).toBeNull();

    const ping = await serveMcpPost(post(JSON.stringify(req("ping"))), options);
    expect(ping.status).toBe(200);
    expect(ping.headers.get("x-rl")).toBe("9");
    expect(await ping.json()).toEqual({ jsonrpc: "2.0", id: 1, result: {} });
  });

  it("GET is 405 with Allow: POST", () => {
    const res = mcpGetResponse();
    expect(res.status).toBe(405);
    expect(res.headers.get("Allow")).toBe("POST");
  });
});

describe("createMcpDispatchHooks", () => {
  it("maps the context to refs, the refusal to its code, and the event to an outbox row", async () => {
    const enqueueMcpCallOut = vi.fn(async () => ({ id: "o1" }));
    const shouldRefuseCall = vi.fn(async () => ({ refuse: true as const, code: "tool_disabled" as const }));
    const rail = { app: "corsac", enqueueMcpCallOut, shouldRefuseCall, runMcpMaintenanceIfStale: vi.fn(async () => {}) };
    const hooks = createMcpDispatchHooks(rail as unknown as McpAuditRail<unknown>, {
      requestIdPrefix: "cor",
      refs: (c: Ctx) => ({ keyRef: c.id, identityRef: `usr_${c.id}` }),
    });

    expect(await hooks.checkRefusal!({ ctx, tool: "look" })).toBe("tool_disabled");
    expect(shouldRefuseCall).toHaveBeenCalledWith({ keyRef: "k1", identityRef: "usr_k1", tool: "look" });

    const at = new Date("2026-01-01T00:00:00Z");
    hooks.audit!({ ctx, tool: "look", status: "succeeded", errorCode: null, bytesIn: 2, bytesOut: 3, startedAt: at, finishedAt: at });
    const [row] = enqueueMcpCallOut.mock.calls[0] as unknown as [Record<string, unknown>];
    expect(row).toMatchObject({ app: "corsac", keyRef: "k1", identityRef: "usr_k1", status: "succeeded", startedAt: at.toISOString() });
    expect(row.requestId).toMatch(/^cor_[0-9a-f]{24}$/);
  });
});
