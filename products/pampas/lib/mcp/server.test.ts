import { describe, expect, it } from "vitest";
import type { ApiKeyRow } from "@/lib/api/keys";
import {
  handleMcpMessage,
  LATEST_PROTOCOL_VERSION,
  MCP_INSTRUCTIONS,
  MCP_SERVER_INFO,
  type McpKeyCtx,
  type McpToolResult,
  type McpToolset,
} from "./server";
import type { McpPrompt } from "./prompts";

/**
 * The JSON-RPC core, pure: identity and toolset are injected, so these tests
 * never touch a database. Every data rule lives in tools.ts (int-tested).
 */

const keyRow = (): ApiKeyRow => ({
  id: "key_test",
  label: "unit",
  digestSha256: "0".repeat(64),
  createdBy: "usr_test",
  scope: "readwrite",
  lastUsedAt: null,
  revokedAt: null,
  createdAt: new Date("2026-01-01T00:00:00Z"),
});

const ctx: McpKeyCtx = { key: keyRow() };

const echoResult = (text: string): McpToolResult => ({ content: [{ type: "text", text }] });

function makeToolset() {
  const calls: { ctx: McpKeyCtx; args: Record<string, unknown> }[] = [];
  const tools: McpToolset = [
    {
      def: {
        name: "echo",
        title: "Echo",
        description: "echoes",
        inputSchema: { type: "object", properties: { text: { type: "string" } } },
      },
      handler: async (c, args) => {
        calls.push({ ctx: c, args });
        return echoResult(String(args.text ?? ""));
      },
    },
    {
      def: { name: "boom", description: "always throws", inputSchema: { type: "object" } },
      handler: async () => {
        throw new Error("kaboom");
      },
    },
    {
      def: { name: "mutate", description: "writes something", inputSchema: { type: "object" } },
      handler: async (c, args) => {
        calls.push({ ctx: c, args });
        return echoResult("mutated");
      },
    },
  ];
  return { tools, calls };
}

const req = (method: string, params?: unknown, id: string | number = 1) => ({
  jsonrpc: "2.0",
  id,
  method,
  ...(params !== undefined ? { params } : {}),
});

describe("initialize", () => {
  it("negotiates the latest protocol version and announces pampas-forms", async () => {
    const { tools } = makeToolset();
    const res = await handleMcpMessage(
      req("initialize", { protocolVersion: LATEST_PROTOCOL_VERSION }),
      ctx,
      tools,
    );
    expect(res).toEqual({
      jsonrpc: "2.0",
      id: 1,
      result: {
        protocolVersion: LATEST_PROTOCOL_VERSION,
        // No prompts were injected, so the prompts capability is absent —
        // announcing one a client can then not use is worse than silence.
        capabilities: { tools: { listChanged: false } },
        serverInfo: MCP_SERVER_INFO,
        instructions: MCP_INSTRUCTIONS,
      },
    });
    expect(MCP_SERVER_INFO).toEqual({
      name: "pampas-forms",
      title: "Pampas Forms: forms, responses & summaries",
      version: "1.1.0",
    });
  });

  it("echoes a supported older revision verbatim; unknown versions get the latest", async () => {
    const { tools } = makeToolset();
    const older = await handleMcpMessage(
      req("initialize", { protocolVersion: "2025-03-26" }),
      ctx,
      tools,
    );
    expect((older?.result as { protocolVersion: string }).protocolVersion).toBe("2025-03-26");

    const unknown = await handleMcpMessage(
      req("initialize", { protocolVersion: "1999-01-01" }),
      ctx,
      tools,
    );
    expect((unknown?.result as { protocolVersion: string }).protocolVersion).toBe(
      LATEST_PROTOCOL_VERSION,
    );
  });
});

describe("ping", () => {
  it("answers an empty object", async () => {
    const { tools } = makeToolset();
    const res = await handleMcpMessage(req("ping", undefined, 7), ctx, tools);
    expect(res).toEqual({ jsonrpc: "2.0", id: 7, result: {} });
  });
});

describe("tools/list", () => {
  it("returns the injected definitions", async () => {
    const { tools } = makeToolset();
    const res = await handleMcpMessage(req("tools/list"), ctx, tools);
    expect(res?.result).toEqual({ tools: tools.map((t) => t.def) });
  });
});

