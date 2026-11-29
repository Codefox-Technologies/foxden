import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { checkParityFile, scanOperations } from "@codefox/shared/mcp/parity.ts";

const root = fileURLToPath(new URL("..", import.meta.url));

/**
 * Everything a screen of Culpeo does, a tool does (packages/shared/src/mcp/AGENTS.md): each page, route and
 * server action is named in mcp-parity.json with the tool that does the same, or one of three exemptions.
 */
describe("MCP parity", () => {
  it("names a tool or an exemption for every operation a screen can run", () => {
    const { problems } = checkParityFile({
      file: fileURLToPath(new URL("../lib/mcp/mcp-parity.json", import.meta.url)),
      contractFile: fileURLToPath(new URL("../lib/mcp/mcp-contract.json", import.meta.url)),
      ops: scanOperations({ root, appDirs: ["app"], actionDirs: ["app", "lib", "components"] }),
      update: process.env.UPDATE_MCP_PARITY === "1",
    });
    expect(problems).toEqual([]);
  });
});
