import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { sessions, users } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { hashPassword } from "@codefox/shared/auth/password.ts";
import { LastAdminError } from "@codefox/shared/access";
import { setUserActive, UserNotFoundError } from "./roles";
import { createSession, getSessionUser } from "./session";

/**
 * Deactivation (0010). Like the roles suite, the last-admin guard counts
 * admins instance-wide, so this suite has to be the only source of ACTIVE
 * admins while it runs — and it gets there without deleting anything it did
 * not create: demote whatever admins exist on the way in, restore them on the
 * way out, delete only its own rows.
 */
let priorAdmins: string[] = [];
const created: string[] = [];

async function makeUser(role: "admin" | "member", password?: string) {
  const id = newId("usr");
  const [row] = await db
    .insert(users)
    .values({
      id,
      email: `deact-${id}@x.com`,
      name: "Dee Active",
      role,
      passwordHash: password ? await hashPassword(password) : null,
    })
    .returning();
  created.push(id);
  return row!;
}

beforeAll(async () => {
  const admins = await db.select({ id: users.id }).from(users).where(eq(users.role, "admin"));
  priorAdmins = admins.map((a) => a.id);
  if (priorAdmins.length > 0) {
    await db.update(users).set({ role: "member" }).where(inArray(users.id, priorAdmins));
  }
});

afterAll(async () => {
  if (created.length > 0) {
    await db.delete(sessions).where(inArray(sessions.userId, created));
    await db.delete(users).where(inArray(users.id, created));
  }
  if (priorAdmins.length > 0) {
    await db.update(users).set({ role: "admin" }).where(inArray(users.id, priorAdmins));
  }
});

describe("user deactivation", () => {
  it("1. kills existing sessions — both the rows and the cookie", async () => {
    const user = await makeUser("member");
    const { token } = await createSession(db, user.id, { ip: "203.0.113.1" });
    expect((await getSessionUser(db, token))?.id).toBe(user.id);

    await setUserActive(db, user.id, false);

    expect(await getSessionUser(db, token)).toBeNull();
    expect(await db.select().from(sessions).where(eq(sessions.userId, user.id))).toHaveLength(0);
  });

  it("2. the flag alone blocks a session, even one opened after the switch", async () => {
    const user = await makeUser("member");
    await setUserActive(db, user.id, false);
    // Belt and braces: `setUserActive` deletes the rows, so this proves the
    // resolver refuses on the flag rather than on the missing row.
    const { token } = await createSession(db, user.id, {});
    expect(await getSessionUser(db, token)).toBeNull();
  });

  it("3. reactivation restores sign-in but not the old sessions", async () => {
    const user = await makeUser("member");
    const { token: old } = await createSession(db, user.id, {});
    await setUserActive(db, user.id, false);
    const restored = await setUserActive(db, user.id, true);
    expect(restored.deactivatedAt).toBeNull();

    expect(await getSessionUser(db, old)).toBeNull(); // the row is gone for good
    const { token: fresh } = await createSession(db, user.id, {});
    expect((await getSessionUser(db, fresh))?.id).toBe(user.id);
  });

  it("4. the last active manager cannot be deactivated", async () => {
    const only = await makeUser("admin");
    await expect(setUserActive(db, only.id, false)).rejects.toBeInstanceOf(LastAdminError);
    await expect(setUserActive(db, only.id, false)).rejects.toThrow(/promote someone else before deactivating them$/);
    const [still] = await db.select().from(users).where(eq(users.id, only.id));
    expect(still.deactivatedAt).toBeNull();

    // A SECOND admin makes the first one deactivatable…
    const second = await makeUser("admin");
    const off = await setUserActive(db, only.id, false);
    expect(off.deactivatedAt).not.toBeNull();

    // …and now the second one is the last: a deactivated admin administers
    // nothing, so it does not count toward the tally.
    await expect(setUserActive(db, second.id, false)).rejects.toBeInstanceOf(LastAdminError);
    expect((await setUserActive(db, only.id, true)).deactivatedAt).toBeNull();
  });

  it("5. deactivation touches nothing but the flag and the sessions", async () => {
    const user = await makeUser("member", "a-real-password-here");
    const before = (await db.select().from(users).where(eq(users.id, user.id)))[0];
    await setUserActive(db, user.id, false);
    const after = (await db.select().from(users).where(eq(users.id, user.id)))[0];
    expect({ ...after, deactivatedAt: null }).toEqual({ ...before, deactivatedAt: null });
    // Notably the password hash survives: reactivation must not require a reset.
    expect(after.passwordHash).toBe(before.passwordHash);
  });

  it("6. an unknown user is a UserNotFoundError, and the switch is idempotent", async () => {
    await expect(setUserActive(db, "usr_nope", false)).rejects.toBeInstanceOf(UserNotFoundError);
    const user = await makeUser("member");
    const first = await setUserActive(db, user.id, false);
    const again = await setUserActive(db, user.id, false);
    expect(again.deactivatedAt?.getTime()).toBe(first.deactivatedAt?.getTime());
  });
});
