import { describe, expect, it } from "vitest";
import { MCP_SERVERS } from "@codefox/shared/mcp/connect.ts";
import { contract, CONTRACTS, contractTools, inTree } from "./contracts.testkit";
import { COMPACT_TOOLS, gatewayListing } from "./gateway";
import { isHidden } from "./hidden";
import { isGatewayOwnedName, isLegacyGatewayName, LEGACY_GATEWAY_TOOL_NAMES, LEGACY_WORKFLOW_PROMPT_NAMES, resolveLegacyGatewayName } from "./legacy-names";
import { callApp, namespacedName, NOT_ON_THE_GATEWAY, prefixFor, routeName, SUITE_PRODUCTS, TOOL_NAME_RE } from "./names";
import { SUITE_WORKFLOWS } from "./workflows";
import { buildIndex, searchTools, type IndexableTool } from "./toolindex";
import { TOOL_LIMIT, TOOLSETS, type Toolset } from "./toolsets";

/**
 * The gateway's contract. Its tool list is derived — every product's own
 * tools, prefixed — so instead of an `mcp-contract.json` of its own, this
 * builds the full name set from the seven committed contracts and checks that
 * every name the gateway could ever list is valid and unique, and routes back
 * to the product and tool it came from. A product adding a tool whose
 * prefixed name breaks MCP's rule fails here, in that product's PR.
 */

describe("the gateway's derived tool contract", () => {
  it("names a contract file for every product it fronts", () => {
    expect(Object.keys(CONTRACTS).sort()).toEqual(SUITE_PRODUCTS.map((p) => p.prefix).sort());
  });

  it("gives every product with an MCP server a prefix, or says why the gateway leaves it out", () => {
    // Both halves matter. A fleet server with neither a prefix nor an entry in `NOT_ON_THE_GATEWAY` is one
    // `planReach` skips without anybody deciding to skip it, which is the bug this was written for; an entry in
    // both would be a prefix that does nothing. Culpeo is the first exclusion (2026-10-30): its dot-separated
    // tool names cannot survive `<prefix>_<tool>`.
    for (const server of MCP_SERVERS) {
      const prefix = prefixFor(server.app);
      const excused = NOT_ON_THE_GATEWAY[server.app];
      expect(Boolean(prefix) !== Boolean(excused), `${server.app}: prefixed or excused, not both and not neither`).toBe(true);
    }
  });

  it("keeps every prefix free of `_`, so the first `_` always splits prefix from tool", () => {
    for (const { prefix } of SUITE_PRODUCTS) expect(prefix).toMatch(/^[a-z]+$/);
  });

  it("lists every committed tool under a valid, unique name that routes back to it", () => {
    const all: string[] = [];
    for (const product of SUITE_PRODUCTS) {
      if (!inTree(CONTRACTS[product.prefix]!)) continue;
      const tools = contractTools(product.prefix);
      expect(tools.length, product.prefix).toBeGreaterThan(0);
      for (const tool of tools) {
        const name = namespacedName(product.prefix, tool);
        expect(name, `${product.prefix} ${tool} would be dropped: ${product.prefix}_${tool}`).not.toBeNull();
        expect(name).toMatch(TOOL_NAME_RE);
        expect(routeName(name!)).toEqual({ product, tool });
        all.push(name!);
      }
    }
    expect(new Set(all).size).toBe(all.length);
    // Sanity on the size of what a client is handed.
    expect(all.length).toBeGreaterThan(300);
  });

  it("aliases every pre-rename gateway name to an advertised tool or workflow, and nothing else", () => {
    // The product owner renamed the gateway; the contract rule keeps every old name
    // callable. This holds the map to exactly what exists today: one alias per advertised name, no
    // alias for a name the gateway never had, and every alias resolving under MCP's rule.
    const advertised = new Set([
      ...COMPACT_TOOLS.map((t) => t.name),
      ...gatewayListing(false).map((t) => t.name),
      ...SUITE_WORKFLOWS.map((w) => w.name),
    ]);
    const legacyTargets = new Set([...Object.values(LEGACY_GATEWAY_TOOL_NAMES), ...Object.values(LEGACY_WORKFLOW_PROMPT_NAMES)]);
    // Every alias lands on an advertised name, and every advertised name without an alias is one
    // added after the rename (which never had a `codefox_*` spelling) - exactly these, so a new
    // tool is a deliberate line here, never a silent gap in the alias map.
    expect([...legacyTargets].every((n) => advertised.has(n))).toBe(true);
    expect(
      [...advertised].filter((n) => !legacyTargets.has(n) && n.startsWith("foxden_")).sort(),
    ).toEqual(["foxden_list_toolsets"]);
    for (const [oldName, newName] of [...Object.entries(LEGACY_GATEWAY_TOOL_NAMES), ...Object.entries(LEGACY_WORKFLOW_PROMPT_NAMES)]) {
      expect(oldName).toMatch(/^codefox_[a-z_]+$/);
      expect(oldName.slice("codefox".length)).toBe(newName.slice("foxden".length));
      expect(resolveLegacyGatewayName(oldName)).toBe(newName);
      expect(routeName(oldName)).toBeNull();
    }
    // A name that was never the gateway's stays unknown, new or old spelling.
    expect(isGatewayOwnedName("foxden_nonsense")).toBe(true);
    expect(isLegacyGatewayName("foxden_status")).toBe(false);
    expect(isLegacyGatewayName("codefox_nonsense")).toBe(false);
    expect(resolveLegacyGatewayName("foxden_status")).toBe("foxden_status");
    expect(resolveLegacyGatewayName("fennec_list_deals")).toBe("fennec_list_deals");
  });
});

