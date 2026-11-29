import { afterEach, describe, expect, it, vi } from "vitest";
import type { DbOrTx } from "@/lib/db/client";

/**
 * PEOPLE_MANAGED_BY=admin on Corsac: who refuses, and what the fold's port
 * writes through. The role services are stubbed (their last-admin lock is
 * pinned by lib/auth/roles.int.test.ts); what is Corsac's here is that every
 * write goes through them, and that their refusals keep the row.
 */

const cfg = vi.hoisted(() => ({
  managedBy: "corsac" as "corsac" | "admin",
  adminUrl: null as string | null,
}));
vi.mock("@/lib/config/env", () => ({
  env: () => ({ PEOPLE_MANAGED_BY: cfg.managedBy }),
  centralDirectoryConfig: () => (cfg.adminUrl ? { adminUrl: cfg.adminUrl } : null),
}));
const grants = vi.hoisted(() => ({ live: new Map<string, { role: string; grantedAt: string }>() }));
vi.mock("./feed", () => ({ liveGrants: async () => grants.live }));
const services = vi.hoisted(() => ({ setUserRole: vi.fn(), setUserActive: vi.fn() }));
vi.mock("@/lib/auth/roles", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth/roles")>()),
  setUserRole: services.setUserRole,
  setUserActive: services.setUserActive,
}));

const { LastAdminError } = await import("@codefox/shared/access");
const { foldSignInRoleFromAdmin, peopleChangeRefusalText, syncPeopleFromAdmin } = await import("./people-from-admin");

type Row = { id: string; kind: "person" | "agent"; role: "admin" | "member"; disabledAt: Date | null };
const fakeDb = (rows: Row[]) => ({ select: () => ({ from: async () => rows }) }) as unknown as DbOrTx;

afterEach(() => {
  cfg.managedBy = "corsac";
  cfg.adminUrl = null;
  grants.live = new Map();
  services.setUserRole.mockReset();
  services.setUserActive.mockReset();
});

describe("peopleChangeRefusalText", () => {
  it("says nothing while Corsac manages people, signed in through Manager or not", () => {
    expect(peopleChangeRefusalText()).toBeNull();
    cfg.adminUrl = "https://admin.example.test/people";
    expect(peopleChangeRefusalText()).toBeNull();
  });

  it("refuses with Admin's People page while Admin manages people", () => {
    cfg.managedBy = "admin";
    cfg.adminUrl = "https://admin.example.test/people";
    expect(peopleChangeRefusalText()).toBe(
      "People, their roles and their access are managed in Foxden Admin, at https://admin.example.test/people. Make the change there.",
    );
  });
});

describe("foldSignInRoleFromAdmin", () => {
  it("leaves the row alone while Corsac manages people", async () => {
    await foldSignInRoleFromAdmin(fakeDb([]), "usr_1", "admin");
    expect(services.setUserRole).not.toHaveBeenCalled();
  });

  it("writes the assertion's role through setUserRole, and nothing for a word Corsac has no meaning for", async () => {
    cfg.managedBy = "admin";
    const db = fakeDb([]);
    await foldSignInRoleFromAdmin(db, "usr_1", "admin");
    expect(services.setUserRole).toHaveBeenCalledWith(db, "usr_1", "admin");
    services.setUserRole.mockClear();
    await foldSignInRoleFromAdmin(db, "usr_1", "manager");
    await foldSignInRoleFromAdmin(db, "usr_1", undefined);
    expect(services.setUserRole).not.toHaveBeenCalled();
  });

  it("keeps the last manager's row when the service refuses, without failing the sign-in", async () => {
    cfg.managedBy = "admin";
    services.setUserRole.mockRejectedValueOnce(new LastAdminError());
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await expect(foldSignInRoleFromAdmin(fakeDb([]), "usr_1", "member")).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
  });

  it("lets a fault that is not a refusal propagate", async () => {
    cfg.managedBy = "admin";
    services.setUserRole.mockRejectedValueOnce(new Error("connection lost"));
    await expect(foldSignInRoleFromAdmin(fakeDb([]), "usr_1", "member")).rejects.toThrow("connection lost");
  });
});

describe("syncPeopleFromAdmin", () => {
  const disabledAt = new Date("2026-10-01T00:00:00Z");

  it("does nothing while Corsac manages people", async () => {
    grants.live = new Map([["usr_m", { role: "admin", grantedAt: "2026-10-02T00:00:00Z" }]]);
    expect(await syncPeopleFromAdmin(fakeDb([{ id: "usr_m", kind: "person", role: "member", disabledAt: null }]))).toEqual({
      changed: 0,
      refused: 0,
      reactivated: 0,
    });
    expect(services.setUserRole).not.toHaveBeenCalled();
  });

  it("brings roles to Admin's grants and switches back on a person granted since their deactivation", async () => {
    cfg.managedBy = "admin";
    const db = fakeDb([
      { id: "usr_a", kind: "person", role: "admin", disabledAt: null }, // demoted by Admin
      { id: "usr_m", kind: "person", role: "member", disabledAt: null }, // promoted by Admin
      { id: "usr_off", kind: "person", role: "member", disabledAt }, // granted again after deactivation
      { id: "usr_old", kind: "person", role: "member", disabledAt }, // a grant Corsac already overruled
      { id: "usr_bot", kind: "agent", role: "member", disabledAt: null }, // an agent's role is fixed
      { id: "usr_none", kind: "person", role: "admin", disabledAt: null }, // no live grant: untouched
    ]);
    grants.live = new Map([
      ["usr_a", { role: "member", grantedAt: "2026-09-01T00:00:00Z" }],
      ["usr_m", { role: "admin", grantedAt: "2026-09-01T00:00:00Z" }],
      ["usr_off", { role: "member", grantedAt: "2026-10-02T00:00:00Z" }],
      ["usr_old", { role: "member", grantedAt: "2026-09-01T00:00:00Z" }],
      ["usr_bot", { role: "admin", grantedAt: "2026-09-01T00:00:00Z" }],
    ]);

    expect(await syncPeopleFromAdmin(db)).toEqual({ changed: 2, refused: 0, reactivated: 1 });
    expect(services.setUserActive.mock.calls).toEqual([[db, "usr_off", true]]);
    // The promotion first, so moving the admin badge is never refused as removing the last admin.
    expect(services.setUserRole.mock.calls).toEqual([
      [db, "usr_m", "admin"],
      [db, "usr_a", "member"],
    ]);
  });

  it("counts a last-admin refusal and goes on", async () => {
    cfg.managedBy = "admin";
    services.setUserRole.mockRejectedValueOnce(new LastAdminError());
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    grants.live = new Map([["usr_a", { role: "member", grantedAt: "2026-09-01T00:00:00Z" }]]);
    expect(await syncPeopleFromAdmin(fakeDb([{ id: "usr_a", kind: "person", role: "admin", disabledAt: null }]))).toEqual({
      changed: 0,
      refused: 1,
      reactivated: 0,
    });
    warn.mockRestore();
  });
});
