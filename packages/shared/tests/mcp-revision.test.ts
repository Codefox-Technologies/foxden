import { describe, expect, it } from "vitest";
import { handleMcpMessage, LATEST_PROTOCOL_VERSION, serveMcpPost, type McpToolset } from "../src/mcp/server.ts";
import {
  encodeMcpHeaderValue,
  isModernRefusal,
  mcpHeaderRefusal,
  mcpHttpStatus,
  MCP_LIST_TTL_MS,
  MODERN_PROTOCOL_VERSION,
  modernRequestHeaders,
  modernRequestMeta,
  SUPPORTED_PROTOCOL_VERSIONS,
} from "../src/mcp/revision.ts";

/**
 * The 2026-07-28 revision beside the handshake revisions (spec:
 * https://modelcontextprotocol.io/specification/2026-07-28/basic/versioning). A modern request is served
 * statelessly by the new rules; a legacy one must come out exactly as it did before the core learned them.
 */

type Ctx = { id: string };
const ctx: Ctx = { id: "k1" };
const serverInfo = { name: "test", title: "Test", version: "0.0.0" };
const instructions = "Read before writing.";
const tools: McpToolset<Ctx> = [
  {
    def: { name: "look", description: "reads", inputSchema: { type: "object" } },
    handler: async () => ({ content: [{ type: "text", text: "seen" }], structuredContent: { seen: true } }),
  },
];
const options = { serverInfo, instructions };
const clientInfo = { name: "client", version: "1.0.0" };
const meta = modernRequestMeta(clientInfo);
const req = (method: string, params: Record<string, unknown> = {}) => ({ jsonrpc: "2.0", id: 7, method, params });
const modern = (method: string, params: Record<string, unknown> = {}) => req(method, { ...params, _meta: meta });

describe("a modern (2026-07-28) request", () => {
  it("is answered by server/discover with every version, the capabilities, identity, instructions and freshness", async () => {
    const res = await handleMcpMessage(modern("server/discover"), ctx, tools, options);
    expect(res?.result).toEqual({
      resultType: "complete",
      supportedVersions: [MODERN_PROTOCOL_VERSION, "2025-06-18", "2025-03-26", "2024-11-05"],
      capabilities: { tools: {} },
      instructions,
      _meta: { "io.modelcontextprotocol/serverInfo": serverInfo },
      ttlMs: MCP_LIST_TTL_MS,
      cacheScope: "private",
    });
    // A probe that sends no `_meta` still learns what the server speaks.
    expect((await handleMcpMessage(req("server/discover"), ctx, tools, options))?.result).toEqual(res?.result);
  });

  it("gets resultType and the server's identity on every result, and freshness on a list", async () => {
    const list = await handleMcpMessage(modern("tools/list"), ctx, tools, options);
    expect(list?.result).toEqual({
      tools: [tools[0]!.def],
      resultType: "complete",
      _meta: { "io.modelcontextprotocol/serverInfo": serverInfo },
      ttlMs: MCP_LIST_TTL_MS,
      cacheScope: "private",
    });
    const call = await handleMcpMessage(modern("tools/call", { name: "look", arguments: {} }), ctx, tools, options);
    expect(call?.result).toEqual({
      content: [{ type: "text", text: "seen" }],
      structuredContent: { seen: true },
      resultType: "complete",
      _meta: { "io.modelcontextprotocol/serverInfo": serverInfo },
    });
  });

  it("naming a version this server does not speak is refused with the ones it does (HTTP 400)", async () => {
    const body = req("tools/list", { _meta: { ...meta, "io.modelcontextprotocol/protocolVersion": "1900-01-01" } });
    const res = await handleMcpMessage(body, ctx, tools, options);
    expect(res?.error).toEqual({
      code: -32022,
      message: "Unsupported protocol version",
      data: { supported: [...SUPPORTED_PROTOCOL_VERSIONS], requested: "1900-01-01" },
    });
    expect(mcpHttpStatus(body, res!)).toBe(400);
  });

  it("without the client's capabilities is malformed (-32602, HTTP 400)", async () => {
    const body = req("tools/list", { _meta: { "io.modelcontextprotocol/protocolVersion": MODERN_PROTOCOL_VERSION } });
    const res = await handleMcpMessage(body, ctx, tools, options);
    expect(res?.error?.code).toBe(-32602);
    expect(mcpHttpStatus(body, res!)).toBe(400);
  });

  it("for a method this server does not have is a 404; the same from a legacy client stays 200", async () => {
    const body = modern("resources/list");
    const res = await handleMcpMessage(body, ctx, tools, options);
    expect(res?.error?.code).toBe(-32601);
    expect(mcpHttpStatus(body, res!)).toBe(404);
    const old = req("resources/list");
    expect(mcpHttpStatus(old, (await handleMcpMessage(old, ctx, tools, options))!)).toBe(200);
  });

  it("calling an unknown tool is still an answer the model reads, with HTTP 200", async () => {
    const body = modern("tools/call", { name: "gone" });
    const res = await handleMcpMessage(body, ctx, tools, options);
    expect(res?.error?.code).toBe(-32602);
    expect(mcpHttpStatus(body, res!)).toBe(200);
  });
});

