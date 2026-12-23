import { describe, expect, it } from "vitest";
import { groupSetup, sayOnce, setupProblemCount } from "./groups";
import type { SetupLine, SetupProduct } from "./service";

const line = (label: string, turnsOff: string, tone: SetupLine["tone"] = "attention"): SetupLine =>
  tone === "ready" ? { label, tone, state: "Set up", turnsOff: null, fix: null } : { label, tone, state: tone, turnsOff, fix: `Fix ${label}` };
const product = (app: SetupProduct["app"], name: string, ...lines: SetupLine[]): SetupProduct => ({ app, name, unavailable: null, mirror: "ok", lines });

describe("sayOnce", () => {
  it("is one AI key and one sender to finish on a new server, however each product words it", () => {
    const setup = sayOnce([
      product("management", "Admin", line("AI", "off everywhere"), line("Email", "no mail"), line("Sign-in", "nobody gets in")),
      product("fennec", "Fennec", line("AI", "smart and fast tiers"), line("Email", "links by hand")),
      product("cape", "Cape", line("AI", "speech tier"), line("Calls", "no calls")),
    ]);
    expect(groupSetup(setup).todo.map((task) => [task.label, task.products])).toEqual([
      ["AI", ["Admin", "Fennec", "Cape"]],
      ["Email", ["Admin", "Fennec"]],
      ["Sign-in", ["Admin"]],
      ["Calls", ["Cape"]],
    ]);
    expect(setupProblemCount(setup)).toBe(4);
  });

  it("offers Google once too, and keeps a product that has half of it apart", () => {
    const setup = sayOnce([
      product("management", "Admin", line("Google", "no Google sign-in", "optional")),
      product("recall", "Arctic", line("Google", "no calendars", "optional")),
      product("fennec", "Fennec", line("Google", "half set")),
    ]);
    const { optional, todo } = groupSetup(setup);
    expect(optional.map((task) => task.products)).toEqual([["Admin", "Arctic"]]);
    expect(todo.map((task) => task.products)).toEqual([["Fennec"]]);
  });

  it("keeps a product's own words once Admin has the key, and never marks a ready product", () => {
    const own = [
      product("management", "Admin", line("AI", "", "ready"), line("Email", "no mail")),
      product("fennec", "Fennec", line("AI", "speech tier"), line("Email", "", "ready")),
    ];
    expect(sayOnce(own)).toEqual(own);
  });
});
