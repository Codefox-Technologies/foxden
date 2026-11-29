import { describe, expect, it } from "vitest";
import { weekScope } from "./week-scope";

const admin = { id: "admin", name: "Admin", email: "admin@example.test", role: "admin" as const };
const people = [
  { id: "bastian", name: "Bastian", disabledAt: null },
  { id: "disabled", name: "Disabled", disabledAt: new Date() },
];

describe("week scope", () => {
  it("opens the team for managers and supports an explicit personal view", () => {
    expect(weekScope(admin, undefined, people)).toBeUndefined();
    expect(weekScope(admin, "team", people)).toBeUndefined();
    expect(weekScope(admin, "me", people)).toBe(admin);
    expect(weekScope(admin, "bastian", people)).toEqual(people[0]);
  });
  it("never lets a member's query string select the team or somebody else", () => {
    const member = { ...admin, role: "member" as const };
    for (const owner of [undefined, "team", "bastian", "me"]) {
      expect(weekScope(member, owner, people)).toBe(member);
    }
  });
  it("opens the team and anyone for a manager, a member who sees the team (PLAT-07)", () => {
    const manager = { ...admin, role: "member" as const, seesTeam: true };
    expect(weekScope(manager, undefined, people)).toBeUndefined();
    expect(weekScope(manager, "bastian", people)).toEqual(people[0]);
    expect(weekScope(manager, "me", people)).toBe(manager);
  });
  it("falls back to the viewer for stale or disabled person links", () => {
    expect(weekScope(admin, "missing", people)).toBe(admin);
    expect(weekScope(admin, "disabled", people)).toBe(admin);
  });
});
