import { describe, expect, it } from "vitest";
import { CONTRACTS, contract, inTree } from "./contracts.testkit";
import { COMPACT_TOOLS, GATEWAY_TOOLS } from "./gateway";
import { routeName, SUITE_PRODUCTS, TOOL_NAME_RE } from "./names";
import { missingTools, renderWorkflow, SUITE_WORKFLOWS, workflowAvailable } from "./workflows";

/**
 * The suite's workflows against what they name. A recipe that calls a tool a product renamed would
 * ship as a slash command that fails half way through someone's deal, so every tool a step names,
 * every argument it sets, and every `<app>_<tool>` written anywhere in the rendered text must be in
 * that product's committed `mcp-contract.json` (or, for `foxden_*`, the gateway's own tools).
 */

const GATEWAY_NAMES = new Set([...GATEWAY_TOOLS, ...COMPACT_TOOLS].map((t) => t.name));

/** Every tool any workflow names, as if a connection listed all of them. */
const EVERY_TOOL = new Set(SUITE_WORKFLOWS.flatMap((w) => w.steps.map((s) => s.tool)));

const sample = (w: (typeof SUITE_WORKFLOWS)[number]) =>
  Object.fromEntries(w.arguments.map((a) => [a.name, `the ${a.name}`]));

describe("the suite's workflows, against the committed contracts", () => {
  it("are six to ten, each a valid, unique prompt name of the gateway's own", () => {
    expect(SUITE_WORKFLOWS.length).toBeGreaterThanOrEqual(6);
    expect(SUITE_WORKFLOWS.length).toBeLessThanOrEqual(10);
    const names = SUITE_WORKFLOWS.map((w) => w.name);
    expect(new Set(names).size).toBe(names.length);
    for (const name of names) {
      expect(name).toMatch(/^foxden_[a-z_]+$/);
      expect(name).toMatch(TOOL_NAME_RE);
      // `foxden` is no product's prefix, so a workflow never shadows a product's prompt.
      expect(routeName(name)).toBeNull();
    }
  });

  it("name only tools a product has committed, or the gateway's own", () => {
    for (const w of SUITE_WORKFLOWS) {
      for (const step of w.steps) {
        if (step.tool.startsWith("foxden_")) {
          // A gateway tool another build adds is optional, with what to do without it.
          if (!GATEWAY_NAMES.has(step.tool)) expect(step.optional && step.otherwise, `${w.name}: ${step.tool}`).toBeTruthy();
          continue;
        }
        const route = routeName(step.tool);
        expect(route, `${w.name}: ${step.tool} has no product prefix`).not.toBeNull();
        expect(step.optional, `${w.name}: only a gateway tool may be optional`).toBeFalsy();
        if (!inTree(CONTRACTS[route!.product.prefix]!)) continue;
        const entry = contract(route!.product.prefix)[route!.tool];
        expect(entry, `${w.name}: ${step.tool} is not in ${route!.product.prefix}'s mcp-contract.json`).toBeDefined();
        const unknown = (step.args ?? []).filter((a) => !entry!.params.includes(a));
        expect(unknown, `${w.name}: ${step.tool} has no such parameters`).toEqual([]);
      }
    }
  });

  it("write no tool name in the text that a contract does not carry", () => {
    const prefixes = Object.keys(CONTRACTS).join("|");
    const named = new RegExp(`\\b(?:${prefixes}|foxden)_[a-z0-9_]+`, "g");
    for (const w of SUITE_WORKFLOWS) {
      for (const compact of [false, true]) {
        const text = renderWorkflow(w, sample(w), { tools: new Set([...EVERY_TOOL, ...GATEWAY_NAMES]), compact });
        for (const name of new Set(text.match(named) ?? [])) {
          if (name.startsWith("foxden_")) {
            expect(GATEWAY_NAMES.has(name) || EVERY_TOOL.has(name), `${w.name} writes ${name}`).toBe(true);
            continue;
          }
          const route = routeName(name)!;
          if (!inTree(CONTRACTS[route.product.prefix]!)) continue;
          expect(contract(route.product.prefix)[route.tool], `${w.name} writes ${name}`).toBeDefined();
        }
      }
    }
  });

  it("each need two products or more, except the pipeline review (Fennec's) and onboarding a teammate (Admin's)", () => {
    const alone: Record<string, string> = { foxden_weekly_pipeline_review: "fennec", foxden_onboard_teammate: "admin" };
    for (const w of SUITE_WORKFLOWS) {
      const apps = new Set(w.steps.filter((s) => !s.tool.startsWith("foxden_")).map((s) => routeName(s.tool)!.product.prefix));
      if (alone[w.name]) expect([...apps], w.name).toEqual([alone[w.name]]);
      else expect(apps.size, w.name).toBeGreaterThanOrEqual(2);
    }
  });

  // Product owner: the suite's workflows reach every app in it, Admin's console included.
  it("between them, use every app on the gateway", () => {
    const used = new Set(SUITE_WORKFLOWS.flatMap((w) => w.steps.filter((s) => !s.tool.startsWith("foxden_")).map((s) => routeName(s.tool)!.product.prefix)));
    expect([...used].sort()).toEqual(SUITE_PRODUCTS.map((p) => p.prefix).sort());
  });

  it("use no em dash, in the listing or the rendered text", () => {
    for (const w of SUITE_WORKFLOWS) {
      const text = [w.title, w.description, ...w.arguments.map((a) => a.description), renderWorkflow(w, sample(w), { tools: EVERY_TOOL, compact: true })].join("\n");
      expect(text, w.name).not.toContain("\u2014");
    }
  });
});