describe("the named toolsets, against the committed contracts", () => {
  /** What a client is handed: each product's share of the set, plus the gateway's own tools as that set lists them (`gatewayListing`). */
  const size = (set: Toolset): number =>
    set.prefixes.reduce((n, p) => n + new Set(set.only?.[p] ?? contractTools(p)).size, gatewayListing(set.only !== undefined).length);

  // The whole-product sets of #2347, far over the limit. Cutting one down drops
  // tools from a connection already using it and needs Cape's and Pulse's own job
  // sets, so it is a decision, not a side effect. Nothing joins this list; take a
  // name off it when that set is cut down, or this fails.
  const WHOLE_PRODUCT_SETS = ["delivery", "sales", "support"];

  it("keeps every set within what a client can take", () => {
    const over = Object.keys(TOOLSETS).filter((name) => size(TOOLSETS[name]!) > TOOL_LIMIT);
    // Without every product's contract (Pulse is not in the public export) a set can only shrink: none may join.
    if (Object.values(CONTRACTS).every(inTree)) expect(over.sort()).toEqual(WHOLE_PRODUCT_SETS);
    else expect(over.filter((name) => !WHOLE_PRODUCT_SETS.includes(name))).toEqual([]);
  });

  it("names only tools the product has, once each", () => {
    for (const [name, set] of Object.entries(TOOLSETS)) {
      for (const [prefix, tools] of Object.entries(set.only ?? {})) {
        expect(set.prefixes, `${name}: ${prefix}`).toContain(prefix);
        if (!inTree(CONTRACTS[prefix]!)) continue;
        const known = new Set(contractTools(prefix));
        expect(tools.filter((t) => !known.has(t)), name).toEqual([]);
        expect(new Set(tools).size, name).toBe(tools.length);
      }
    }
  });

  it("names no hidden tool, which the listing would leave out anyway", () => {
    for (const [name, set] of Object.entries(TOOLSETS)) {
      for (const [prefix, tools] of Object.entries(set.only ?? {})) {
        expect(tools.filter((t) => isHidden(`${prefix}_${t}`, "")), name).toEqual([]);
      }
    }
  });
});

/**
 * What `foxden_find_tools` answers for the questions people actually ask, against every product's
 * committed tools as the gateway would list them (hidden ones left out). The contracts carry names and
 * parameters only, no descriptions, so this is the floor: a live listing adds each tool's own words. A
 * renamed tool, a new near-twin or a ranking change that loses one of these fails here, not in a chat.
 */
