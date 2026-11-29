import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isHidden } from "./hidden";
import { namespacedName, SUITE_PRODUCTS } from "./names";
import { productCatalogue } from "./toolcatalogue.testkit";

/**
 * Every tool the gateway lists says what it does, and every parameter says what it takes.
 *
 * `foxden_find_tools` can only find a tool by the words it carries, and a model can only call one right when each
 * argument says what goes in it (and where its id comes from). So this fails a listed tool with no description, a
 * description under `MIN_DESCRIPTION` characters, or a parameter whose schema is written inline and says nothing.
 * A parameter whose schema the catalogue cannot see (`toolcatalogue.testkit.ts`: built in another package, or at runtime)
 * is not judged.
 *
 * `toolindex.lint-allowlist.json` names today's offenders, each with what is wrong. It only shrinks: a new offender
 * fails here until its tool is described, and an entry that is no longer an offence fails until it is deleted. Fix a
 * description, never a name or a parameter (the MCP contract rules in AGENTS.md).
 */

const MIN_DESCRIPTION = 40;

/** What is wrong with one tool: `no-description`, `short-description`, or `param:<name>` for each undescribed parameter. */
type Offences = Record<string, string[]>;

function offences(): Offences {
  const out: Offences = {};
  for (const product of SUITE_PRODUCTS) {
    for (const t of productCatalogue(product.prefix)) {
      const name = namespacedName(product.prefix, t.tool);
      if (!name || isHidden(name, t.description)) continue;
      const wrong: string[] = [];
      const words = t.description.trim();
      if (!words) wrong.push("no-description");
      else if (words.length < MIN_DESCRIPTION) wrong.push("short-description");
      for (const [param, said] of Object.entries(t.params)) {
        // The gateway answers `confirm` itself, and its words are the shared confirm gate's.
        if (param !== "confirm" && (said === null || (typeof said === "string" && !said.trim()))) wrong.push(`param:${param}`);
      }
      if (wrong.length) out[name] = wrong.sort();
    }
  }
  return out;
}

const allowlist = (JSON.parse(readFileSync(new URL("./toolindex.lint-allowlist.json", import.meta.url), "utf8")) as { offenders: Offences })
  .offenders;
const found = offences();
const inTreeProducts = new Set(SUITE_PRODUCTS.map((p) => p.prefix).filter((p) => productCatalogue(p).length > 0));

describe("the description lint", () => {
  it("finds no offender the allowlist does not name", () => {
    const fresh = Object.entries(found).flatMap(([tool, wrong]) => {
      const allowed = new Set(allowlist[tool] ?? []);
      const added = wrong.filter((w) => !allowed.has(w));
      return added.length ? [`  ${JSON.stringify(tool)}: ${JSON.stringify(added)}`] : [];
    });
    expect(
      fresh,
      `Describe these (a description of at least ${MIN_DESCRIPTION} characters, and each parameter's words), in the product's tool definition:\n${fresh.join("\n")}`,
    ).toEqual([]);
  });

  it("names no offence that has been fixed: the allowlist only shrinks", () => {
    const fixed = Object.entries(allowlist).flatMap(([tool, wrong]) => {
      // Pulse stays out of the public export, and its entries with it.
      if (!inTreeProducts.has(tool.slice(0, tool.indexOf("_")))) return [];
      const still = new Set(found[tool] ?? []);
      const gone = wrong.filter((w) => !still.has(w));
      return gone.length ? [`  ${JSON.stringify(tool)}: ${JSON.stringify(gone)}`] : [];
    });
    expect(fixed, `Fixed, so delete from toolindex.lint-allowlist.json:\n${fixed.join("\n")}`).toEqual([]);
  });
});
