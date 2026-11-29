import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newId } from "@/common/ids";

// Before any import parses env: the route resolves the caller's secret with `feedSecretFor`, and `env()` caches.
const FEED_SECRET = "fennec-feed-secret-integration-profile-0123";
process.env.FEED_SECRET_FENNEC ??= FEED_SECRET;

/**
 * One profile per person: the name a sign-in no longer overwrites once chosen, the photo's key that changes with
 * every photo, and `GET /api/feed/people` driven through the shared reader every product uses, answering only for
 * the people granted the asking product.
 *
 * Requires migrations already applied to TEST_DATABASE_URL.
 */
describe("profiles", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let eq: typeof import("drizzle-orm").eq;
  let inArray: typeof import("drizzle-orm").inArray;
  let people: typeof import("@/modules/identities/service");
  let profile: typeof import("@/modules/profile/service");
  let GET: typeof import("@/app/api/feed/people/route").GET;
  let photoGET: typeof import("@/app/api/people/photo/[key]/route").GET;

  const org = newId("org");
  const granted = newId("id");
  const outsider = newId("id");
  const suspended = newId("id");
  const ids = [granted, outsider, suspended];
  const subject = newId("sub");
  const email = `ada@${org}.test.local`;
  const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 7, 7, 7]);
  const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    ({ eq, inArray } = await import("drizzle-orm"));
    people = await import("@/modules/identities/service");
    profile = await import("@/modules/profile/service");
    ({ GET } = await import("@/app/api/feed/people/route"));
    ({ GET: photoGET } = await import("@/app/api/people/photo/[key]/route"));
    await db.insert(schema.orgs).values({ id: org, name: "Profiles", domain: `${org}.test.local` });
    await db.insert(schema.identities).values([
      { id: granted, orgId: org, email, name: "Ada" },
      { id: outsider, orgId: org, email: `bob@${org}.test.local`, name: "Bob" },
      { id: suspended, orgId: org, email: `cy@${org}.test.local`, name: "Cy", status: "suspended" },
    ]);
    await db.insert(schema.ssoLinks).values({ id: newId("sso"), identityId: granted, provider: "google", subject });
    await db.insert(schema.appGrants).values([
      { id: newId("grt"), identityId: granted, app: "fennec", role: "member" },
      { id: newId("grt"), identityId: outsider, app: "corsac", role: "member" },
      { id: newId("grt"), identityId: suspended, app: "fennec", role: "member" },
    ]);
  });

  afterAll(async () => {
    await db.delete(schema.auditLog).where(inArray(schema.auditLog.entityId, ids));
    await db.delete(schema.identities).where(inArray(schema.identities.id, ids));
    await db.delete(schema.orgs).where(eq(schema.orgs.id, org));
    await sql.end();
  });

  const row = async () => (await db.select().from(schema.identities).where(eq(schema.identities.id, granted)))[0]!;

  it("follows the provider's name until one is chosen, then keeps it through a sign-in", async () => {
    await people.provisionFromSso(db, { email, name: "Ada from Google", image: null, orgId: org, provider: "google", subject });
    expect((await row()).name).toBe("Ada from Google");

    await people.setIdentityName(db, granted, "Ada Lovelace", granted);
    await people.provisionFromSso(db, { email, name: "Ada from Google", image: null, orgId: org, provider: "google", subject });
    expect(await row()).toMatchObject({ name: "Ada Lovelace", nameChosen: true });

    await profile.followSignInName(db, granted, granted);
    await people.provisionFromSso(db, { email, name: "Ada from Google", image: null, orgId: org, provider: "google", subject });
    expect(await row()).toMatchObject({ name: "Ada from Google", nameChosen: false });
  });

  it("gives every new photo a new key, so the old address stops working", async () => {
    const first = await profile.savePhoto(db, granted, PNG, { source: "upload", actorIdentityId: granted });
    const second = await profile.savePhoto(db, granted, JPEG, { source: "upload", actorIdentityId: granted });
    expect(second).not.toBe(first);
    expect(await profile.getPhotoByKey(db, first)).toBeNull();
    const served = await photoGET(new Request("http://admin.test/x"), { params: Promise.resolve({ key: second }) });
    expect(served.status).toBe(200);
    expect(served.headers.get("content-type")).toBe("image/jpeg");
    expect(served.headers.get("x-content-type-options")).toBe("nosniff");
    expect(new Uint8Array(await served.arrayBuffer())).toEqual(JPEG);
    expect((await profile.getProfile(db, granted))?.photoUrl).toContain(second);
  });

  it("a sign-in's picture never replaces a photo the person chose", async () => {
    let fetched = false;
    const fetchImpl = (async () => {
      fetched = true;
      return new Response(PNG);
    }) as unknown as typeof fetch;
    await profile.importSignInPicture(db, granted, "https://lh3.googleusercontent.com/a/x=s96-c", fetchImpl);
    expect(fetched).toBe(false);
    expect((await row()).photoSource).toBe("upload");
  });

  it("removing the photo stops it being served, and nothing brings one back by itself", async () => {
    const before = (await db.select({ key: schema.identityPhotos.key }).from(schema.identityPhotos).where(eq(schema.identityPhotos.identityId, granted)))[0]!;
    await profile.removePhoto(db, granted, granted);
    expect(await profile.getPhotoByKey(db, before.key)).toBeNull();
    expect((await row()).photoSource).toBe("none");
    const fetchImpl = (async () => new Response(PNG)) as unknown as typeof fetch;
    await profile.importSignInPicture(db, granted, "https://lh3.googleusercontent.com/a/x=s96-c", fetchImpl);
    expect((await profile.getProfile(db, granted))?.photoUrl).toBeNull();
  });

  it("brings a Google picture in for a person who never chose, and refreshes it when it changes", async () => {
    await db.update(schema.identities).set({ photoSource: null }).where(eq(schema.identities.id, granted));
    const fetchImpl = (async () => new Response(PNG)) as unknown as typeof fetch;
    await profile.importSignInPicture(db, granted, "https://lh3.googleusercontent.com/a/one=s96-c", fetchImpl);
    const first = await profile.getProfile(db, granted);
    expect(first?.photoSource).toBe("google");
    await profile.importSignInPicture(db, granted, "https://lh3.googleusercontent.com/a/one=s96-c", fetchImpl);
    expect((await profile.getProfile(db, granted))?.photoUrl).toBe(first?.photoUrl);
    await profile.importSignInPicture(db, granted, "https://lh3.googleusercontent.com/a/two=s96-c", fetchImpl);
    expect((await profile.getProfile(db, granted))?.photoUrl).not.toBe(first?.photoUrl);
  });

  it("the feed answers a product with its own people only, through the shared reader", async () => {
    const { createPeopleProfilesRuntime } = await import("@codefox/shared/contracts/people-profile.ts");
    // Admin's own origin: the reader keeps a photo only when that Admin serves it.
    const { env } = await import("@/config/env");
    const runtime = createPeopleProfilesRuntime({
      app: "fennec",
      config: () => ({ origin: env().APP_ORIGIN, secret: FEED_SECRET }),
      logger: { warn: () => {} },
      fetchImpl: ((url: string, init: RequestInit) => GET(new Request(url, init))) as unknown as typeof fetch,
    });
    // The suite's Owner is named as one, so every product's rail calls them Owner (access model, section 6).
    const ownerGrant = newId("grt");
    await db.insert(schema.appGrants).values({ id: ownerGrant, identityId: granted, app: "management", role: "owner" });
    const ada = await runtime.person(email);
    await db.update(schema.appGrants).set({ revokedAt: new Date() }).where(eq(schema.appGrants.id, ownerGrant));
    expect(ada?.owner).toBe(true);
    // An Owner gets no list (absent reads as every app).
    expect(ada?.apps).toBeUndefined();
    // Anybody else is told the apps they hold a live grant to, for the switcher to list only those.
    const plain = (await profile.peopleForApp(db, "fennec")).people.find((p) => p.email === email);
    expect(plain?.apps).toEqual(["fennec"]);
    expect(ada?.name).toBe("Ada from Google");
    expect(ada?.photoUrl).toMatch(/\/api\/people\/photo\/[A-Za-z0-9_-]{43}$/);
    // Bob uses Corsac, not Fennec; Cy is suspended. Fennec learns about neither.
    expect(await runtime.person(`bob@${org}.test.local`)).toBeNull();
    expect(await runtime.person(`cy@${org}.test.local`)).toBeNull();
  });

  it("attack: a request signed with the wrong secret learns nothing", async () => {
    const { createPeopleProfilesRuntime } = await import("@codefox/shared/contracts/people-profile.ts");
    const runtime = createPeopleProfilesRuntime({
      app: "fennec",
      config: () => ({ origin: "http://admin.test", secret: "not-the-secret-0123456789abcdef" }),
      logger: { warn: () => {} },
      fetchImpl: ((url: string, init: RequestInit) => GET(new Request(url, init))) as unknown as typeof fetch,
    });
    expect(await runtime.person(email)).toBeNull();
  });
  it("a person's activity is what they did and what was done to their account, and nobody else's", async () => {
    const audit = await import("@/modules/audit/service");
    const grantId = newId("grt");
    const othersGrant = newId("grt");
    await audit.writeAudit(db, { actorIdentityId: outsider, action: "grant.role_changed", entityType: "app_grant", entityId: grantId, after: { app: "fennec", role: "admin", identityId: granted } });
    await audit.writeAudit(db, { actorIdentityId: outsider, action: "grant.created", entityType: "app_grant", entityId: othersGrant, after: { app: "corsac", role: "member", identityId: suspended } });
    try {
      const mine = await profile.personalActivity(db, granted);
      const changed = mine.find((entry) => entry.action === "grant.role_changed");
      expect(changed).toMatchObject({ app: "fennec", bySelf: false, actorName: "Bob" });
      // Its own photo and name changes from the tests above are there, done by the person themself.
      expect(mine.some((entry) => entry.action === "identity.photo_changed" && entry.bySelf)).toBe(true);
      // Somebody else's grant is not.
      expect(mine.some((entry) => entry.action === "grant.created" && entry.app === "corsac")).toBe(false);
    } finally {
      await db.delete(schema.auditLog).where(inArray(schema.auditLog.entityId, [grantId, othersGrant]));
    }
  });
});
