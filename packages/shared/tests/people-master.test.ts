import { describe, expect, it, vi } from "vitest";
import {
  foldPeopleFromAdmin,
  foldSignInRole,
  grantsToFold,
  grantsToReactivate,
  peopleFromAdminIssues,
  roleFromGrant,
  type FoldMember,
} from "../src/access/people-master.ts";
import { peopleManagedByShape } from "../src/env/index.ts";
import { z } from "zod/v3";

const person = (id: string, role: string, disabledAt: Date | null = null): FoldMember => ({ id, kind: "person", role, disabledAt });

describe("peopleManagedByShape", () => {
  it("defaults to the product's own word and accepts admin", () => {
    const schema = z.object(peopleManagedByShape("corsac"));
    expect(schema.parse({}).PEOPLE_MANAGED_BY).toBe("corsac");
    expect(schema.parse({ PEOPLE_MANAGED_BY: "admin" }).PEOPLE_MANAGED_BY).toBe("admin");
    expect(schema.safeParse({ PEOPLE_MANAGED_BY: "fennec" }).success).toBe(false);
  });
});

describe("peopleFromAdminIssues", () => {
  const wired = {
    PEOPLE_MANAGED_BY: "admin",
    CODEFOX_AUTH_ISSUER: "https://auth.example.test",
    CODEFOX_AUTH_ORIGIN: "https://admin.example.test",
    CODEFOX_AUTH_FEED_SECRET: "x".repeat(32),
    ACCESS_ENFORCEMENT: "enforce",
  };

  it("is silent when the product manages its own people", () => {
    expect(peopleFromAdminIssues({ PEOPLE_MANAGED_BY: "corsac" })).toBeNull();
  });

  it("is silent when Admin is fully connected", () => {
    expect(peopleFromAdminIssues(wired)).toBeNull();
  });

  it("refuses to shut the People doors with no feed behind them (attack: an instance nobody can administer)", () => {
    expect(peopleFromAdminIssues({ ...wired, CODEFOX_AUTH_FEED_SECRET: undefined })).toContain("CODEFOX_AUTH_FEED_SECRET");
    expect(peopleFromAdminIssues({ ...wired, ACCESS_ENFORCEMENT: "shadow" })).toContain("ACCESS_ENFORCEMENT=enforce");
  });
});

describe("roleFromGrant", () => {
  it("maps the suite's two words and nothing else", () => {
    expect(roleFromGrant("admin")).toEqual({ role: "admin" });
    expect(roleFromGrant("member")).toEqual({ role: "member" });
    for (const w of ["owner", "Admin", "manager", "", null, undefined]) expect(roleFromGrant(w)).toBeNull();
  });
});

describe("grantsToFold", () => {
  it("changes only people whose grant differs, promotions first", () => {
    const members = [person("a", "admin"), person("b", "member"), person("c", "member")];
    const granted = new Map([
      ["a", "member"],
      ["b", "admin"],
      ["c", "member"],
    ]);
    expect(grantsToFold(members, granted, roleFromGrant)).toEqual([
      { userId: "b", to: { role: "admin" } },
      { userId: "a", to: { role: "member" } },
    ]);
  });

  it("never demotes someone Admin has no live grant for (attack: an empty feed strips a team)", () => {
    expect(grantsToFold([person("a", "admin")], new Map(), roleFromGrant)).toEqual([]);
  });

  it("never touches an agent, and ignores unknown words", () => {
    const agent: FoldMember = { id: "g", kind: "agent", role: "member" };
    expect(grantsToFold([agent, person("x", "member")], new Map([["g", "admin"], ["x", "owner"]]), roleFromGrant)).toEqual([]);
  });
});

describe("grantsToReactivate", () => {
  const off = new Date("2026-10-01T00:00:00Z");

  it("reactivates only on a grant given after the deactivation", () => {
    const members = [person("new", "member", off), person("old", "member", off), person("live", "member")];
    const grants = new Map([
      ["new", { role: "member", grantedAt: "2026-10-02T00:00:00Z" }],
      ["old", { role: "member", grantedAt: "2026-09-30T00:00:00Z" }],
      ["live", { role: "member", grantedAt: "2026-10-02T00:00:00Z" }],
    ]);
    expect(grantsToReactivate(members, grants, roleFromGrant)).toEqual(["new"]);
  });
});

class LastAdmin extends Error {}

describe("foldPeopleFromAdmin", () => {
  it("applies reactivations and roles through the port, counting refusals", async () => {
    const applied: string[] = [];
    const reactivated: string[] = [];
    const warn = vi.fn();
    const result = await foldPeopleFromAdmin({
      listMembers: async () => [person("a", "admin"), person("b", "member", new Date("2026-01-01")), person("c", "member")],
      liveGrants: async () =>
        new Map([
          ["a", { role: "member", grantedAt: "2026-02-01T00:00:00Z" }],
          ["b", { role: "member", grantedAt: "2026-02-01T00:00:00Z" }],
          ["c", { role: "admin", grantedAt: "2026-02-01T00:00:00Z" }],
        ]),
      mapGrant: roleFromGrant,
      applyRole: async (id, to) => {
        if (id === "a") throw new LastAdmin("last admin");
        applied.push(`${id}:${to.role}`);
      },
      reactivate: async (id) => void reactivated.push(id),
      isRefusal: (e) => e instanceof LastAdmin,
      logger: { warn },
    });
    expect(result).toEqual({ changed: 1, refused: 1, reactivated: 1 });
    expect(applied).toEqual(["c:admin"]);
    expect(reactivated).toEqual(["b"]);
    expect(warn).toHaveBeenCalledOnce();
  });

  it("propagates a fault that is not a refusal", async () => {
    await expect(
      foldPeopleFromAdmin({
        listMembers: async () => [person("a", "member")],
        liveGrants: async () => new Map([["a", { role: "admin", grantedAt: "2026-01-01T00:00:00Z" }]]),
        mapGrant: roleFromGrant,
        applyRole: async () => {
          throw new Error("db down");
        },
        reactivate: async () => {},
        isRefusal: () => false,
      }),
    ).rejects.toThrow("db down");
  });
});

describe("foldSignInRole", () => {
  it("applies the assertion's role, and nothing for an unknown word", async () => {
    const applyRole = vi.fn(async () => {});
    const port = { mapGrant: roleFromGrant, applyRole, isRefusal: () => false };
    expect(await foldSignInRole(port, "u", "admin")).toBe(true);
    expect(await foldSignInRole(port, "u", "owner")).toBe(false);
    expect(await foldSignInRole(port, "u", null)).toBe(false);
    expect(applyRole).toHaveBeenCalledTimes(1);
  });
});
