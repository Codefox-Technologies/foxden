import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DbOrTx } from "@/lib/db/client";

const box = vi.hoisted(() => {
  class MembershipRefusal extends Error {}
  return {
    managedBy: "library" as "library" | "admin",
    grants: new Map<string, { role: string; grantedAt: string }>(),
    MembershipRefusal,
    setRoleFromAdmin: vi.fn(async (_db: unknown, _userId: string, _role: string) => {}),
    reactivateFromAdmin: vi.fn(async (_db: unknown, _userId: string) => {}),
  };
});

vi.mock("@/lib/config/env", () => ({
  env: () => ({ PEOPLE_MANAGED_BY: box.managedBy }),
  centralDirectoryConfig: () => ({ adminUrl: "https://admin.example.test/people" }),
}));
vi.mock("@/lib/access/feed", () => ({ liveGrants: async () => box.grants }));
vi.mock("./people", () => ({
  MembershipRefusal: box.MembershipRefusal,
  setRoleFromAdmin: box.setRoleFromAdmin,
  reactivateFromAdmin: box.reactivateFromAdmin,
}));

const { assertPeopleLocal, foldSignIn, peopleRefusal, syncPeopleFromAdmin } = await import("./from-admin");

type Row = { id: string; kind: string; role: string; disabledAt: Date | null };
const dbWith = (rows: Row[]) => ({ select: () => ({ from: async () => rows }) }) as unknown as DbOrTx;
const day = (d: string) => new Date(`${d}T12:00:00Z`);

beforeEach(() => {
  box.managedBy = "library";
  box.grants = new Map();
  box.setRoleFromAdmin.mockReset();
  box.reactivateFromAdmin.mockReset();
});

describe("Library's people while it manages them (PEOPLE_MANAGED_BY unset)", () => {
  it("refuses nothing and folds nothing: exactly today", async () => {
    expect(peopleRefusal()).toBeNull();
    expect(() => assertPeopleLocal()).not.toThrow();
    box.grants = new Map([["usr_a", { role: "admin", grantedAt: "2026-10-01T00:00:00Z" }]]);
    await foldSignIn(dbWith([]), "usr_a", "admin");
    expect(await syncPeopleFromAdmin(dbWith([{ id: "usr_a", kind: "person", role: "member", disabledAt: null }]))).toEqual({ changed: 0, refused: 0, reactivated: 0 });
    expect(box.setRoleFromAdmin).not.toHaveBeenCalled();
  });
});

describe("Library's people while Foxden Admin manages them (PEOPLE_MANAGED_BY=admin)", () => {
  beforeEach(() => {
    box.managedBy = "admin";
  });

  it("refuses every local people door with Admin's sentence and its People page", () => {
    expect(peopleRefusal()).toBe("People, their roles and their access are managed in Foxden Admin, at https://admin.example.test/people. Make the change there.");
    expect(() => assertPeopleLocal()).toThrow(/managed in Foxden Admin, at https:\/\/admin\.example\.test\/people/);
  });

  it("makes the assertion's app_role the row's at sign-in, and ignores a word Library has no meaning for", async () => {
    await foldSignIn(dbWith([]), "usr_a", "admin");
    expect(box.setRoleFromAdmin).toHaveBeenCalledWith(expect.anything(), "usr_a", "admin");
    box.setRoleFromAdmin.mockClear();
    await foldSignIn(dbWith([]), "usr_a", "manager");
    await foldSignIn(dbWith([]), "usr_a", null);
    expect(box.setRoleFromAdmin).not.toHaveBeenCalled();
  });

  it("keeps the row when the last-admin rule refuses Admin's word, and lets a fault through", async () => {
    box.setRoleFromAdmin.mockRejectedValueOnce(new box.MembershipRefusal("last manager"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await expect(foldSignIn(dbWith([]), "usr_a", "member")).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("kept usr_a's role"));
    warn.mockRestore();
    box.setRoleFromAdmin.mockRejectedValueOnce(new Error("connection reset"));
    await expect(foldSignIn(dbWith([]), "usr_a", "member")).rejects.toThrow("connection reset");
  });

  it("folds live grants: promotions first, never an agent, nobody without a grant, and switches back on only after a newer grant", async () => {
    const rows: Row[] = [
      { id: "usr_old_admin", kind: "person", role: "admin", disabledAt: null },
      { id: "usr_new_admin", kind: "person", role: "member", disabledAt: null },
      { id: "usr_agent", kind: "agent", role: "member", disabledAt: null },
      { id: "usr_ungranted", kind: "person", role: "admin", disabledAt: null },
      { id: "usr_back", kind: "person", role: "member", disabledAt: day("2026-10-01") },
      { id: "usr_overruled", kind: "person", role: "member", disabledAt: day("2026-10-20") },
    ];
    box.grants = new Map([
      ["usr_old_admin", { role: "member", grantedAt: "2026-09-01T00:00:00Z" }],
      ["usr_new_admin", { role: "admin", grantedAt: "2026-09-01T00:00:00Z" }],
      ["usr_agent", { role: "admin", grantedAt: "2026-09-01T00:00:00Z" }],
      ["usr_back", { role: "member", grantedAt: "2026-10-10T00:00:00Z" }],
      ["usr_overruled", { role: "member", grantedAt: "2026-10-10T00:00:00Z" }],
    ]);
    const result = await syncPeopleFromAdmin(dbWith(rows));
    expect(result).toEqual({ changed: 2, refused: 0, reactivated: 1 });
    expect(box.reactivateFromAdmin.mock.calls.map((c) => c[1])).toEqual(["usr_back"]);
    expect(box.setRoleFromAdmin.mock.calls.map((c) => [c[1], c[2]])).toEqual([
      ["usr_new_admin", "admin"],
      ["usr_old_admin", "member"],
    ]);
  });
});
