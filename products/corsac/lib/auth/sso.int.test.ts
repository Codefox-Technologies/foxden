import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { inArray, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { findOrCreateSsoUser, refreshGuestName } from "./sso";

// Addresses unique to this file: the integration suite shares one scratch
// database, so a global count would see every other file's rows.
const EMAILS = [
  "new.person@codefox.ai",
  "again@codefox.ai",
  "founder.x@codefox.ai",
  "noname@codefox.ai",
  "sso-suite-admin@codefox.ai",
  "guest-0a1b2c3d4e5f60718293a4b5c6d7e8f9@guest.playground.invalid",
];

// Past first boot throughout: before it only SEED_OWNER_EMAIL gets in, which is
// `first-owner.int.test.ts`. An admin of this file's own makes sure of it
// whatever ran before.
beforeAll(async () => {
  await db.insert(users).values({ id: newId("usr"), email: "sso-suite-admin@codefox.ai", name: "Admin", role: "admin" });
});

// Leave `users` the way we found it: the auth suite bootstraps first-boot
// against an empty table, and file order is sequencer-dependent.
afterAll(async () => {
  await db.delete(users).where(inArray(sql`lower(${users.email})`, EMAILS));
});

async function signIn(email: string, name: string | null) {
  const user = await findOrCreateSsoUser(db, { email, name });
  if ("refuse" in user) throw new Error(`refused ${email}: ${user.refuse}`);
  return user;
}

describe("findOrCreateSsoUser", () => {
  it("creates a member on first sign-in, with no password", async () => {
    const user = await signIn("New.Person@Codefox.ai", "New Person");
    expect(user.role).toBe("member");
    expect(user.email).toBe("new.person@codefox.ai");
    expect(user.passwordHash).toBeNull();
  });
  it("returns the existing row on the second sign-in — no duplicate", async () => {
    const first = await signIn("again@codefox.ai", "A");
    const second = await signIn("again@codefox.ai", "Renamed");
    expect(second.id).toBe(first.id);
    expect(second.name).toBe("A"); // sign-in never rewrites the local profile
  });
  it("matches a locally bootstrapped admin case-insensitively and keeps them admin", async () => {
    // /setup and invites store the address as typed, so this row is what a
    // founder who bootstrapped as `Founder.X@Codefox.ai` actually has.
    const id = newId("usr");
    await db.insert(users).values({
      id, email: "Founder.X@Codefox.ai", name: "F", passwordHash: "x", role: "admin",
    });

    const viaSso = await signIn("founder.x@codefox.ai", "F");

    expect(viaSso.id).toBe(id);
    expect(viaSso.role).toBe("admin");
    const rows = await db
      .select()
      .from(users)
      .where(sql`lower(${users.email}) = 'founder.x@codefox.ai'`);
    expect(rows).toHaveLength(1); // not two accounts for one person
  });
  it("falls back to the address local-part when Google sends no name", async () => {
    expect((await signIn("noname@codefox.ai", null)).name).toBe("noname");
  });
});

describe("refreshGuestName (playground sign-in)", () => {
  const guest = "guest-0a1b2c3d4e5f60718293a4b5c6d7e8f9@guest.playground.invalid";
  const nameInDb = async (id: string) => (await db.select().from(users).where(sql`${users.id} = ${id}`))[0]!.name;

  it("replaces the address prefix a guest row was created with by the asserted name", async () => {
    const user = await signIn(guest, null); // created with the prefix as its name
    expect(user.name).toBe("guest-0a1b2c3d4e5f60718293a4b5c6d7e8f9");
    const after = await refreshGuestName(db, user, "Visitor");
    expect(after.name).toBe("Visitor");
    expect(await nameInDb(user.id)).toBe("Visitor");
  });
  it("falls back to Guest when the assertion names nobody, or is the prefix again", async () => {
    const user = await signIn(guest, null);
    expect((await refreshGuestName(db, user, null)).name).toBe("Guest");
    expect((await refreshGuestName(db, user, "guest-0a1b2c3d4e5f6071")).name).toBe("Guest");
    expect(await nameInDb(user.id)).toBe("Guest");
  });
  it("never touches a row that is not a guest's", async () => {
    const user = await signIn("again@codefox.ai", "A");
    const after = await refreshGuestName(db, user, "Someone Else");
    expect(after.name).toBe(user.name);
    expect(await nameInDb(user.id)).toBe(user.name);
  });
});
