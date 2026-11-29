import { describe, expect, it } from "vitest";
import { activeAdmins, AgentAdminError, changeRoleLocked, ROLES } from "@codefox/shared/access";
import { asMember, canLead, PRODUCT_ROLES, productRole, storedRole } from "./roles";

describe("Cape's roles on the shared vocabulary", () => {
  it("stores only the suite's admin|member, and round-trips every product role", () => {
    for (const role of PRODUCT_ROLES) {
      const stored = storedRole(role);
      expect(ROLES).toContain(stored.role);
      expect(productRole(stored)).toBe(role);
    }
  });

  it("a manager never carries the lead flag, and holds every lead power", () => {
    expect(storedRole("admin")).toEqual({ role: "admin", teamLead: false });
    expect(canLead({ role: "admin", teamLead: false })).toBe(true);
    expect(canLead(storedRole("lead"))).toBe(true);
    expect(canLead(storedRole("agent"))).toBe(false);
  });

  it("an open invitation is `invited` to the last-admin predicates; an accepted one is `active`", () => {
    const row = { id: "usr_a", email: "a@x", name: "", role: "admin" as const, deactivatedAt: null, invitedAt: new Date(), inviteAcceptedAt: null };
    expect(asMember(row).status).toBe("invited");
    expect(asMember({ ...row, inviteAcceptedAt: new Date() }).status).toBe("active");
    expect(asMember({ ...row, deactivatedAt: new Date() }).status).toBe("deactivated");
  });

  it("an agent (principal kind, 0089) never counts as an active manager, and is never promoted to admin", async () => {
    const base = { name: "", deactivatedAt: null, invitedAt: null, inviteAcceptedAt: null };
    // Older data that somehow left an agent holding admin: it is not what lets the last human admin step down.
    const members = [
      asMember({ ...base, id: "usr_agent", email: "fox@a.test", role: "admin", kind: "agent" }),
      asMember({ ...base, id: "usr_human", email: "h@a.test", role: "admin" }),
    ];
    expect(activeAdmins(members).map(m => m.id)).toEqual(["usr_human"]);
    const snapshot = [asMember({ ...base, id: "usr_agent", email: "fox@a.test", role: "member", kind: "agent" }), members[1]!];
    const port = { lock: async () => {}, members: async () => snapshot, write: async () => { throw new Error("must not write"); } };
    await expect(changeRoleLocked(port, "usr_agent", "admin")).rejects.toBeInstanceOf(AgentAdminError);
  });
});
