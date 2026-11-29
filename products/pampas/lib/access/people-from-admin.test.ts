import { describe, expect, it, vi } from "vitest";
import { AgentAdminError, LastAdminError, type Role } from "@codefox/shared/access/membership.ts";

/**
 * Pampas' wiring of the shared people fold (`PEOPLE_MANAGED_BY=admin`). The
 * fold's own rules (promotions first, agents untouched, grant dates) are the
 * shared kit's and tested there; pinned here is what is Pampas': nothing moves
 * while Pampas manages its people, Admin's word reaches the role write, and a
 * last-admin refusal keeps the row rather than failing the sign-in or the job.
 */

vi.mock("@/lib/config/env", () => ({ peopleManagedBy: () => "pampas" }));
vi.mock("@/lib/db/client", () => ({ db: {} }));
vi.mock("./feed", () => ({ liveGrants: async () => new Map() }));
vi.mock("@/lib/jobs/service", () => ({ enqueueJob: async () => {} }));

import { foldSignInRoleFromAdmin, pampasPeoplePort, syncPeopleFromAdmin, type PeopleDeps } from "./people-from-admin";

function fakeDeps(
  members: { id: string; role: Role }[],
  grants: Record<string, { role: string; grantedAt?: string }>,
  refuse: string[] = [],
) {
  const writes: [string, Role][] = [];
  const deps: PeopleDeps = {
    listMembers: async () => members,
    liveGrants: async () =>
      new Map(Object.entries(grants).map(([id, g]) => [id, { role: g.role, grantedAt: g.grantedAt ?? "2026-11-01T00:00:00Z" }])),
    setRole: async (userId, role) => {
      if (refuse.includes(userId)) throw new LastAdminError();
      writes.push([userId, role]);
    },
  };
  return { deps, writes };
}

describe("PEOPLE_MANAGED_BY unset (pampas)", () => {
  it("the fold and the sign-in change nobody", async () => {
    const { deps, writes } = fakeDeps([{ id: "usr_a", role: "member" }], { usr_a: { role: "admin" } });
    expect(await syncPeopleFromAdmin({ deps })).toEqual({ changed: 0, refused: 0, reactivated: 0 });
    expect(await foldSignInRoleFromAdmin("usr_a", "admin", { deps })).toBe(false);
    expect(writes).toEqual([]);
  });
});

describe("PEOPLE_MANAGED_BY=admin", () => {
  const managedBy = "admin" as const;

  it("brings each role to Admin's live grant, promotions first, and leaves the ungranted alone", async () => {
    const { deps, writes } = fakeDeps(
      [
        { id: "usr_old", role: "admin" },
        { id: "usr_new", role: "member" },
        { id: "usr_same", role: "member" },
        { id: "usr_none", role: "admin" },
      ],
      { usr_old: { role: "member" }, usr_new: { role: "admin" }, usr_same: { role: "member" } },
    );
    expect(await syncPeopleFromAdmin({ managedBy, deps })).toEqual({ changed: 2, refused: 0, reactivated: 0 });
    expect(writes).toEqual([
      ["usr_new", "admin"],
      ["usr_old", "member"],
    ]);
  });

  it("an unknown grant word changes nobody", async () => {
    const { deps, writes } = fakeDeps([{ id: "usr_a", role: "member" }], { usr_a: { role: "owner" } });
    expect(await syncPeopleFromAdmin({ managedBy, deps })).toEqual({ changed: 0, refused: 0, reactivated: 0 });
    expect(await foldSignInRoleFromAdmin("usr_a", "owner", { managedBy, deps })).toBe(false);
    expect(writes).toEqual([]);
  });

  it("keeps the last manager: a refusal is counted and logged, never thrown", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { deps, writes } = fakeDeps([{ id: "usr_only", role: "admin" }], { usr_only: { role: "member" } }, ["usr_only"]);
    expect(await syncPeopleFromAdmin({ managedBy, deps })).toEqual({ changed: 0, refused: 1, reactivated: 0 });
    expect(await foldSignInRoleFromAdmin("usr_only", "member", { managedBy, deps })).toBe(false);
    expect(writes).toEqual([]);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("a fault that is not a refusal propagates", async () => {
    const { deps } = fakeDeps([{ id: "usr_a", role: "member" }], { usr_a: { role: "admin" } });
    deps.setRole = async () => {
      throw new Error("connection reset");
    };
    await expect(syncPeopleFromAdmin({ managedBy, deps })).rejects.toThrow("connection reset");
  });

  it("at sign-in, the assertion's app_role becomes the row's", async () => {
    const { deps, writes } = fakeDeps([], {});
    expect(await foldSignInRoleFromAdmin("usr_a", "admin", { managedBy, deps })).toBe(true);
    expect(await foldSignInRoleFromAdmin("usr_b", undefined, { managedBy, deps })).toBe(false);
    expect(writes).toEqual([["usr_a", "admin"]]);
  });

  it("maps only the suite's two words, and treats only the shared MembershipError as a refusal", () => {
    const port = pampasPeoplePort(fakeDeps([], {}).deps);
    expect(port.mapGrant("admin")).toEqual({ role: "admin" });
    expect(port.mapGrant("member")).toEqual({ role: "member" });
    expect(port.mapGrant("manager")).toBeNull();
    expect(port.isRefusal(new LastAdminError())).toBe(true);
    expect(port.isRefusal(new AgentAdminError())).toBe(true);
    expect(port.isRefusal(new Error("boom"))).toBe(false);
  });
});
