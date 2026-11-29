import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Pampas' first time, like Fennec's. Before, the first "Continue with Codefox" (or Google) on an empty
 * install made that person a `member` — which closed `/setup` (`needsSetup` is "no users") and left the install with
 * no admin at all. Now whoever signs in as `SEED_OWNER_EMAIL` while Pampas has no user becomes the admin, and anybody
 * else is refused until they have (`@codefox/shared/auth/first-owner`). Against the real table.
 */
vi.hoisted(() => {
  process.env.SEED_OWNER_EMAIL = "Owner@Pampas.test";
});
afterAll(() => {
  delete process.env.SEED_OWNER_EMAIL;
});

const { db } = await import("@/lib/db/client");
const { users } = await import("@/lib/db/schema");
const { resetDb } = await import("@/lib/test/db");
const { bootstrapAdmin, needsSetup } = await import("./bootstrap");
const { findOrCreateSsoUser } = await import("./sso");

const signIn = (email: string, name: string | null = null) => findOrCreateSsoUser(db, { email, name });
const people = async () =>
  (await db.select({ email: users.email, role: users.role }).from(users)).map((u) => `${u.email}:${u.role}`).sort();

beforeEach(async () => {
  await resetDb();
});

describe("first boot through a sign-in door", () => {
  it("makes the owner the manager, with no password", async () => {
    const owner = await signIn(" OWNER@pampas.test", "The Owner");
    expect(owner).toMatchObject({ email: "owner@pampas.test", name: "The Owner", role: "admin", passwordHash: null });
    expect(await needsSetup(db)).toBe(false);
    expect(await signIn("owner@pampas.test")).toMatchObject({ id: "id" in owner ? owner.id : "", role: "admin" });
    expect(await people()).toEqual(["owner@pampas.test:admin"]);
  });

  it("refuses anybody else, makes nobody, and leaves first boot open", async () => {
    expect(await signIn("someone@pampas.test")).toEqual({ refuse: "setup_required" });
    expect(await people()).toEqual([]);
    expect(await needsSetup(db)).toBe(true);
    // The owner can still take it; after that the same person gets in as a member.
    await signIn("owner@pampas.test");
    expect(await signIn("someone@pampas.test")).toMatchObject({ role: "member" });
    expect(await people()).toEqual(["owner@pampas.test:admin", "someone@pampas.test:member"]);
  });

  it("two first sign-ins at once make one manager", async () => {
    const results = await Promise.all([signIn("owner@pampas.test"), signIn("Owner@Pampas.test"), signIn("owner@pampas.test ")]);
    expect(new Set(results.map((r) => ("id" in r ? r.id : null))).size).toBe(1);
    expect(await people()).toEqual(["owner@pampas.test:admin"]);
  });

  it("racing a password first boot, exactly one of them makes the manager", async () => {
    await Promise.allSettled([
      signIn("owner@pampas.test"),
      bootstrapAdmin(db, { email: "founder@pampas.test", name: "Founder", password: "correct-horse-battery" }),
    ]);
    expect((await people()).filter((p) => p.endsWith(":admin"))).toHaveLength(1);
  });

  it("leaves an install that already has a manager exactly as it was", async () => {
    const founder = await bootstrapAdmin(db, { email: "founder@pampas.test", name: "Founder", password: "correct-horse-battery" });
    // The owner's address is an ordinary one now: a member, never a second admin.
    expect(await signIn("owner@pampas.test")).toMatchObject({ role: "member" });
    expect(await signIn("founder@pampas.test")).toMatchObject({ id: founder.id, role: "admin" });
    expect(await people()).toEqual(["founder@pampas.test:admin", "owner@pampas.test:member"]);
  });
});
