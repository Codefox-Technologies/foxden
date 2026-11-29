import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { sha256Hex } from "@codefox/shared/auth/tokens.ts";
import { POST as loginPOST } from "@/app/api/auth/login/route";
import { db } from "@/lib/db/client";
import { adminEvents, passwordResetTokens, userInvites, users } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { AGENT_CANNOT_SIGN_IN, AgentCannotSignInError } from "./agents";
import { createInvite, consumeInvite, provisionAgent } from "./invite";
import { consumePasswordReset, createPasswordReset } from "./reset";
import { findOrCreateSsoUser } from "./sso";

/**
 * An agent never signs in (0033). Every door
 * Corsac has is tried with the agent's own address: the password form, Google
 * and Codefox sign-in (both `findOrCreateSsoUser`), an invitation link and a
 * reset link. Each refuses, and none leaves a session, a password or a spent
 * token behind.
 */

const TAG = newId("usr").toLowerCase();
const agentEmail = `fox-${TAG}@agents.test`;
const personEmail = `person-${TAG}@agents.test`;
let agentId: string;

beforeAll(async () => {
  // A person, so the instance is past first boot whatever ran before: an
  // agent alone does not count as set up (`needsSetup`).
  await db.insert(users).values({ id: newId("usr"), email: personEmail, name: "Person" });
  const made = await provisionAgent(db, { email: agentEmail, role: "member", name: "Fox" });
  if (made.status !== "created") throw new Error(`expected created, got ${made.status}`);
  agentId = made.externalUserId!;
});

afterAll(async () => {
  await db.delete(passwordResetTokens).where(eq(passwordResetTokens.userId, agentId));
  await db.delete(userInvites).where(eq(userInvites.email, agentEmail));
  await db.delete(adminEvents).where(eq(adminEvents.subjectId, agentId));
  await db.delete(users).where(inArray(users.email, [agentEmail, personEmail]));
});

describe("an agent never signs in", () => {
  it("the database refuses an agent a password, and a manager role", async () => {
    await expect(db.update(users).set({ passwordHash: "x" }).where(eq(users.id, agentId))).rejects.toThrow();
    await expect(db.update(users).set({ role: "admin" }).where(eq(users.id, agentId))).rejects.toThrow();
  });

  it("the password form refuses it in the words a wrong password gets", async () => {
    const body = new FormData();
    body.set("email", agentEmail);
    body.set("password", "a-password-long-enough");
    const res = await loginPOST(new Request("http://localhost:3000/api/auth/login", { method: "POST", body }));
    // Back to the sign-in card with the wrong-password refusal (`?error=invalid`),
    // the same answer an unknown address or a wrong password gets.
    expect(res.status).toBe(303);
    const to = new URL(res.headers.get("location") ?? "");
    expect(to.pathname).toBe("/login");
    expect(to.searchParams.get("error")).toBe("invalid");
  });

  it("Google and Codefox sign-in refuse it with agent_cannot_sign_in, whatever the case", async () => {
    expect(await findOrCreateSsoUser(db, { email: agentEmail.toUpperCase(), name: "Somebody" })).toEqual({
      refuse: AGENT_CANNOT_SIGN_IN,
    });
    // Nothing was made or changed on the way.
    const rows = await db.select().from(users).where(eq(users.id, agentId));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: "agent", name: "Fox", passwordHash: null });
  });

  it("an invitation link for its address is refused, and is not spent", async () => {
    const token = await createInvite(db, null, agentEmail.toUpperCase());
    await expect(
      db.transaction((tx) => consumeInvite(tx, token, { name: "Claimant", password: "a-password-long-enough" })),
    ).rejects.toMatchObject({ code: AGENT_CANNOT_SIGN_IN });
    const [invite] = await db.select().from(userInvites).where(eq(userInvites.tokenHash, sha256Hex(token)));
    expect(invite!.usedAt).toBeNull();
  });

  it("a reset link is never minted for it, and one that exists anyway is refused and not spent", async () => {
    expect(await createPasswordReset(db, agentEmail)).toBeNull();

    const raw = `raw-${TAG}`;
    await db.insert(passwordResetTokens).values({
      id: newId("otp"),
      userId: agentId,
      tokenHash: sha256Hex(raw),
      expiresAt: new Date(Date.now() + 60_000),
    });
    await expect(consumePasswordReset(db, raw, "a-password-long-enough")).rejects.toBeInstanceOf(AgentCannotSignInError);
    const [token] = await db.select().from(passwordResetTokens).where(eq(passwordResetTokens.userId, agentId));
    expect(token!.usedAt).toBeNull();
    expect((await db.select().from(users).where(eq(users.id, agentId)))[0]!.passwordHash).toBeNull();
  });
});
