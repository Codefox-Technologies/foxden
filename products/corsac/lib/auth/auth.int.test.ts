import postgres from "postgres";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { truncateAll } from "@codefox/shared/testing/truncate.ts";
import { db } from "@/lib/db/client";
import {
  bootstrapAdmin, needsSetup, createSession, getSessionUser, destroySession,
  createPasswordReset, consumePasswordReset,
  createInvite, consumeInvite,
} from "./index";
import { DuplicateUserError, provisionAgent } from "./invite";
import { verifyPassword, verifyUserPassword } from "@codefox/shared/auth/password.ts";
import { sha256Hex } from "@codefox/shared/auth/tokens.ts";
import { adminEvents, sessions, userInvites, users } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { eq, sql } from "drizzle-orm";
import { findOrCreateSsoUser } from "./sso";

// Read once, while the modules above load.
vi.hoisted(() => void (process.env.SEED_OWNER_EMAIL = "owner@codefox.ai"));

// A true first boot needs no users, and a file that ran before may have left people and the documents that
// keep them from being deleted. So every table is emptied, through the owner in the `corsac_app` run
// (CORSAC_TEST_OWNER_DATABASE_URL): the runtime login may not TRUNCATE.
beforeAll(async () => {
  const ownerUrl = process.env.CORSAC_TEST_OWNER_DATABASE_URL ?? process.env.DATABASE_URL!;
  const owner = postgres(ownerUrl, { max: 1, onnotice: () => {} });
  try {
    await truncateAll(owner, { keep: ["schema_migrations"] });
  } finally {
    await owner.end({ timeout: 5 });
  }
});

