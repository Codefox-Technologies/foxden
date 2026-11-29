import { afterEach, describe, expect, it, vi } from "vitest";

/** FNC-497: who manages people, read through the two env predicates this module asks. */
const config = vi.hoisted(() => ({ fromAdmin: false, adminUrl: null as string | null }));
vi.mock("@/config/env", () => ({
  features: { peopleFromAdmin: () => config.fromAdmin },
  centralDirectoryConfig: () => (config.adminUrl ? { adminUrl: config.adminUrl } : null),
}));

const { grantsToFold, grantsToReactivate, membershipFromGrant, peopleChangeRefusal } = await import("./people-from-admin");

afterEach(() => {
  config.fromAdmin = false;
  config.adminUrl = null;
});

describe("peopleChangeRefusal", () => {
  it("says nothing while Fennec manages people, signed in through Manager or not", () => {
    expect(peopleChangeRefusal()).toBeNull();
    config.adminUrl = "https://admin.example.test/people";
    expect(peopleChangeRefusal()).toBeNull();
  });

  it("refuses with Admin's People page while Admin manages people", () => {
    config.fromAdmin = true;
    config.adminUrl = "https://admin.example.test/people";
    expect(peopleChangeRefusal()).toBe(
      "People, their roles and their access are managed in Foxden Admin, at https://admin.example.test/people. Make the change there.",
    );
  });
});

describe("membershipFromGrant", () => {
  it("maps Admin's three words onto Fennec's role and sees-team", () => {
    expect(membershipFromGrant("admin")).toEqual({ role: "admin" });
    expect(membershipFromGrant("manager")).toEqual({ role: "member", seesTeam: true });
    expect(membershipFromGrant("member")).toEqual({ role: "member", seesTeam: false });
  });

  it("changes nobody for any other word", () => {
    for (const word of ["owner", "Admin", "", null, undefined]) expect(membershipFromGrant(word)).toBeNull();
  });
});

describe("grantsToFold", () => {
  const person = (id: string, role: "admin" | "member", seesTeam = false) => ({ id, kind: "person" as const, role, seesTeam });

  it("changes only a person whose grant means something else than their row", () => {
    const members = [person("usr_a", "admin"), person("usr_m", "member"), person("usr_g", "member", true), person("usr_s", "member")];
    const granted = new Map([
      ["usr_a", "admin"], // agrees
      ["usr_m", "manager"], // member → sees the team
      ["usr_g", "member"], // manager → member
      ["usr_s", "member"], // agrees
    ]);
    expect(grantsToFold(members, granted)).toEqual([
      { userId: "usr_m", to: { role: "member", seesTeam: true } },
      { userId: "usr_g", to: { role: "member", seesTeam: false } },
    ]);
  });

  it("leaves a manager's sees-team alone, and promotes before it demotes", () => {
    const members = [person("usr_old", "admin"), person("usr_new", "member"), person("usr_a", "admin", true)];
    const granted = new Map([["usr_old", "member"], ["usr_new", "admin"], ["usr_a", "admin"]]);
    expect(grantsToFold(members, granted).map((c) => c.userId)).toEqual(["usr_new", "usr_old"]);
  });

  it("never touches the agent, nobody without a live grant, nor an unknown word", () => {
    const members = [{ id: "usr_bot", kind: "agent" as const, role: "member" as const, seesTeam: false }, person("usr_x", "admin"), person("usr_o", "admin")];
    const granted = new Map([["usr_bot", "admin"], ["usr_o", "owner"]]);
    expect(grantsToFold(members, granted)).toEqual([]);
  });
});

describe("grantsToReactivate", () => {
  const off = new Date("2026-10-20T10:00:00.000Z");
  const member = (id: string, disabledAt: Date | null, kind: "person" | "agent" = "person") => ({ id, kind, disabledAt });
  const grant = (grantedAt: string, role = "member") => ({ role, grantedAt });

  it("switches back on a person Fennec deactivated only for a live grant given after it", () => {
    const members = [member("usr_new", off), member("usr_old", off), member("usr_on", null), member("usr_none", off)];
    const grants = new Map([
      ["usr_new", grant("2026-10-21T09:00:00.000Z")],
      ["usr_old", grant("2026-10-01T09:00:00.000Z")],
      ["usr_on", grant("2026-10-21T09:00:00.000Z")],
    ]);
    expect(grantsToReactivate(members, grants)).toEqual(["usr_new"]);
  });

  it("never the agent, nor for a word Fennec has no meaning for", () => {
    const grants = new Map([["usr_bot", grant("2026-10-21T09:00:00.000Z")], ["usr_x", grant("2026-10-21T09:00:00.000Z", "owner")]]);
    expect(grantsToReactivate([member("usr_bot", off, "agent"), member("usr_x", off)], grants)).toEqual([]);
  });
});
