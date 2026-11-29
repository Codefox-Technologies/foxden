import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceProfile } from "@codefox/shared/contracts/workspace-profile.ts";
import { newId } from "@/common/ids";

/**
 * The company's name, logo and colour from Codefox Admin on the partner portal and on Fennec's mail ().
 * A fresh install's only brand is named by the installer from SEED_ORG_NAME (the Owner's email domain),
 * a placeholder until the company is named in Admin, and the portal and every mail used to wear that placeholder
 * with Admin's company set. Admin's name now wins for the brand the instance was set up with; a logo or colour
 * Fennec's own brand set still wins over Admin's, and Admin's fills the rest.
 */

const admin = vi.hoisted(() => ({ profile: null as WorkspaceProfile | null }));
vi.mock("@/modules/access/workspace-profile", () => ({
  workspaceProfile: async () => admin.profile,
  workspaceBrand: () => admin.profile?.brand ?? null,
}));

const COMPANY: WorkspaceProfile = {
  v: 1,
  name: "Globex Labs",
  domain: "globex.test",
  // #1d4ed8 reads at AA on the portal's light surfaces.
  brand: { accent: "#1d4ed8", paper: null, supportEmail: null, logoUrl: "https://auth.globex.test/api/logo/abc.png" },
};

describe("the company's brand from Admin, layered under Fennec's own", () => {
  let db: typeof import("@/db/client").db;
  let schema: typeof import("@/db/schema");
  let eq: typeof import("drizzle-orm").eq;
  let portal: typeof import("@/lib/portal-brand");
  let brands: typeof import("@/modules/brands/service");
  let oldest: { id: string; name: string; logoUrl: string | null; fromEmail: string | null; fromName: string | null };
  const other = newId("brd");

  beforeAll(async () => {
    ({ db } = await import("@/db/client"));
    schema = await import("@/db/schema");
    ({ eq } = await import("drizzle-orm"));
    portal = await import("@/lib/portal-brand");
    brands = await import("@/modules/brands/service");
    const [first] = await brands.listBrands(db);
    if (!first) throw new Error("no brand: run db:seed");
    oldest = first;
    // No logo, no sender and no brand-kit colour: what the installer writes.
    await db.update(schema.brands).set({ logoUrl: null, fromEmail: null, fromName: null }).where(eq(schema.brands.id, oldest.id));
    await db.insert(schema.brands).values({ id: other, slug: other, name: "Globex Events" });
  });

  afterAll(async () => {
    await db.delete(schema.brands).where(eq(schema.brands.id, other));
    const { logoUrl, fromEmail, fromName } = oldest;
    await db.update(schema.brands).set({ logoUrl, fromEmail, fromName }).where(eq(schema.brands.id, oldest.id));
  });

  beforeEach(() => {
    admin.profile = COMPANY;
  });

  it("names the portal after the company in Admin, else after the oldest brand", async () => {
    expect(await portal.portalOwnerName()).toBe("Globex Labs");
    expect(await portal.signInName()).toContain("Globex Labs");
    admin.profile = null;
    expect(await portal.portalOwnerName()).toBe(oldest.name);
  });

  it("wears Admin's logo and colour where Fennec's brand has none", async () => {
    expect(await portal.portalOwnerLogo()).toBe(COMPANY.brand!.logoUrl);
    expect(await portal.portalOwnerAccent()).toBe("#1d4ed8");
    admin.profile = null;
    expect(await portal.portalOwnerLogo()).toBeNull();
    expect(await portal.portalOwnerAccent()).toBeNull();
  });

  it("keeps Fennec's own logo over Admin's, and a colour that fails AA is not worn", async () => {
    await db.update(schema.brands).set({ logoUrl: "https://crm.globex.test/own.png" }).where(eq(schema.brands.id, oldest.id));
    try {
      expect(await portal.portalOwnerLogo()).toBe("https://crm.globex.test/own.png");
    } finally {
      await db.update(schema.brands).set({ logoUrl: null }).where(eq(schema.brands.id, oldest.id));
    }
    admin.profile = { ...COMPANY, brand: { ...COMPANY.brand!, accent: "#fde68a" } };
    expect(await portal.portalOwnerAccent()).toBeNull();
  });

  it("sends the oldest brand's mail as the company in Admin; other brands and a sender label keep theirs", async () => {
    const sending = await brands.getSendingBrand(db, oldest.id);
    expect(sending?.name).toBe("Globex Labs");
    expect(brands.brandSender(sending!, "smtp")).toMatch(/^"?Globex Labs"? </);
    expect((await brands.getSendingBrand(db, other))?.name).toBe("Globex Events");

    await db.update(schema.brands).set({ fromName: "Globex Sales" }).where(eq(schema.brands.id, oldest.id));
    try {
      expect(brands.brandSender((await brands.getSendingBrand(db, oldest.id))!, "smtp")).toMatch(/^"?Globex Sales"? </);
    } finally {
      await db.update(schema.brands).set({ fromName: null }).where(eq(schema.brands.id, oldest.id));
    }

    admin.profile = null;
    expect((await brands.getSendingBrand(db, oldest.id))?.name).toBe(oldest.name);
  });
});
