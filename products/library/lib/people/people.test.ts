import { describe, expect, it, vi } from "vitest";
import { canChangeRole, canSetActive, isRowLocked, type Member } from "@codefox/shared/access";

// The doors this instance draws: password only, unless a test opens another.
const doors = vi.hoisted(() => ({ codefox: false, google: false, entra: false, otherDirect: false, password: true }));
vi.mock("@/lib/auth/codefox", () => ({ signInDoors: () => doors }));

const { personStatus } = await import("./people");

const person = (passwordHash: string | null, deactivatedAt: Date | null = null, signedIn = false) => ({ kind: "person" as const, passwordHash, deactivatedAt, signedIn });

describe("personStatus: who counts as a manager for the only-manager rule", () => {
  it("a person who has never set a password, with no other door, has not signed in yet", () => {
    expect(personStatus(person(null), false)).toBe("invited");
    expect(personStatus(person("$argon2id$hash"), false)).toBe("active");
  });

  it("with another door drawn (Codefox, Google, Microsoft), no password is how they sign in, so they count", () => {
    expect(personStatus(person(null), true)).toBe("active");
  });

  it("someone signed in somewhere now has a way in, password or not", () => {
    expect(personStatus(person(null, null, true), false)).toBe("active");
  });

  it("switched off wins, and an agent (which never signs in) is never waiting to", () => {
    expect(personStatus(person(null, new Date()), false)).toBe("deactivated");
    expect(personStatus({ kind: "agent", passwordHash: null, deactivatedAt: null, signedIn: false }, false)).toBe("active");
  });

  it("the only manager who can sign in stays the only manager while another has an unused link", () => {
    const members: Member[] = [
      { id: "demo", email: "demo@x.test", role: "admin", status: personStatus(person("$argon2id$hash"), false) },
      { id: "pending", email: "pending@x.test", role: "admin", status: personStatus(person(null), false) },
    ];
    expect(isRowLocked(members, "demo")).toBe(true);
    expect(canChangeRole(members, "demo", "member")).toEqual({ allowed: false, reason: "last-admin" });
    expect(canSetActive(members, "demo", false)).toEqual({ allowed: false, reason: "last-admin" });
    // Once they have set a password, they count, and the first may step down.
    members[1] = { ...members[1]!, status: personStatus(person("$argon2id$hash"), false) };
    expect(isRowLocked(members, "demo")).toBe(false);
    expect(canChangeRole(members, "demo", "member")).toEqual({ allowed: true });
  });
});
