import { describe, expect, it } from "vitest";
import { SUITE_PRODUCTS } from "./names";
import { gatewayCatalogue, inTree, productCatalogue, SOURCES } from "./toolcatalogue.testkit";

/**
 * The offline catalogue the tool index's eval and description lint read (`toolcatalogue.testkit.ts`). It parses each
 * product's tool definitions rather than running them, so this is what notices when a product starts writing its
 * tools a way the parser does not follow: every contracted tool must be found, with its words.
 */

const products = SUITE_PRODUCTS.map((p) => p.prefix).filter(inTree);
const catalogues = new Map(products.map((p) => [p, productCatalogue(p)]));

describe("the tool catalogue", () => {
  it("names a source for every product the gateway fronts, and no other", () => {
    expect(Object.keys(SOURCES).sort()).toEqual(SUITE_PRODUCTS.map((p) => p.prefix).sort());
  });

  it("finds every contracted tool's definition, with a description", () => {
    const lost = [...catalogues].flatMap(([p, tools]) => tools.filter((t) => !t.file || !t.description.trim()).map((t) => `${p}_${t.tool}`));
    expect(lost, "contracted tools whose definition toolcatalogue.testkit.ts could not read (a new way of writing a tool?)").toEqual([]);
  });

  it("reads what almost every parameter says, or that it says nothing", () => {
    let seen = 0;
    let all = 0;
    for (const tools of catalogues.values()) {
      for (const t of tools) {
        for (const [param, words] of Object.entries(t.params)) {
          if (param === "confirm") continue;
          all++;
          if (words !== undefined) seen++;
        }
      }
    }
    expect(seen / all).toBeGreaterThan(0.9);
  });

  it("reads each tool's hints, so the index knows which tools only read", () => {
    const unknown = [...catalogues].flatMap(([p, tools]) => tools.filter((t) => t.readOnly === undefined).map((t) => `${p}_${t.tool}`));
    expect(unknown).toEqual([]);
  });

  it("follows the suite's ways of writing a tool", () => {
    const tool = (prefix: string, name: string) => catalogues.get(prefix)?.find((t) => t.tool === name);
    // An SDK registerTool with a zod shape (Fennec), and a zod enum's values.
    const deals = tool("fennec", "list_deals")!;
    expect(deals.params.pipelineSlug).toMatch(/list_pipelines/);
    expect(deals.values.status).toEqual(["open", "won", "lost"]);
    expect(deals.readOnly).toBe(true);
    // A route param named by the definition (Cape), and a JSON-schema object (Corsac, Admin).
    expect(tool("cape", "get_call")!.params.interactionId).toBeTruthy();
    expect(tool("corsac", "get_document")!.params.document_id).toMatch(/search_documents/);
    expect(tool("admin", "read_audit")!.readOnly).toBe(true);
    expect(tool("admin", "revoke_app")!.readOnly).toBe(false);
  });

  it("lists the suite as the gateway would: prefixed, hidden tools gone", () => {
    const names = new Set(gatewayCatalogue().map((t) => t.name));
    expect(names.has("fennec_list_deals")).toBe(true);
    expect(names.has("fennec_assign_lead")).toBe(false);
    expect(names.has("library_backlinks")).toBe(false);
  });
});
