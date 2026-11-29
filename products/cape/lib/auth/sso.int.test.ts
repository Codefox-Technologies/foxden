import { beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { userInvites } from "@/lib/db/schema/auth";
import { resetDb } from "@/lib/test/db";
import { bootstrapAdmin } from "./bootstrap";
import { findOrCreateSsoUser } from "./sso";

/**
 * Who a "Continue with Codefox" becomes in Cape, against the real table — and,
 * in the `cape_app` run, with the runtime login's own grants: a first SSO
 * sign-in INSERTs a user, which must not be a right only the owner holds.
 *
 * Past first boot throughout: before it only the owner gets in, and that is
 * `first-owner.int.test.ts`.
 */

beforeEach(async () => {
  await resetDb();
});

const pastFirstBoot = () => db.insert(users).values({ id: "usr_ssofirstadmin01", email: "boss@codefox.ai", name: "Boss", role: "admin" });

async function signIn(email: string, name: string | null) {
  const user = await findOrCreateSsoUser(db, { email, name });
  if ("refuse" in user) throw new Error(`refused ${email}: ${user.refuse}`);
  return user;
}

describe("findOrCreateSsoUser", () => {
  it("adopts the founder's /setup admin by address, whatever its case, and changes nothing", async () => {
    const founder = await bootstrapAdmin(db, { email: "Founder@Codefox.ai", name: "Founder", password: "correct-horse-battery" });
    const user = await signIn("founder@codefox.ai", "Somebody Else");
    expect(user.id).toBe(founder.id);
    expect(user.role).toBe("admin");
    expect(user.name).toBe("Founder");
    expect(user.passwordHash).not.toBeNull();
    const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(users);
    expect(n).toBe(1);
  });

  it("makes a granted newcomer an agent: member, no team lead, no password", async () => {
    await pastFirstBoot();
    const user = await signIn(" New.Agent@Codefox.ai ", null);
    expect(user).toMatchObject({ email: "new.agent@codefox.ai", name: "new.agent", role: "member", teamLead: false, passwordHash: null });
    // A second sign-in is the same account, not a second one.
    expect((await signIn("new.agent@codefox.ai", "New Agent")).id).toBe(user.id);
  });

  it("an invited account's first Codefox sign-in accepts the invitation: no longer \"Invited\", on the team, its link closed", async () => {
    const [admin] = await db.insert(users).values({ id: "usr_ssoinviteradmin", email: "boss@codefox.ai", name: "Boss", role: "admin" }).returning();
    const [invited] = await db.insert(users).values({ id: "usr_ssoinvitedagent", email: "Ann@Codefox.ai", name: "", role: "member", invitedAt: new Date() }).returning();
    await db.insert(userInvites).values({ id: "uiv_ssoinvite000001", email: "ann@codefox.ai", tokenHash: "x".repeat(64), invitedBy: admin.id, userId: invited.id,
      expiresAt: new Date(Date.now() + 86_400_000) });
    const user = await signIn("ann@codefox.ai", "Ann Agent");
    expect(user).toMatchObject({ id: invited.id, name: "Ann Agent", role: "member", inviteAcceptedAt: expect.any(Date) });
    expect((await db.select().from(userInvites))[0].usedAt).toEqual(expect.any(Date));
    // A deactivated invitee is not accepted by signing in: the callback refuses it.
    await db.insert(users).values({ id: "usr_ssoinvitedgone0", email: "gone2@codefox.ai", name: "", role: "member", invitedAt: new Date(), deactivatedAt: new Date() });
    expect((await signIn("gone2@codefox.ai", "Gone")).inviteAcceptedAt).toBeNull();
  });

  it("returns a deactivated account as it is — the callback is what refuses it", async () => {
    await pastFirstBoot();
    const created = await signIn("gone@codefox.ai", "Gone");
    await db.execute(sql`UPDATE users SET deactivated_at = now() WHERE id = ${created.id}`);
    expect((await signIn("gone@codefox.ai", "Gone")).deactivatedAt).not.toBeNull();
  });
});