describe("rendering a workflow", () => {
  const review = SUITE_WORKFLOWS.find((w) => w.name === "foxden_weekly_pipeline_review")!;
  const deal = SUITE_WORKFLOWS.find((w) => w.name === "foxden_lead_to_signed_deal")!;

  it("is available only with every tool its steps need, optional ones aside", () => {
    const needed = new Set(review.steps.filter((s) => !s.optional).map((s) => s.tool));
    expect(workflowAvailable(review, needed)).toBe(true);
    const short = new Set([...needed].filter((t) => t !== "fennec_riskiest_deals"));
    expect(workflowAvailable(review, short)).toBe(false);
    expect(missingTools(review, short)).toEqual(["fennec_riskiest_deals"]);
  });

  it("writes an optional step only when the connection lists its tool, else what to do instead", () => {
    const needed = new Set(review.steps.filter((s) => !s.optional).map((s) => s.tool));
    const without = renderWorkflow(review, {}, { tools: needed, compact: false });
    expect(without).not.toContain("foxden_write_file");
    expect(without).toContain("Give the review as text.");
    const withFile = renderWorkflow(review, {}, { tools: new Set([...needed, "foxden_write_file"]), compact: false });
    expect(withFile).toContain("foxden_write_file: Save the review");
  });

  it("fills in the person's arguments, and stands in for one left out", () => {
    const tools = new Set(deal.steps.map((s) => s.tool));
    const text = renderWorkflow(deal, { deal: "Acme renewal", template: " MSA " }, { tools, compact: false });
    expect(text.split("\n")[0]).toBe('Take the Fennec deal "Acme renewal" to a signed agreement in Corsac, using the template "MSA".');
    expect(text).toContain("1. fennec_search_records (query): Find the deal");
    expect(text).toMatch(/show the person exactly what it will do/);
    expect(renderWorkflow(deal, {}, { tools, compact: false }).split("\n")[0]).toContain('"the deal the person names"');
  });

  it("tells a compact connection how to run the tools it names", () => {
    const tools = new Set(deal.steps.map((s) => s.tool));
    expect(renderWorkflow(deal, {}, { tools, compact: true })).toContain("through foxden_read");
    expect(renderWorkflow(deal, {}, { tools, compact: false })).not.toContain("foxden_read");
  });
});