describe("a legacy request", () => {
  it("is answered exactly as before: initialize, ping and lists gain no field", async () => {
    const init = await handleMcpMessage(req("initialize", { protocolVersion: "2025-03-26" }), ctx, tools, options);
    expect(init?.result).toEqual({ protocolVersion: "2025-03-26", capabilities: { tools: {} }, serverInfo, instructions });
    // A handshake naming the new revision is still a handshake: it gets the newest handshake revision.
    const odd = await handleMcpMessage(req("initialize", { protocolVersion: MODERN_PROTOCOL_VERSION }), ctx, tools, options);
    expect((odd?.result as { protocolVersion: string }).protocolVersion).toBe(LATEST_PROTOCOL_VERSION);
    expect((await handleMcpMessage(req("ping"), ctx, tools, options))?.result).toEqual({});
    expect((await handleMcpMessage(req("tools/list"), ctx, tools, options))?.result).toEqual({ tools: [tools[0]!.def] });
  });

  it("naming an older version in _meta is served as that older version", async () => {
    const body = req("tools/list", { _meta: { "io.modelcontextprotocol/protocolVersion": "2025-06-18" } });
    expect((await handleMcpMessage(body, ctx, tools, options))?.result).toEqual({ tools: [tools[0]!.def] });
  });
});

describe("the Streamable HTTP check", () => {
  const post = (body: unknown, headers: Record<string, string>) =>
    serveMcpPost(new Request("https://x.test/api/mcp", { method: "POST", headers, body: JSON.stringify(body) }), {
      authenticate: async () => ctx,
      dispatch: (b, c) => handleMcpMessage(b, c, tools, options),
    });

  it("serves a modern request whose headers match its body", async () => {
    const body = modern("tools/call", { name: "look", arguments: {} });
    const res = await post(body, modernRequestHeaders("tools/call", body.params));
    expect(res.status).toBe(200);
    expect(((await res.json()) as { result: { resultType: string } }).result.resultType).toBe("complete");
  });

  it("refuses a header that disagrees with the body, or is missing, with -32020 and HTTP 400", async () => {
    const body = modern("tools/call", { name: "look", arguments: {} });
    const good = modernRequestHeaders("tools/call", body.params);
    const variants: Array<Record<string, string>> = [
      { ...good, "mcp-name": "other" },
      { ...good, "mcp-method": "tools/list" },
      { ...good, "mcp-protocol-version": "2025-06-18" },
      { "mcp-protocol-version": MODERN_PROTOCOL_VERSION, "mcp-method": "tools/call" },
      { "mcp-method": "tools/call", "mcp-name": "look" },
    ];
    for (const headers of variants) {
      const res = await post(body, headers);
      expect(res.status, JSON.stringify(headers)).toBe(400);
      expect(((await res.json()) as { error: { code: number } }).error.code).toBe(-32020);
    }
    // A header naming the new revision on a body that names none.
    expect((await post(req("tools/list"), { "mcp-protocol-version": MODERN_PROTOCOL_VERSION, "mcp-method": "tools/list" })).status).toBe(400);
  });

  it("reads an Mcp-Name sent in the base64 sentinel", async () => {
    const odd = "ünïcode tool";
    expect(encodeMcpHeaderValue(odd)).toBe(`=?base64?${Buffer.from(odd).toString("base64")}?=`);
    const body = modern("tools/call", { name: odd });
    expect(mcpHeaderRefusal(new Headers(modernRequestHeaders("tools/call", body.params)), body)).toBeNull();
  });

  it("leaves a legacy request alone: no headers needed, every answer 200", async () => {
    const res = await post(req("tools/call", { name: "gone" }), {});
    expect(res.status).toBe(200);
    expect(((await res.json()) as { error: { code: number } }).error.code).toBe(-32602);
    const after = await post(req("tools/list"), { "mcp-protocol-version": "2025-06-18" });
    expect(after.status).toBe(200);
    expect(await after.json()).toEqual({ jsonrpc: "2.0", id: 7, result: { tools: [tools[0]!.def] } });
  });
});

describe("the client side", () => {
  it("tells a modern server's refusal from a legacy server's", () => {
    expect(isModernRefusal(400, { code: -32022 })).toBe(true);
    expect(isModernRefusal(400, { code: -32020 })).toBe(true);
    expect(isModernRefusal(404, { code: -32601 })).toBe(true);
    // An SDK server on 2025-11-25 refuses the header with its own code: legacy, so fall back.
    expect(isModernRefusal(400, { code: -32000 })).toBe(false);
    expect(isModernRefusal(400, undefined)).toBe(false);
    expect(isModernRefusal(200, { code: -32601 })).toBe(false);
  });
});
