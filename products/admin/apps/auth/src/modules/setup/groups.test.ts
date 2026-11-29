import { describe, expect, it } from "vitest";
import type { SetupLine, SetupProduct } from "./service";
import { groupSetup, setupProblemCount } from "./groups";

const line = (over: Partial<SetupLine>): SetupLine => ({
  label: "Sign-in", state: "Not set up", tone: "attention", turnsOff: "Nobody can sign in", fix: "Add a provider", ...over,
} as SetupLine);
const product = (app: SetupProduct["app"], name: string, lines: SetupLine[], unavailable?: string): SetupProduct => ({
  app, name, lines, unavailable: unavailable ?? null,
} as SetupProduct);

/**
 * FL-10: Products said "5 things to finish" above "To finish (4)". The banner counted lines per product and the list
 * counted tasks, where one missing key in two products is one task. Both now read the same list.
 */
describe("setupProblemCount", () => {
  const setup = [
    product("management", "Admin", [line({}), line({ label: "AI", state: "No key", turnsOff: "AI", fix: "Add a key" })]),
    product("corsac", "Corsac", [line({}), line({ label: "Mail", tone: "optional" }), line({ label: "Updates", tone: "ready" })]),
    product("recall", "Arctic", [], "It did not answer."),
  ];

  it("is the length of the To finish list, with a shared problem counted once", () => {
    expect(groupSetup(setup).todo).toHaveLength(3);
    expect(setupProblemCount(setup)).toBe(groupSetup(setup).todo.length);
  });

  it("is zero when nothing is left but optional and ready lines", () => {
    const done = [product("corsac", "Corsac", [line({ tone: "optional" }), line({ tone: "ready" })])];
    expect(setupProblemCount(done)).toBe(0);
  });
});
