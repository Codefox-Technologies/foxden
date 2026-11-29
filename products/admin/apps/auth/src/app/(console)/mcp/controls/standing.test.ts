import { describe, expect, it } from "vitest";
import { standingRules, type DirectiveRow } from "./standing";

let n = 0;
const row = (kind: string, target: Partial<DirectiveRow>, at = n): DirectiveRow => {
  n += 1;
  return {
    kind,
    app: "fennec",
    cursor: String(at).padStart(20, "0"),
    keyRef: null,
    identityRef: null,
    tool: null,
    callsPerDay: null,
    reason: null,
    publishedAt: new Date(Date.UTC(2026, 10, 1, 0, at)),
    ...target,
  };
};

describe("standingRules", () => {
  it("keeps a pause whose newest directive is a pause, and drops one that was resumed", () => {
    const rules = standingRules([
      row("key.disable", { keyRef: "mck_a" }, 1),
      row("key.disable", { keyRef: "mck_b" }, 2),
      row("key.enable", { keyRef: "mck_a" }, 3),
    ]);
    expect(rules.map((rule) => [rule.kind, rule.target])).toEqual([["connection", "mck_b"]]);
  });

  it("orders by cursor, not by the order rows arrive in", () => {
    const rules = standingRules([row("tool.enable", { tool: "create_deal" }, 5), row("tool.disable", { tool: "create_deal" }, 4)]);
    expect(rules).toEqual([]);
  });

  it("keeps the same target apart across apps and kinds", () => {
    const rules = standingRules([
      row("tool.disable", { tool: "send_email" }, 1),
      { ...row("tool.enable", { tool: "send_email" }, 2), app: "recall" },
      row("app.limit.set", { tool: "send_email", callsPerDay: 20 }, 3),
    ]);
    expect(rules.map((rule) => [rule.kind, rule.app, rule.callsPerDay])).toEqual([["cap", "fennec", 20], ["tool", "fennec", null]]);
  });

  it("drops a cap that was lifted", () => {
    expect(standingRules([row("app.limit.set", { tool: "x", callsPerDay: 5 }, 1), row("app.limit.set", { tool: "x", callsPerDay: null }, 2)])).toEqual([]);
  });

  it("names a paused person's assistant", () => {
    const [rule] = standingRules([row("identity.disable", { identityRef: "usr_1", reason: "loop" }, 1)]);
    expect(rule).toMatchObject({ kind: "person", target: "usr_1", reason: "loop" });
  });
});
