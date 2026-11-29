import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newId } from "@/common/ids";

const FEED_SECRET = "corsac-feed-secret-integration-0123456789";
process.env.FEED_SECRET_CORSAC ??= FEED_SECRET;

/**
 * The company's brand, end to end inside Admin: what the service refuses, what the table refuses on its own, the
 * public logo route, and the brand arriving in the workspace profile **through the shared reader** a product uses.
 *
 * Requires migrations already applied to TEST_DATABASE_URL.
 */
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");

describe("the company's brand", () => {
  let db: typeof import("@/db/client").db;
  let schema: typeof import("@/db/schema");
  let eq: typeof import("drizzle-orm").eq;
  let brand: typeof import("@/modules/brand/service");
  let homeId: string;
  let createdHome = false;

  beforeAll(async () => {
    ({ db } = await import("@/db/client"));
    schema = await import("@/db/schema");
    ({ eq } = await import("drizzle-orm"));
    brand = await import("@/modules/brand/service");
    const [home] = await db.select().from(schema.orgs).where(eq(schema.orgs.kind, "home"));
    if (home) homeId = home.id;
    else {
      homeId = newId("org");
      createdHome = true;
      await db.insert(schema.orgs).values({ id: homeId, name: "Codefox", kind: "home" });
    }
    await db.delete(schema.orgBrand).where(eq(schema.orgBrand.orgId, homeId));
  });

  afterAll(async () => {
    await db.delete(schema.orgBrand).where(eq(schema.orgBrand.orgId, homeId));
    if (createdHome) await db.delete(schema.orgs).where(eq(schema.orgs.id, homeId));
  });

  it("starts empty, saves field by field, and leaves alone what a save does not mention", async () => {
    expect(await brand.getOrgBrand(db, homeId)).toEqual({ accent: null, paper: null, supportEmail: null, logo: null });
    await brand.saveOrgBrand(db, homeId, { accent: " #1F6FEB ", paper: "A4", actorIdentityId: null });
    const saved = await brand.saveOrgBrand(db, homeId, { supportEmail: "Help@Northstar.Example", logo: PNG, actorIdentityId: null });
    expect(saved).toMatchObject({ accent: "#1f6feb", paper: "A4", supportEmail: "help@northstar.example", logo: { type: "image/png" } });
    expect(saved.logo!.sha256).toMatch(/^[0-9a-f]{64}$/);
    // Blank clears; an empty file keeps the logo there is.
    const cleared = await brand.saveOrgBrand(db, homeId, { paper: "", logo: new Uint8Array(), actorIdentityId: null });
    expect(cleared.paper).toBeNull();
    expect(cleared.logo).toEqual(saved.logo);
  });

  it("records the change without the logo's bytes", async () => {
    const rows = await db.select().from(schema.auditLog).where(eq(schema.auditLog.entityId, homeId));
    const mine = rows.filter((row) => row.action === "org.brand_updated");
    expect(mine.length).toBeGreaterThanOrEqual(3);
    for (const row of mine) expect(JSON.stringify([row.before, row.after]).length).toBeLessThan(600);
  });

  it("refuses what is not a colour, a paper size, an address or an image, and changes nothing", async () => {
    const before = await brand.getOrgBrand(db, homeId);
    const refused = async (input: Partial<Parameters<typeof brand.saveOrgBrand>[2]>, code: string) =>
      expect(brand.saveOrgBrand(db, homeId, { ...input, actorIdentityId: null })).rejects.toMatchObject({ name: "BrandRefused", code });
    // Attack: CSS in a value that is written into other products' stylesheets.
    await refused({ accent: "#fff;background:url(https://evil.example)" }, "bad_accent");
    await refused({ accent: "red" }, "bad_accent");
    await refused({ paper: "A3" }, "bad_paper");
    await refused({ supportEmail: "help@northstar" }, "bad_support_email");
    // Attack: script in an image every product draws; a page named like an image.
    await refused({ logo: new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>') }, "bad_logo");
    await refused({ logo: new TextEncoder().encode("<!doctype html><script>alert(1)</script>") }, "bad_logo");
    await refused({ logo: Buffer.concat([PNG, Buffer.alloc(brand.LOGO_MAX_BYTES)]) }, "logo_too_large");
    await expect(brand.saveOrgBrand(db, "org_nobody_here", { accent: "#000000", actorIdentityId: null })).rejects.toMatchObject({ code: "org_not_found" });
    expect(await brand.getOrgBrand(db, homeId)).toEqual(before);
  });

  it("the table refuses the same things on its own (a row no service wrote)", async () => {
    const write = (set: Record<string, unknown>) => db.update(schema.orgBrand).set(set).where(eq(schema.orgBrand.orgId, homeId));
    const constraint = async (set: Record<string, unknown>, name: string) => {
      const failure = await write(set).then(() => null, (error: unknown) => error as { cause?: { constraint_name?: string }; constraint_name?: string });
      expect(failure?.cause?.constraint_name ?? failure?.constraint_name).toBe(name);
    };
    await constraint({ accent: "#FFF" }, "org_brand_accent_ck");
    await constraint({ accent: "#fff;x" }, "org_brand_accent_ck");
    await constraint({ paper: "A3" }, "org_brand_paper_ck");
    await constraint({ supportEmail: "nope" }, "org_brand_support_email_ck");
    await constraint({ logoType: "image/svg+xml" }, "org_brand_logo_type_ck");
    await constraint({ logoType: null }, "org_brand_logo_whole_ck");
    await constraint({ logo: Buffer.alloc(brand.LOGO_MAX_BYTES + 1) }, "org_brand_logo_size_ck");
  });

  it("serves the logo publicly, typed and inert, and lets a copy be kept only by its hash", async () => {
    const { GET } = await import("@/app/api/brand/logo/route");
    const current = (await brand.getOrgBrand(db, homeId)).logo!;
    const plain = await GET(new Request("http://admin.test/api/brand/logo"));
    expect(plain.status).toBe(200);
    expect(Buffer.from(await plain.arrayBuffer()).equals(PNG)).toBe(true);
    expect(plain.headers.get("content-type")).toBe("image/png");
    expect(plain.headers.get("x-content-type-options")).toBe("nosniff");
    expect(plain.headers.get("content-security-policy")).toContain("sandbox");
    expect(plain.headers.get("cache-control")).toBe("public, max-age=300");
    const pinned = await GET(new Request(brand.logoUrl(current.sha256, "http://admin.test")));
    expect(pinned.headers.get("cache-control")).toContain("immutable");
    const unchanged = await GET(new Request("http://admin.test/api/brand/logo", { headers: { "if-none-match": `"${current.sha256}"` } }));
    expect(unchanged.status).toBe(304);
  });

  it("reaches a product in the workspace profile, through the shared reader", async () => {
    const { GET } = await import("@/app/api/feed/workspace/route");
    const { createWorkspaceProfileRuntime } = await import("@codefox/shared/contracts/workspace-profile.ts");
    // The product is connected to this Admin's own address (APP_ORIGIN, whatever this run's is): the logo is kept
    // only when it is served from there, which is the rule `profileFrom` applies.
    const origin = (await import("@/config/env")).env().APP_ORIGIN.replace(/\/+$/, "");
    const reader = createWorkspaceProfileRuntime({
      app: "corsac",
      config: () => ({ origin, secret: process.env.FEED_SECRET_CORSAC ?? FEED_SECRET }),
      logger: { warn: () => {} },
      fetchImpl: async (input, init) => GET(new Request(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, init)),
    });
    const sha = (await brand.getOrgBrand(db, homeId)).logo!.sha256;
    expect((await reader.current())?.brand).toEqual({ accent: "#1f6feb", paper: null, supportEmail: "help@northstar.example", logoUrl: `${origin}/api/brand/logo?v=${sha.slice(0, 16)}` });

    // Attack: a product connected to a different address than the one the logo is served from does not keep it.
    const elsewhere = createWorkspaceProfileRuntime({
      app: "corsac",
      config: () => ({ origin: "http://another-admin.test", secret: process.env.FEED_SECRET_CORSAC ?? FEED_SECRET }),
      logger: { warn: () => {} },
      fetchImpl: async (input, init) => GET(new Request(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, init)),
    });
    expect((await elsewhere.current())?.brand).toMatchObject({ accent: "#1f6feb", logoUrl: null });

    await brand.saveOrgBrand(db, homeId, { accent: "", supportEmail: "", removeLogo: true, actorIdentityId: null });
    await reader.refreshNow();
    expect((await reader.current())?.brand).toBeNull();
    const { GET: logo } = await import("@/app/api/brand/logo/route");
    expect((await logo(new Request("http://admin.test/api/brand/logo"))).status).toBe(404);
  });
});
