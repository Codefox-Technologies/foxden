import { expect, it, vi } from "vitest";
import { TOOL_BACKENDS } from "@codefox/shared/mcp/connect.ts";
import { contract, CONTRACTS, inTree } from "./contracts.testkit";

vi.mock("@/db/client", () => ({ db: {} }));

const { LARGE_BODY_TOOLS } = await import("./body");
const { LONG_CALL_TOOLS } = await import("./call");
const { SEARCH_TARGETS } = await import("./discover");
const { GATEWAY_TOOLS } = await import("./gateway-tools");
const { namespacedName, prefixFor, routeName, SUITE_PRODUCTS } = await import("./names");
const { OUTSIDE, READS } = await import("./outside");
const { CONTENT_TOOLS, NOT_SCHEDULABLE } = await import("./schedule");
const { TOOLSETS, TOOL_LIMIT } = await import("./toolsets");
const { renderWorkflow, SUITE_WORKFLOWS } = await import("./workflows");

/**
 * A product may take a tool away, so each name the gateway lists is held to the contract its product
 * committed.
 */
it("every tool the gateway names is one its product has, with the arguments it is given", () => {
  const wrong: string[] = [];
  const hold = (where: string, name: string, args: readonly string[] = []) => {
    const route = routeName(name);
    // A folder's verb and a query's record type are in no contract, and a product not in this copy of the
    // repository has none to read.
    if (!route || route.tool.includes(".") || !inTree(CONTRACTS[route.product.prefix]!)) return;
    const tool = contract(route.product.prefix)[route.tool];
    if (!tool) wrong.push(`${where}: ${name}`);
    else wrong.push(...args.filter((a) => !tool.params.includes(a)).map((a) => `${where}: ${name} --${a}`));
  };
  for (const w of SUITE_WORKFLOWS) {
    for (const s of w.steps) hold(w.name, s.tool, s.args);
    for (const name of renderWorkflow(w, {}, { tools: new Set(), compact: false }).match(/\b[a-z]+_[a-z_]+\b/g) ?? []) hold(w.name, name);
  }
  for (const [set, { prefixes, only }] of Object.entries(TOOLSETS)) {
    expect(prefixes.filter((p) => !SUITE_PRODUCTS.some((s) => s.prefix === p)), set).toEqual([]);
    for (const [prefix, tools] of Object.entries(only ?? {})) for (const tool of tools) hold(set, `${prefix}_${tool}`);
    if (only) expect(Object.values(only).flat().filter((tool) => !tool.includes(".")).length + GATEWAY_TOOLS.length, set).toBeLessThanOrEqual(TOOL_LIMIT);
  }
  for (const t of SEARCH_TARGETS) hold("SEARCH_TARGETS", t.tool, Object.keys(t.args("words", 5)));
  for (const name of [...LARGE_BODY_TOOLS, ...LONG_CALL_TOOLS, ...CONTENT_TOOLS, ...NOT_SCHEDULABLE.keys(), ...Object.keys(OUTSIDE)]) hold("a list of tools", name);
  for (const [app, reads] of Object.entries(READS)) for (const [tool, param] of Object.values(reads)) hold("a waiting call's reads", `${app}_${tool}`, param ? [param] : []);
  expect(wrong).toEqual([]);
});

it("every product's every tool has a name a client takes", () => {
  expect(TOOL_BACKENDS.map((b) => b.app).filter((app) => prefixFor(app) === null)).toEqual([]);
  expect(Object.keys(CONTRACTS).sort()).toEqual(SUITE_PRODUCTS.map((p) => p.prefix).sort());
  for (const prefix of Object.keys(CONTRACTS)) for (const tool of Object.keys(contract(prefix))) expect(namespacedName(prefix, tool), tool).not.toBeNull();
});
