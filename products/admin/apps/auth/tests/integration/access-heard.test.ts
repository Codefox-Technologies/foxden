import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { encodeRevocationCursor } from "@codefox/shared/contracts/revocations.ts";
import { newId } from "@/common/ids";

/**
 * What Products and Access changes say about a product that has not read the feed (F6), against real
 * Postgres. Positions in `access_events` come from one sequence shared by every product, so the distance between a
 * product's position and its newest change counts other products' changes too: a product with two changes read as
 * "7 behind". `unreadChanges` counts the product's own.
 */
describe("a product that has not read its access changes", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let eq: typeof import("drizzle-orm").eq;
  let unreadChanges: typeof import("@/modules/feed/sync").unreadChanges;
  let headCursors: typeof import("@/modules/feed/service").headCursors;

  const createdOrgIds: string[] = [];
  let identityId: string;
  /** The newest position before this test wrote anything: where a product that read everything until now stands. */
  let before: string;

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    ({ eq } = await import("drizzle-orm"));
    ({ unreadChanges } = await import("@/modules/feed/sync"));
    ({ headCursors } = await import("@/modules/feed/service"));
    const { grantApp, revokeApp } = await import("@/modules/grants/service");

    const [home] = await db.select({ id: schema.orgs.id }).from(schema.orgs).where(eq(schema.orgs.kind, "home"));
    let orgId = home?.id;
    if (!orgId) {
      orgId = newId("org");
      createdOrgIds.push(orgId);
      await db.insert(schema.orgs).values({ id: orgId, name: "Codefox", kind: "home" });
    }
    identityId = newId("idn");
    await db.insert(schema.identities).values({ id: identityId, email: `${identityId}@test.local`, name: "Access Heard Identity", orgId });

    // Pampas, then two other products, then Pampas again: its two changes sit four positions apart.
    await grantApp(db, { identityId, app: "pampas", role: "member", actorIdentityId: null });
    await grantApp(db, { identityId, app: "corsac", role: "member", actorIdentityId: null });
    await grantApp(db, { identityId, app: "fennec", role: "member", actorIdentityId: null });
    await revokeApp(db, { identityId, app: "pampas", reason: "grant_revoked", actorIdentityId: null });

    // The position just before this test's first change. Not the newest row left in the table: earlier files took
    // positions from the same sequence and deleted their rows, so the table's newest row can be far behind.
    const [first] = await sql<{ cursor: string }[]>`select min(cursor)::text as cursor from access_events where identity_id = ${identityId}`;
    before = encodeRevocationCursor(BigInt(first!.cursor) - 1n);
  });

  afterAll(async () => {
    // Deleting the identity cascades its grants and access events.
    await db.delete(schema.identities).where(eq(schema.identities.id, identityId));
    for (const id of createdOrgIds) await db.delete(schema.orgs).where(eq(schema.orgs.id, id));
    await sql.end();
  });

  it("has two changes to read, though its newest one is four positions on", async () => {
    const head = (await headCursors(db)).pampas!;
    expect(BigInt(head) - BigInt(before)).toBe(4n);
    expect(await unreadChanges(db, "pampas", before)).toBe(2);
  });

  it("counts another product's changes for that product only", async () => {
    expect(await unreadChanges(db, "corsac", before)).toBe(1);
    expect(await unreadChanges(db, "fennec", before)).toBe(1);
  });

  it("has nothing to read once it reports the position of its newest change", async () => {
    const head = (await headCursors(db)).pampas!;
    expect(await unreadChanges(db, "pampas", head)).toBe(0);
  });
});
