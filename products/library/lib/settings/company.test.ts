import { describe, expect, it, vi } from "vitest";
import type { DbOrTx } from "@/lib/db/client";

const profile = vi.hoisted(() => ({ name: null as string | null }));
vi.mock("@/lib/settings/workspace", () => ({ workspaceProfile: async () => (profile.name === null ? null : { name: profile.name }) }));

const { companyName, pickCompanyName } = await import("./company");

/** A db whose organisation row is called `name`. */
const db = (name: string | null) =>
  ({ select: () => ({ from: () => ({ where: async () => (name === null ? [] : [{ name }]) }) }) }) as unknown as DbOrTx;

// One name everywhere (the newcomer test): Settings, Company said Admin's "foxden.test" while Brand, PDFs,
// shares and room mail said Library's own "Foxden".
describe("companyName: the company's one name", () => {
  it("is Admin's while connected, over Library's own", async () => {
    profile.name = "foxden.test";
    expect(await companyName(db("Foxden"), "org_1")).toBe("foxden.test");
  });

  it("is Library's own while Admin gives none, or is not connected", async () => {
    profile.name = null;
    expect(await companyName(db("Foxden"), "org_1")).toBe("Foxden");
  });

  it("falls back to Library's own for a blank answer, and to Vulpes Library with neither", () => {
    expect(pickCompanyName("  ", "Foxden")).toBe("Foxden");
    expect(pickCompanyName(null, null)).toBe("Vulpes Library");
  });
});
