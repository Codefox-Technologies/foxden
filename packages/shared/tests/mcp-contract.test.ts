import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  contractBreaks,
  contractGaps,
  contractOf,
  formatContract,
  unknownToolMessage,
  type ListedTool,
} from "../src/mcp/contract.ts";
import { checkContractFile } from "../src/mcp/contract-file.ts";

const tool = (name: string, params: string[], required: string[] = []): ListedTool => ({
  name,
  inputSchema: { properties: Object.fromEntries(params.map((p) => [p, {}])), required },
});

const shipped = contractOf([tool("list_items", ["limit", "cursor"]), tool("get_item", ["id"], ["id"])]);

describe("tool contract", () => {
  it("records params and required sorted, tools by name", () => {
    expect(shipped).toEqual({
      get_item: { params: ["id"], required: ["id"] },
      list_items: { params: ["cursor", "limit"], required: [] },
    });
    expect(Object.keys(shipped)).toEqual(["get_item", "list_items"]);
    expect(contractOf([{ name: "bare" }])).toEqual({ bare: { params: [], required: [] } });
  });

  it("an additive change breaks nothing and is reported as a gap", () => {
    const next = contractOf([
      tool("list_items", ["limit", "cursor", "q"]),
      tool("get_item", ["id"], ["id"]),
      tool("search", ["q"], ["q"]),
    ]);
    expect(contractBreaks(shipped, next)).toEqual([]);
    expect(contractGaps(shipped, next)).toEqual(['list_items: new parameter "q"', "search: new tool"]);
  });

  it("relaxing a required parameter is safe", () => {
    const next = contractOf([tool("list_items", ["limit", "cursor"]), tool("get_item", ["id"])]);
    expect(contractBreaks(shipped, next)).toEqual([]);
    expect(contractGaps(shipped, next)).toEqual(['get_item: "id" is now optional']);
  });

  it("removing a tool, removing a parameter or requiring one breaks", () => {
    const next = contractOf([tool("list_items", ["limit", "cursor"], ["limit"])]);
    expect(contractBreaks(shipped, next)).toEqual([
      "get_item: tool removed or renamed (keep the old name and route it to the new code)",
      'list_items: parameter "limit" is now required (old clients omit it)',
    ]);
    const dropped = contractOf([tool("list_items", ["limit"]), tool("get_item", ["id"], ["id"])]);
    expect(contractBreaks(shipped, dropped)).toEqual(['list_items: parameter "cursor" removed (old clients still send it)']);
  });

  it("the unknown-tool answer names the tool and how to refresh", () => {
    const msg = unknownToolMessage(`x${"y".repeat(100)}`);
    expect(msg.startsWith(`Unknown tool: x${"y".repeat(63)}.`)).toBe(true);
    expect(msg).toContain("reconnect");
  });
});

describe("checkContractFile", () => {
  const dir = mkdtempSync(join(tmpdir(), "mcp-contract-"));

  it("re-records gaps only when asked, and never over a break", () => {
    const file = join(dir, "mcp-contract.json");
    writeFileSync(file, formatContract(shipped));
    const grown = [tool("list_items", ["limit", "cursor"]), tool("get_item", ["id"], ["id"]), tool("search", ["q"])];

    expect(checkContractFile(file, grown, false)).toEqual({ breaks: [], gaps: ["search: new tool"] });
    expect(checkContractFile(file, grown, true)).toEqual({ breaks: [], gaps: [] });
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual(contractOf(grown));

    const before = readFileSync(file, "utf8");
    const shrunk = [tool("get_item", ["id"], ["id"]), tool("brand_new", [])];
    const check = checkContractFile(file, shrunk, true);
    expect(check.breaks).toHaveLength(2);
    expect(check.gaps).toEqual(["brand_new: new tool"]);
    expect(readFileSync(file, "utf8")).toBe(before);
  });

  it("a missing file records everything as new", () => {
    const file = join(dir, "absent.json");
    expect(checkContractFile(file, [tool("a", [])], false).gaps).toEqual(["a: new tool"]);
  });
});
