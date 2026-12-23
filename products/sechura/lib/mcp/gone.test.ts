import { describe, expect, it } from "vitest";
import type { WorkMcpCtx } from "./tools";
import contract from "./mcp-contract.json";
import { GONE_TOOLS, handleMcpMessage } from "./server";

describe("tools that went", () => {
  it.each(Object.keys(GONE_TOOLS))("%s answers with what does its job now", async (name) => {
    expect(contract).not.toHaveProperty(name);
    const ctx = { actor: { scope: "readwrite" } } as unknown as WorkMcpCtx;
    const answer = await handleMcpMessage({ method: "tools/call", params: { name, arguments: {} } }, ctx, []);
    expect(answer).toMatchObject({ error: { code: "unknown_tool", message: `${name} is gone. ${GONE_TOOLS[name]}` } });
    const named = GONE_TOOLS[name]!.match(/\b[a-z]+(?:_[a-z]+)+\b/g) ?? [];
    expect(named.length).toBeGreaterThan(0);
    for (const tool of named) expect(contract).toHaveProperty(tool);
  });
});
