import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const { handleMcpMessage, LATEST_PROTOCOL_VERSION } = await import("./mcp-server");
import type { McpAuthCtx } from "./mcp-suite-token";
import type { McpToolset } from "./mcp-server";

const ctx: McpAuthCtx = {
  userId: "usr_1",
  orgId: "org_codefox_ai",
  email: "ellis@codefox.ai",
  role: "member",
  clientName: "Claude",
  tokenId: "mct_x",
};

const echoTool: McpToolset = [
  {
    def: {
      name: "echo",
      description: "Echo the input back",
      inputSchema: {
        type: "object",
        properties: { text: { type: "string" } },
        required: ["text"],
      },
    },
    handler: async (c, args) => ({
      content: [{ type: "text", text: `${c.email}: ${String(args.text)}` }],
    }),
  },
  {
    def: {
      name: "boom",
      description: "Always throws",
      inputSchema: { type: "object", properties: {} },
    },
    handler: async () => {
      throw new Error("kaput");
    },
  },
];

const rpc = (method: string, params?: unknown, id: number | string | null = 1) => ({
  jsonrpc: "2.0",
  id,
  method,
  ...(params !== undefined ? { params } : {}),
});

describe("initialize handshake", () => {
  it("echoes a supported protocol version and advertises tools", async () => {
    const res = await handleMcpMessage(
      rpc("initialize", {
        protocolVersion: "2025-03-26",
        capabilities: {},
        clientInfo: { name: "claude-code", version: "1.0" },
      }),
      ctx,
      echoTool
    );
    expect(res).toMatchObject({
      jsonrpc: "2.0",
      id: 1,
      result: {
        protocolVersion: "2025-03-26",
        capabilities: { tools: {} },
        serverInfo: { name: "arctic" },
      },
    });
    expect(JSON.stringify((res as { result: { serverInfo: unknown } }).result.serverInfo)).not.toMatch(
      /recall/i
    );
  });

  it("answers an unknown requested version with our latest", async () => {
    const res = await handleMcpMessage(
      rpc("initialize", { protocolVersion: "1999-01-01", capabilities: {} }),
      ctx,
      echoTool
    );
    expect((res as { result: { protocolVersion: string } }).result.protocolVersion).toBe(
      LATEST_PROTOCOL_VERSION
    );
  });

  it("treats notifications/initialized as a no-response notification", async () => {
    const res = await handleMcpMessage(
      { jsonrpc: "2.0", method: "notifications/initialized" },
      ctx,
      echoTool
    );
    expect(res).toBeNull();
  });
});

describe("tools/list and tools/call", () => {
  it("lists tool definitions", async () => {
    const res = (await handleMcpMessage(rpc("tools/list"), ctx, echoTool)) as {
      result: { tools: { name: string }[] };
    };
    expect(res.result.tools.map((t) => t.name)).toEqual(["echo", "boom"]);
  });

  it("dispatches tools/call with the caller identity", async () => {
    const res = (await handleMcpMessage(
      rpc("tools/call", { name: "echo", arguments: { text: "hi" } }),
      ctx,
      echoTool
    )) as { result: { content: { text: string }[] } };
    expect(res.result.content[0].text).toBe("ellis@codefox.ai: hi");
  });

  it("returns a JSON-RPC error for an unknown tool", async () => {
    const res = (await handleMcpMessage(
      rpc("tools/call", { name: "nope", arguments: {} }),
      ctx,
      echoTool
    )) as { error: { code: number } };
    expect(res.error.code).toBe(-32602);
  });

  it("maps a throwing handler onto an isError tool result, not a crash", async () => {
    const res = (await handleMcpMessage(
      rpc("tools/call", { name: "boom", arguments: {} }),
      ctx,
      echoTool
    )) as { result: { isError: boolean; content: { text: string }[] } };
    expect(res.result.isError).toBe(true);
    expect(res.result.content[0].text).toMatch(/kaput/);
  });
});

describe("protocol edges", () => {
  it("answers ping", async () => {
    const res = await handleMcpMessage(rpc("ping"), ctx, echoTool);
    expect(res).toMatchObject({ id: 1, result: {} });
  });

  it("rejects an unknown method", async () => {
    const res = (await handleMcpMessage(rpc("wat/ever"), ctx, echoTool)) as {
      error: { code: number };
    };
    expect(res.error.code).toBe(-32601);
  });

  it("rejects a non-object body as an invalid request", async () => {
    const res = (await handleMcpMessage("nope", ctx, echoTool)) as { error: { code: number } };
    expect(res.error.code).toBe(-32600);
    const res2 = (await handleMcpMessage([rpc("ping")], ctx, echoTool)) as {
      error: { code: number };
    };
    expect(res2.error.code).toBe(-32600);
  });

  it("ignores unrelated notifications (no id, unknown method)", async () => {
    const res = await handleMcpMessage(
      { jsonrpc: "2.0", method: "notifications/cancelled" },
      ctx,
      echoTool
    );
    expect(res).toBeNull();
  });
});

describe("confirm gate", () => {
  const calls: string[] = [];
  const gated: McpToolset = [
    {
      def: {
        name: "drop",
        description: "Destroy a thing",
        annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
        confirm: { arg: "thing_id" },
        inputSchema: {
          type: "object",
          properties: { thing_id: { type: "string" } },
          required: ["thing_id"],
        },
      },
      handler: async (_c, args) => {
        calls.push(String(args.thing_id));
        return { content: [{ type: "text", text: "dropped" }] };
      },
    },
  ];
  const call = (args: Record<string, unknown>, hooks = {}) =>
    handleMcpMessage(rpc("tools/call", { name: "drop", arguments: args }), ctx, gated, hooks) as Promise<{
      result: { isError?: boolean; content: { text: string }[] };
    }>;

  it("advertises confirm in the schema and never leaks the gate itself", async () => {
    const res = (await handleMcpMessage(rpc("tools/list"), ctx, gated)) as {
      result: { tools: Record<string, unknown>[] };
    };
    const tool = res.result.tools[0];
    expect(tool.confirm).toBeUndefined();
    expect((tool.inputSchema as { properties: Record<string, { description: string }> }).properties.confirm.description).toBe(
      "Repeat the thing_id value to confirm this irreversible action.",
    );
    // The definition object is not mutated by listing it.
    expect((gated[0].def.inputSchema as { properties: object }).properties).not.toHaveProperty("confirm");
  });

  it("refuses an unconfirmed call before the refusal check and the handler, audited", async () => {
    calls.length = 0;
    const audit = vi.fn();
    const checkRefusal = vi.fn(() => null);
    const res = await call({ thing_id: "t_1" }, { audit, checkRefusal });
    expect(res.result.isError).toBe(true);
    expect(res.result.content[0].text).toBe('Confirmation required: call again with confirm set to "t_1".');
    expect(calls).toEqual([]);
    expect(checkRefusal).not.toHaveBeenCalled();
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({ tool: "drop", status: "failed", errorCode: "confirmation_required" }),
    );
  });

  it("refuses a wrong confirm value", async () => {
    calls.length = 0;
    const res = await call({ thing_id: "t_1", confirm: "t_2" });
    expect(res.result.isError).toBe(true);
    expect(calls).toEqual([]);
  });

  it("runs the handler when confirm repeats the id", async () => {
    calls.length = 0;
    const audit = vi.fn();
    const res = await call({ thing_id: "t_1", confirm: "t_1" }, { audit });
    expect(res.result.isError).toBeUndefined();
    expect(calls).toEqual(["t_1"]);
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({ status: "succeeded", errorCode: null }));
  });
});
