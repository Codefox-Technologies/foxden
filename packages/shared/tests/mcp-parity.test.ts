import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  checkParity,
  checkParityFile,
  exportedNames,
  isServerActionFile,
  nestRoutes,
  scanOperations,
  urlOf,
} from "../src/mcp/parity.ts";

function tree(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "parity-"));
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), body);
  }
  return root;
}

describe("reading a product's operations", () => {
  it("drops route groups and slots from a URL, keeps dynamic segments", () => {
    expect(urlOf("/a/app", "/a/app/(crm)/deals/[id]/@modal/page.tsx")).toBe("/deals/[id]");
    expect(urlOf("/a/app", "/a/app/page.tsx")).toBe("/");
  });

  it("knows a server action file by its first statement, not by the words in a comment", () => {
    expect(isServerActionFile(`// a note\n"use server";\nexport async function a() {}`)).toBe(true);
    expect(isServerActionFile(`/** a "use server" file may not export a const */\nexport const a = 1;`)).toBe(false);
    expect(isServerActionFile(`import x from "y";\n"use server";`)).toBe(false);
  });

  it("reads every value export shape and skips types", () => {
    const names = exportedNames(
      [
        "export async function moveDeal() {}",
        "export const saveDeal = action(async () => {});",
        "export { archive, restore as restoreDeal };",
        "export type { Deal };",
        "export interface X {}",
        "export const { GET, POST } = handlers;",
        "// export async function commented() {}",
      ].join("\n"),
    );
    expect(names).toEqual(["GET", "POST", "archive", "moveDeal", "restoreDeal", "saveDeal"]);
  });

  it("joins a Nest controller's prefix to each method's path", () => {
    const src = `@Controller('work-items/:itemId/comments')\nclass A {\n @Get() list() {}\n @Post(':id/pin') pin() {}\n}\n@Controller()\nclass B { @Delete('x') d() {} }`;
    expect(nestRoutes(src)).toEqual(["GET /work-items/:itemId/comments", "POST /work-items/:itemId/comments/:id/pin", "DELETE /x"]);
  });

  it("lists pages, route handlers and actions, skipping tests", () => {
    const root = tree({
      "app/(app)/deals/page.tsx": "export default function P() {}",
      "app/api/deals/route.ts": "export async function GET() {}\nexport const POST = wrap(h);\nexport const dynamic = 'force-dynamic';",
      "app/(app)/deals/actions.ts": `"use server";\nexport async function moveDeal() {}`,
      "app/(app)/deals/actions.test.ts": `"use server";\nexport async function notAnAction() {}`,
      "lib/helpers.ts": "export function helper() {}",
    });
    expect(scanOperations({ root, appDirs: ["app"] })).toEqual([
      "action:app/(app)/deals/actions.ts#moveDeal",
      "page:/deals",
      "route:GET /api/deals",
      "route:POST /api/deals",
    ]);
  });
});

describe("holding the map to the operations", () => {
  const tools = new Set(["move_deal", "list_deals"]);

  it("fails a new operation with no tool, a stale entry, an unknown tool and a vague exemption", () => {
    const check = checkParity(["page:/deals", "action:a#move", "route:POST /api/hook", "route:GET /api/x"], {
      "page:/deals": "list_deals",
      "action:a#move": "moove_deal",
      "route:POST /api/hook": { exempt: "machine", why: "short" },
      "page:/gone": "list_deals",
    }, tools);
    expect(check).toEqual({
      unmapped: ["route:GET /api/x"],
      stale: ["page:/gone"],
      unknownTools: ["action:a#move -> moove_deal"],
      badExemptions: ["route:POST /api/hook"],
    });
  });

  it("refuses an exemption kind it does not know: a person's own read or write always has a tool", () => {
    const check = checkParity(["page:/settings"], { "page:/settings": { exempt: "minor" as never, why: "too small to matter" } }, tools);
    expect(check.badExemptions).toEqual(["page:/settings"]);
  });

  it("re-records new operations as null, which still fails, and never invents a tool", () => {
    const root = tree({ "mcp-contract.json": JSON.stringify({ list_deals: { params: [], required: [] } }) });
    const file = join(root, "mcp-parity.json");
    writeFileSync(file, JSON.stringify({ "page:/deals": "list_deals", "page:/gone": "list_deals" }));
    const result = checkParityFile({ file, contractFile: join(root, "mcp-contract.json"), ops: ["page:/deals", "page:/new"], update: true });
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ "page:/deals": "list_deals", "page:/new": null });
    expect(result.problems).toEqual(["no MCP tool for page:/new: name the tool in mcp-parity.json, or build it"]);
  });
});
