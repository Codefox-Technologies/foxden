import { describe, expect, it, vi } from "vitest";
import type { McpCaller } from "@/modules/mcp-keys/service";
import { handleMcpMessage, toolText, type McpToolset } from "./protocol";

/**
 * The protocol layer owns exactly one access rule — writes need
 * `management:owner` — and it owns it *centrally* so that a new tool cannot
 * forget it. Every test here names the thing that would go wrong.
 */

const owner: McpCaller = {
  keyId: "mck_1",
  identityId: "idn_owner",
  email: "ty@codefox.ai",
  orgId: "org_codefox",
  role: "owner",
};
const member: McpCaller = { ...owner, keyId: "mck_2", identityId: "idn_member", role: "member" };

const readHandler = vi.fn(async () => toolText("read ok"));
const writeHandler = vi.fn(async () => toolText("write ok"));

const tools: McpToolset = [
  {
    def: { name: "list_people", description: "read", inputSchema: { type: "object" } },
    write: false,
    handler: readHandler,
  },
  {
    def: { name: "grant_app", description: "write", inputSchema: { type: "object" } },
    write: true,
    handler: writeHandler,
  },
];

const call = (name: string, args: Record<string, unknown> = {}) => ({
  jsonrpc: "2.0",
  id: 1,
  method: "tools/call",
  params: { name, arguments: args },
});

describe("handshake", () => {
  it("echoes a supported protocol version and advertises tools", async () => {
    const res = await handleMcpMessage(
      { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26" } },
      owner,
      tools,
    );
    expect(res?.result).toMatchObject({
      protocolVersion: "2025-03-26",
      capabilities: { tools: {} },
    });
  });

  it("answers a notification with null, never a response body", async () => {
    expect(await handleMcpMessage({ jsonrpc: "2.0", method: "notifications/initialized" }, owner, tools)).toBeNull();
  });
});

describe("writes are owner-only", () => {
  it("refuses a write tool for a member, as a readable result rather than a fault", async () => {
    writeHandler.mockClear();
    const res = await handleMcpMessage(call("grant_app"), member, tools);

    expect(writeHandler).not.toHaveBeenCalled();
    expect(res?.result).toMatchObject({ isError: true });
    expect(JSON.stringify(res?.result)).toContain("management:owner");
  });

  it("lets a member call read tools", async () => {
    const res = await handleMcpMessage(call("list_people"), member, tools);
    expect((res?.result as { isError?: boolean }).isError).toBeFalsy();
    expect(JSON.stringify(res?.result)).toContain("read ok");
  });

  it("hides write tools from a member's tools/list", async () => {
    const asMember = await handleMcpMessage({ jsonrpc: "2.0", id: 1, method: "tools/list" }, member, tools);
    const asOwner = await handleMcpMessage({ jsonrpc: "2.0", id: 1, method: "tools/list" }, owner, tools);

    expect((asMember?.result as { tools: unknown[] }).tools).toHaveLength(1);
    expect((asOwner?.result as { tools: unknown[] }).tools).toHaveLength(2);
  });

  it("runs onWrite before the handler, and a refusal stops the write", async () => {
    writeHandler.mockClear();
    const order: string[] = [];
    const res = await handleMcpMessage(call("grant_app"), owner, tools, async () => {
      order.push("onWrite");
      return "refused by the channel";
    });

    expect(order).toEqual(["onWrite"]);
    expect(writeHandler).not.toHaveBeenCalled();
    expect(JSON.stringify(res?.result)).toContain("refused by the channel");
  });

  it("does not run onWrite for a read tool", async () => {
    const onWrite = vi.fn(async () => null);
    await handleMcpMessage(call("list_people"), owner, tools, onWrite);
    expect(onWrite).not.toHaveBeenCalled();
  });
});

describe("failure shapes", () => {
  it("returns a tool failure as a result, so the model can retry", async () => {
    const failing: McpToolset = [
      {
        def: { name: "boom", description: "", inputSchema: { type: "object" } },
        write: false,
        handler: async () => {
          throw new Error("no identity idn_nope");
        },
      },
    ];
    const res = await handleMcpMessage(call("boom"), owner, failing);
    expect(res?.error).toBeUndefined();
    expect(res?.result).toMatchObject({ isError: true });
    expect(JSON.stringify(res?.result)).toContain("no identity idn_nope");
  });

  it("rejects batches rather than half-supporting them", async () => {
    const res = await handleMcpMessage([call("list_people")], owner, tools);
    expect(res?.error?.code).toBe(-32600);
  });

  it("truncates an unknown method name instead of echoing it whole", async () => {
    const res = await handleMcpMessage(
      { jsonrpc: "2.0", id: 1, method: "x".repeat(500) },
      owner,
      tools,
    );
    expect(res?.error?.code).toBe(-32601);
    expect(res?.error?.message.length).toBeLessThan(100);
  });
});

describe("the directive check fails closed", () => {
  it("refuses with directive_unavailable when onEnforce throws, and never runs the tool", async () => {
    readHandler.mockClear();
    const onCallCompleted = vi.fn(async () => {});
    const res = await handleMcpMessage(call("list_people"), owner, tools, {
      onEnforce: async () => {
        throw new Error("relation mcp_disabled_keys does not exist");
      },
      onCallCompleted,
    });

    expect(readHandler).not.toHaveBeenCalled();
    expect(res?.result).toMatchObject({ isError: true });
    expect(JSON.stringify(res?.result)).toContain("directive_unavailable");
    expect(onCallCompleted).toHaveBeenCalledWith(
      expect.objectContaining({ status: "refused", errorCode: "directive_unavailable" }),
    );
  });
});