describe("the tool index, against the committed contracts", () => {
  const listed: IndexableTool[] = SUITE_PRODUCTS.filter((p) => inTree(CONTRACTS[p.prefix]!)).flatMap((p) =>
    Object.entries(contract(p.prefix))
      .map(([tool, c]) => ({
        name: `${p.prefix}_${tool}`,
        inputSchema: { properties: Object.fromEntries(c.params.map((param) => [param, { type: "string" }])) },
      }))
      .filter((t) => !isHidden(t.name, "")),
  );
  const index = buildIndex(listed);

  /** [what a person types, the tool it must find in its first three]. */
  const CASES: Array<[string, string]> = [
    ["assign leads to a rep", "fennec_assign_leads"],
    ["move deal to won stage", "fennec_move_deal_stage"],
    ["forecast by month", "fennec_forecast_by_month"],
    ["edit quote line", "fennec_update_quote_line"],
    ["void signature document", "corsac_void_document"],
    ["cancel the signature request", "corsac_void_document"],
    ["send form invites", "pampas_send_invites"],
    ["search pages in library", "library_search"],
    ["hang up the call", "cape_hang_up_call"],
    ["create work item ticket", "pulse_create_work_item"],
    ["file a bug", "pulse_raise_work_item"],
    ["invite a person to an organisation", "admin_invite_person"],
    ["reply to support conversation", "culpeo_send_message"],
    // Typed badly: typos, half words, words run together.
    ["asign leeds", "fennec_assign_leads"],
    ["pipline stages", "fennec_pipeline_by_stage"],
    ["dupl compan", "fennec_list_duplicate_companies"],
    ["trasncript", "cape_get_call_transcript"],
    ["hangup cal", "cape_hang_up_call"],
    ["invte persn", "admin_invite_person"],
  ];

  for (const [query, expected] of CASES) {
    const prefix = expected.split("_", 1)[0]!;
    it.skipIf(!inTree(CONTRACTS[prefix]!))(`finds ${expected} for "${query}"`, () => {
      expect(searchTools(index, query, { limit: 3 }).map((t) => t.name)).toContain(expected);
    });
  }

  it("keeps a query naming an app, misspelt, inside that app", () => {
    expect(searchTools(index, "fenec deals", { limit: 5 }).every((t) => t.name.startsWith("fennec_"))).toBe(true);
  });
});

describe("naming", () => {
  it("refuses a name MCP would reject rather than shortening it", () => {
    expect(namespacedName("fennec", "x".repeat(57))).toBe(`fennec_${"x".repeat(57)}`);
    expect(namespacedName("fennec", "x".repeat(58))).toBeNull();
    expect(namespacedName("fennec", "has space")).toBeNull();
    expect(namespacedName("fennec", "dotted.name")).toBeNull();
  });

  it("routes only known prefixes, and keeps the rest of the name whole", () => {
    expect(routeName("fennec_set_pipeline_pulse_handoff_stage")?.tool).toBe("set_pipeline_pulse_handoff_stage");
    expect(routeName("arctic_search_meetings")?.product.app).toBe("recall");
    expect(routeName("admin_list_people")?.product.app).toBe("management");
    expect(routeName("cape_list_calls")).toEqual({ product: { app: "cape", prefix: "cape" }, tool: "list_calls" });
    expect(routeName("recall_search_meetings")).toBeNull();
    expect(routeName("fennec_")).toBeNull();
    expect(routeName("_x")).toBeNull();
    expect(routeName("nounderscore")).toBeNull();
  });
});

describe("callApp", () => {
  it("names the product a gateway row's tool belongs to, not Admin", () => {
    expect(callApp("management", "fennec_list_deals")).toBe("fennec");
    expect(callApp("management", "arctic_search_meetings")).toBe("recall");
    expect(callApp("management", "admin_list_people")).toBe("management");
    expect(callApp("management", "foxden_search")).toBe("management");
    expect(callApp("management", "codefox_call")).toBe("management");
  });

  it("keeps a product's own row as it was recorded", () => {
    expect(callApp("fennec", "list_deals")).toBe("fennec");
    expect(callApp("corsac", "fennec_like_name")).toBe("corsac");
  });
});
