import { describe, expect, it } from "vitest";
import {
  adminPeopleUrl,
  isCloudIssuer,
  peopleFromAdminIssue,
  peopleFromAdminRefusal,
  peopleManagedBy,
} from "./people-from-admin";

/**
 * `PEOPLE_MANAGED_BY`: the two edges that matter are that unset is exactly
 * today, and that `admin` only ever means Codefox Admin. Foxden Cloud's issuer
 * holds no grants, so `admin` beside it is refused and the box keeps its own
 * People page.
 */
const ADMIN = {
  CODEFOX_AUTH_ISSUER: "https://admin.example.test",
  CODEFOX_AUTH_ORIGIN: "https://admin.example.test",
  CODEFOX_AUTH_FEED_SECRET: "feed-secret",
  ACCESS_ENFORCEMENT: "enforce",
};

describe("peopleManagedBy", () => {
  it("is arctic when unset, blank or arctic, with nothing to say", () => {
    for (const value of [undefined, "", "  ", "arctic"]) {
      expect(peopleManagedBy({ ...ADMIN, PEOPLE_MANAGED_BY: value })).toBe("arctic");
      expect(peopleFromAdminIssue({ ...ADMIN, PEOPLE_MANAGED_BY: value })).toBeNull();
      expect(peopleFromAdminRefusal({ ...ADMIN, PEOPLE_MANAGED_BY: value })).toBeNull();
    }
  });

  it("is admin with Codefox Admin connected and enforcing", () => {
    expect(peopleManagedBy({ ...ADMIN, PEOPLE_MANAGED_BY: "admin" })).toBe("admin");
    expect(peopleFromAdminIssue({ ...ADMIN, PEOPLE_MANAGED_BY: "admin" })).toBeNull();
  });

  it("refuses admin without Admin connected, naming what is missing", () => {
    const env = { PEOPLE_MANAGED_BY: "admin" };
    expect(peopleManagedBy(env)).toBe("arctic");
    expect(peopleFromAdminIssue(env)).toMatch(/CODEFOX_AUTH_ISSUER, CODEFOX_AUTH_ORIGIN.*CODEFOX_AUTH_FEED_SECRET, ACCESS_ENFORCEMENT=enforce/);
    expect(peopleManagedBy({ ...ADMIN, ACCESS_ENFORCEMENT: "shadow", PEOPLE_MANAGED_BY: "admin" })).toBe("arctic");
  });

  it("refuses admin beside Foxden Cloud's issuer or invite-only admission", () => {
    const cloud = { ...ADMIN, CODEFOX_AUTH_ISSUER: "https://cloud.example.test/sso/inst_123", PEOPLE_MANAGED_BY: "admin" };
    expect(peopleManagedBy(cloud)).toBe("arctic");
    expect(peopleFromAdminIssue(cloud)).toContain("Foxden Cloud");
    const inviteOnly = { ...ADMIN, ARCTIC_ADMISSION: "members", PEOPLE_MANAGED_BY: "admin" };
    expect(peopleManagedBy(inviteOnly)).toBe("arctic");
    expect(peopleFromAdminIssue(inviteOnly)).toContain("ARCTIC_ADMISSION");
    // A typo in admission reads as invite only, so it refuses too.
    expect(peopleManagedBy({ ...ADMIN, ARCTIC_ADMISSION: "member", PEOPLE_MANAGED_BY: "admin" })).toBe("arctic");
  });

  it("refuses admin while another directory already manages people", () => {
    const env = { ...ADMIN, MEMBERSHIP_ADMIN_URL: "https://acme.ai/admin/users", PEOPLE_MANAGED_BY: "admin" };
    expect(peopleManagedBy(env)).toBe("arctic");
    expect(peopleFromAdminIssue(env)).toContain("MEMBERSHIP_ADMIN_URL");
  });

  it("reads any other word as arctic, and says so", () => {
    expect(peopleManagedBy({ ...ADMIN, PEOPLE_MANAGED_BY: "Admin" })).toBe("arctic");
    expect(peopleFromAdminIssue({ ...ADMIN, PEOPLE_MANAGED_BY: "Admin" })).toContain("neither");
  });
});

describe("isCloudIssuer", () => {
  it("knows Foxden Cloud's per-instance issuer and nothing else", () => {
    expect(isCloudIssuer("https://id.example.test/sso/inst_1")).toBe(true);
    expect(isCloudIssuer("https://cloud.example.test/sso/inst_1/")).toBe(true);
    expect(isCloudIssuer("https://cloud.example.test/sso/0b6f3f9e-1c2d-4e5f-8a9b-0123456789ab")).toBe(true);
    expect(isCloudIssuer("https://admin.example.com")).toBe(false);
    expect(isCloudIssuer("https://admin.example.com/")).toBe(false);
    // Cloud's bare origin was never an issuer Cloud hands out; only its /sso/ paths are.
    expect(isCloudIssuer("https://cloud.example.test")).toBe(false);
    expect(isCloudIssuer(undefined)).toBe(false);
    expect(isCloudIssuer("not a url")).toBe(false);
  });
});

describe("peopleFromAdminRefusal", () => {
  it("names Admin's People page, from the origin or the apex", () => {
    expect(peopleFromAdminRefusal({ ...ADMIN, PEOPLE_MANAGED_BY: "admin" })).toBe(
      "People, their roles and their access are managed in Foxden Admin, at https://admin.example.test/people. Make the change there.",
    );
    expect(adminPeopleUrl({ CODEFOX_APEX: "example.test" })).toMatch(/^https:\/\/[a-z]+\.example\.test\/people$/);
    expect(adminPeopleUrl({})).toBeNull();
  });
});