describe("tools/call", () => {
  it("dispatches to the named tool with ctx and arguments", async () => {
    const { tools, calls } = makeToolset();
    const res = await handleMcpMessage(
      req("tools/call", { name: "echo", arguments: { text: "hi" } }),
      ctx,
      tools,
    );
    expect(res?.result).toEqual(echoResult("hi"));
    expect(calls).toHaveLength(1);
    expect(calls[0].ctx).toBe(ctx);
    expect(calls[0].args).toEqual({ text: "hi" });
  });

  it("wraps a handler throw as an isError RESULT, not a protocol error", async () => {
    const { tools } = makeToolset();
    const res = await handleMcpMessage(req("tools/call", { name: "boom" }), ctx, tools);
    expect(res?.error).toBeUndefined();
    const result = res?.result as McpToolResult;
    expect(result.isError).toBe(true);
    // The raw Error.message ("kaboom") is scrubbed — only a generic, stable
    // string reaches the model; the detail is logged to stderr for operators.
    expect(result.content[0].text).toBe("Tool boom failed.");
    expect(result.content[0].text).not.toContain("kaboom");
  });

  it("calls a writing tool", async () => {
    const { tools, calls } = makeToolset();
    const res = await handleMcpMessage(req("tools/call", { name: "mutate" }), ctx, tools);
    expect(res?.result).toEqual(echoResult("mutated"));
    expect(calls).toHaveLength(1);
  });

  it("unknown tool → -32602", async () => {
    const { tools } = makeToolset();
    const res = await handleMcpMessage(req("tools/call", { name: "nope" }), ctx, tools);
    expect(res?.error?.code).toBe(-32602);
  });

  it("missing arguments default to {}", async () => {
    const { tools, calls } = makeToolset();
    await handleMcpMessage(req("tools/call", { name: "echo" }), ctx, tools);
    expect(calls[0].args).toEqual({});
  });
});

describe("protocol edges", () => {
  it("unknown method → -32601", async () => {
    const { tools } = makeToolset();
    const res = await handleMcpMessage(req("resources/list"), ctx, tools);
    expect(res?.error?.code).toBe(-32601);
    expect(res?.error?.message).toContain("resources/list");
  });

  it("notifications (no id) are never answered — even unknown ones", async () => {
    const { tools } = makeToolset();
    expect(
      await handleMcpMessage(
        { jsonrpc: "2.0", method: "notifications/initialized" },
        ctx,
        tools,
      ),
    ).toBeNull();
    expect(
      await handleMcpMessage({ jsonrpc: "2.0", method: "notifications/cancelled" }, ctx, tools),
    ).toBeNull();
  });

  it("non-object bodies and batch arrays → -32600 with a null id", async () => {
    const { tools } = makeToolset();
    for (const body of ["hi", 42, null, [req("ping")]]) {
      const res = await handleMcpMessage(body, ctx, tools);
      expect(res?.id).toBeNull();
      expect(res?.error?.code).toBe(-32600);
    }
  });

  it("an id-bearing message without jsonrpc/method → -32600 under that id", async () => {
    const { tools } = makeToolset();
    const res = await handleMcpMessage({ id: 9, method: "ping" }, ctx, tools);
    expect(res).toEqual({
      jsonrpc: "2.0",
      id: 9,
      error: { code: -32600, message: expect.stringContaining("JSON-RPC") },
    });
  });
});

describe("prompts", () => {
  const prompts: McpPrompt[] = [
    {
      def: {
        name: "greet",
        title: "Greet",
        description: "says hello",
        arguments: [{ name: "who", description: "who to greet", required: true }],
      },
      render: (args) => `hello ${args.who ?? "nobody"}`,
    },
  ];

  it("announces the capability only when prompts are injected", async () => {
    const { tools } = makeToolset();
    const withPrompts = await handleMcpMessage(req("initialize"), ctx, tools, prompts);
    expect((withPrompts?.result as { capabilities: unknown }).capabilities).toEqual({
      tools: { listChanged: false },
      prompts: { listChanged: false },
    });
  });

  it("lists the injected definitions", async () => {
    const { tools } = makeToolset();
    const res = await handleMcpMessage(req("prompts/list"), ctx, tools, prompts);
    expect(res?.result).toEqual({ prompts: [prompts[0].def] });
  });

  it("renders one prompt into a single user message", async () => {
    const { tools } = makeToolset();
    const res = await handleMcpMessage(
      req("prompts/get", { name: "greet", arguments: { who: "Ada" } }),
      ctx,
      tools,
      prompts,
    );
    expect(res?.result).toEqual({
      description: "says hello",
      messages: [{ role: "user", content: { type: "text", text: "hello Ada" } }],
    });
  });

  it("drops non-string arguments rather than stringifying them", async () => {
    const { tools } = makeToolset();
    const res = await handleMcpMessage(
      req("prompts/get", { name: "greet", arguments: { who: { nested: true } } }),
      ctx,
      tools,
      prompts,
    );
    expect((res?.result as { messages: { content: { text: string } }[] }).messages[0].content.text).toBe(
      "hello nobody",
    );
  });

  it("unknown prompt → -32602", async () => {
    const { tools } = makeToolset();
    const res = await handleMcpMessage(req("prompts/get", { name: "nope" }), ctx, tools, prompts);
    expect(res?.error?.code).toBe(-32602);
  });

  it("prompts/list answers an empty list when none are injected", async () => {
    const { tools } = makeToolset();
    const res = await handleMcpMessage(req("prompts/list"), ctx, tools);
    expect(res?.result).toEqual({ prompts: [] });
  });
});