describe("auth", () => {
  it("an agent alone leaves first boot open (0033)", async () => {
    expect(await needsSetup(db)).toBe(true);
    const made = await provisionAgent(db, { email: "agent-first@agents.test", role: "member", name: "Agent" });
    expect(made.status).toBe("created");
    expect(await needsSetup(db)).toBe(true);
    await db.delete(adminEvents).where(eq(adminEvents.subjectId, made.externalUserId!));
    await db.delete(users).where(eq(users.id, made.externalUserId!));
  });
  it("keeps nobody Foxden Admin let in waiting for the owner, whose account is made for them to find", async () => {
    expect(await findOrCreateSsoUser(db, { email: "ruth@codefox.ai", name: "Ruth" })).toEqual({ refuse: "setup_required" });
    expect(await findOrCreateSsoUser(db, { email: "ruth@codefox.ai", name: "Ruth", admitted: true })).toMatchObject({ name: "Ruth", role: "member" });
    const [waiting] = await db.select().from(users).where(eq(users.email, "owner@codefox.ai"));
    expect(waiting).toMatchObject({ role: "admin", name: "owner", passwordHash: null });
    expect(await findOrCreateSsoUser(db, { email: "owner@codefox.ai", name: "Olive Hart", admitted: true })).toMatchObject({ id: waiting!.id, name: "Olive Hart", role: "admin" });
    expect(await db.select().from(users)).toHaveLength(2);
    await db.delete(users);
  });
  it("first boot creates admin once, then registration is closed", async () => {
    expect(await needsSetup(db)).toBe(true);
    const admin = await bootstrapAdmin(db, { email: "a@codefox.ai", name: "A", password: "hunter2hunter2" });
    expect(admin.role).toBe("admin");
    expect(await needsSetup(db)).toBe(false);
    await expect(
      bootstrapAdmin(db, { email: "b@x.com", name: "B", password: "hunter2hunter2" }),
    ).rejects.toThrow(/closed/i);
  });
  it("session round-trip", async () => {
    const [u] = await db.select().from(users).where(eq(users.email, "a@codefox.ai"));
    const { token } = await createSession(db, u.id, {});
    expect((await getSessionUser(db, token))?.id).toBe(u.id);
    expect(await getSessionUser(db, "ses_bogus")).toBeNull();
  });
  it("password reset is single-use", async () => {
    const raw = await createPasswordReset(db, "a@codefox.ai");
    expect(raw).toBeTruthy();
    expect(await consumePasswordReset(db, raw!, "newpassword123")).toBe(true);
    expect(await consumePasswordReset(db, raw!, "again-long-enough")).toBe(false);
    const [u] = await db.select().from(users).where(eq(users.email, "a@codefox.ai"));
    expect(await verifyPassword(u.passwordHash!, "newpassword123")).toBe(true);
  });
  it("password reset revokes every session the user already holds", async () => {
    const [u] = await db.select().from(users).where(eq(users.email, "a@codefox.ai"));
    const { token: attacker } = await createSession(db, u.id, {});
    const { token: other } = await createSession(db, u.id, {});
    const [bystander] = await db
      .insert(users)
      .values({ id: newId("usr"), email: "bystander@codefox.ai", name: "B", passwordHash: null })
      .returning();
    const { token: kept } = await createSession(db, bystander!.id, {});

    const raw = await createPasswordReset(db, "a@codefox.ai");
    expect(await consumePasswordReset(db, raw!, "owner-takes-it-back")).toBe(true);
    expect(await getSessionUser(db, attacker)).toBeNull();
    expect(await getSessionUser(db, other)).toBeNull();
    expect(await db.select().from(sessions).where(eq(sessions.userId, u.id))).toHaveLength(0);
    // Only that user's sessions: nobody else is signed out.
    expect((await getSessionUser(db, kept))?.id).toBe(bystander!.id);
  });
  it("a dead reset token revokes nothing", async () => {
    const [u] = await db.select().from(users).where(eq(users.email, "a@codefox.ai"));
    const { token } = await createSession(db, u.id, {});
    expect(await consumePasswordReset(db, "not-a-real-token", "owner-takes-it-back")).toBe(false);
    expect((await getSessionUser(db, token))?.id).toBe(u.id);
  });
  it("reset for unknown email returns null (non-enumerating)", async () => {
    expect(await createPasswordReset(db, "nobody@x.com")).toBeNull();
  });
  it("reset finds the account whatever the case of the typed address, as sign-in does", async () => {
    const raw = await createPasswordReset(db, "A@CodeFox.AI");
    expect(raw).toBeTruthy();
    expect(await consumePasswordReset(db, raw!, "mixed-case-reset")).toBe(true);
  });
  it("invite round-trip is single-use and creates a member", async () => {
    const [admin] = await db.select().from(users).where(eq(users.email, "a@codefox.ai"));
    const raw = await createInvite(db, admin.id, "m@codefox.ai");
    expect(raw).toBeTruthy();
    const member = await consumeInvite(db, raw, { name: "M", password: "memberpass123" });
    expect(member?.role).toBe("member");
    expect(member?.email).toBe("m@codefox.ai");
    expect(member?.passwordHash?.startsWith("$argon2id$")).toBe(true);
    expect(await consumeInvite(db, raw, { name: "M2", password: "memberpass123" })).toBeNull();
  });
  it("a re-sent invitation replaces the earlier one, and accepting clears the rest", async () => {
    const [admin] = await db.select().from(users).where(eq(users.email, "a@codefox.ai"));
    const first = await createInvite(db, admin.id, "Twice@codefox.ai", "admin");
    const second = await createInvite(db, admin.id, "twice@codefox.ai", "member");
    // The admin link sent first no longer opens anything.
    expect(await consumeInvite(db, first, { name: "T", password: "memberpass123" })).toBeNull();
    const member = await consumeInvite(db, second, { name: "T", password: "memberpass123" });
    expect(member?.role).toBe("member");
    const open = await db.select().from(userInvites).where(sql`lower(${userInvites.email}) = 'twice@codefox.ai'`);
    expect(open).toHaveLength(2);
    expect(open.every((i) => i.usedAt !== null || i.revokedAt !== null)).toBe(true);
  });
  it("concurrent first-boot calls create exactly one manager", async () => {
    await db.delete(userInvites); // invited_by has no ON DELETE cascade
    await db.delete(users);
    const results = await Promise.allSettled([
      bootstrapAdmin(db, { email: "c1@codefox.ai", name: "C1", password: "hunter2hunter2" }),
      bootstrapAdmin(db, { email: "c2@codefox.ai", name: "C2", password: "hunter2hunter2" }),
    ]);
    const winners = results.filter((r) => r.status === "fulfilled");
    const losers = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(1);
    expect(String(losers[0].reason)).toMatch(/closed/i);
    const rows = await db.select().from(users);
    expect(rows).toHaveLength(1);
    expect(rows[0].role).toBe("admin");
  });
  it("session tokens are stored hashed at rest; raw token still round-trips", async () => {
    const [u] = await db.select().from(users).limit(1);
    const { token } = await createSession(db, u.id, {});
    expect(token.startsWith("ses_")).toBe(true);
    const [hashedRow] = await db.select().from(sessions).where(eq(sessions.id, sha256Hex(token)));
    expect(hashedRow?.userId).toBe(u.id);
    const rawRows = await db.select().from(sessions).where(eq(sessions.id, token));
    expect(rawRows).toHaveLength(0); // the raw cookie value never touches the DB
    expect((await getSessionUser(db, token))?.id).toBe(u.id);
    await destroySession(db, token);
    expect(await getSessionUser(db, token)).toBeNull();
  });
  it("duplicate-email invite throws DuplicateUserError without burning the invite", async () => {
    const [admin] = await db.select().from(users).limit(1);
    const dupEmail = "dup@codefox.ai";
    await db.insert(users).values({ id: newId("usr"), email: dupEmail, name: "Dup", passwordHash: "x" });
    const raw = await createInvite(db, admin.id, dupEmail);
    await expect(
      consumeInvite(db, raw, { name: "D", password: "longenough123" }),
    ).rejects.toBeInstanceOf(DuplicateUserError);
    const [inv] = await db.select().from(userInvites).where(eq(userInvites.tokenHash, sha256Hex(raw)));
    expect(inv.usedAt).toBeNull();
    // Once the conflict clears, the SAME un-burned invite still works.
    await db.delete(users).where(eq(users.email, dupEmail));
    const member = await consumeInvite(db, raw, { name: "D", password: "longenough123" });
    expect(member?.email).toBe(dupEmail);
  });
  it("passwords under 12 chars are rejected at all three lib entry points", async () => {
    const short = "elevenchars";
    await expect(
      bootstrapAdmin(db, { email: "short@x.com", name: "S", password: short }),
    ).rejects.toThrow(/at least 12/);
    const [admin] = await db.select().from(users).limit(1);
    const inviteRaw = await createInvite(db, admin.id, "fresh@codefox.ai");
    await expect(
      consumeInvite(db, inviteRaw, { name: "F", password: short }),
    ).rejects.toThrow(/at least 12/);
    // A rejected password never burns the invite.
    const member = await consumeInvite(db, inviteRaw, { name: "F", password: "adequatepass" });
    expect(member?.email).toBe("fresh@codefox.ai");
    const resetRaw = await createPasswordReset(db, admin.email);
    await expect(consumePasswordReset(db, resetRaw!, short)).rejects.toThrow(/at least 12/);
    // ...nor the reset token.
    expect(await consumePasswordReset(db, resetRaw!, "adequatepass1")).toBe(true);
  });
  it("a user with no password hash is storable and can never password-login", async () => {
    const id = newId("usr");
    await db.insert(users).values({ id, email: "sso@codefox.ai", name: "S", passwordHash: null });
    const [row] = await db.select().from(users).where(eq(users.id, id));
    expect(row.passwordHash).toBeNull();
    expect(await verifyUserPassword(row.passwordHash, "")).toBe(false);
  });
});