/**
 * The audit-rail hooks. They are optional by design, so the contract worth
 * pinning is twofold: with no hooks, dispatch is byte-identical to the
 * pre-rail behaviour (covered by every test above); with hooks, a refusal
 * short-circuits dispatch and every outcome produces exactly one event.
 */
describe("audit hooks", () => {
  type Event = Parameters<NonNullable<Parameters<typeof handleMcpMessage>[4]>["audit"] & object>[0];

  function recorder() {
    const events: Event[] = [];
    return { events, audit: (e: Event) => void events.push(e) };
  }

  it("emits one succeeded event per call, with structural sizes and no content", async () => {
    const { tools } = makeToolset();
    const rec = recorder();
    await handleMcpMessage(
      req("tools/call", { name: "echo", arguments: { text: "hi" } }),
      ctx,
      tools,
      [],
      { audit: rec.audit },
    );
    expect(rec.events).toHaveLength(1);
    const e = rec.events[0]!;
    expect(e).toMatchObject({ tool: "echo", status: "succeeded", errorCode: null });
    expect(e.bytesIn).toBeGreaterThan(0);
    expect(e.bytesOut).toBeGreaterThan(0);
    expect(e.finishedAt.getTime()).toBeGreaterThanOrEqual(e.startedAt.getTime());
    // The event carries no arguments and no result text — the whole point of
    // the contract's "structural size, never content" rule.
    expect(JSON.stringify(e)).not.toContain("hi");
  });

  it("marks a thrown handler failed with a fixed code, never the error text", async () => {
    const { tools } = makeToolset();
    const rec = recorder();
    await handleMcpMessage(req("tools/call", { name: "boom" }), ctx, tools, [], {
      audit: rec.audit,
    });
    expect(rec.events[0]).toMatchObject({ status: "failed", errorCode: "handler_threw" });
    expect(JSON.stringify(rec.events[0])).not.toContain("kaboom");
  });

  it("refuses before dispatch, answers with a tool result, and audits it as refused", async () => {
    const { tools, calls } = makeToolset();
    const rec = recorder();
    const res = await handleMcpMessage(
      req("tools/call", { name: "echo", arguments: { text: "hi" } }),
      ctx,
      tools,
      [],
      { audit: rec.audit, checkRefusal: async () => "key_disabled" },
    );
    // The handler never ran…
    expect(calls).toHaveLength(0);
    // …and the model got a RESULT, not a JSON-RPC error, so it can read why.
    const result = (res as { result: McpToolResult }).result;
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("key_disabled");
    expect(rec.events[0]).toMatchObject({ status: "refused", errorCode: "key_disabled" });
  });

  it("never lets the rail fail the request — a throwing audit or maintenance hook is swallowed", async () => {
    const { tools } = makeToolset();
    const res = await handleMcpMessage(
      req("tools/call", { name: "echo", arguments: { text: "hi" } }),
      ctx,
      tools,
      [],
      {
        maintenance: async () => {
          throw new Error("admin console unreachable");
        },
        audit: () => {
          throw new Error("outbox insert failed");
        },
      },
    );
    expect((res as { result: McpToolResult }).result.isError).toBeUndefined();
  });

  it("polls for directives before dispatching, not after", async () => {
    const { tools } = makeToolset();
    const order: string[] = [];
    await handleMcpMessage(req("tools/call", { name: "echo", arguments: {} }), ctx, tools, [], {
      maintenance: async () => void order.push("maintenance"),
      checkRefusal: async () => {
        order.push("refusal-check");
        return null;
      },
      audit: () => void order.push("audit"),
    });
    expect(order).toEqual(["maintenance", "refusal-check", "audit"]);
  });
});
