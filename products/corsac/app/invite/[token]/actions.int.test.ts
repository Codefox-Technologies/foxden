import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The public invite-accept action by direct invocation. This is the only
 * unauthenticated surface that creates an account, so the cases that matter
 * are the refusals: a dead token says nothing about WHY, and neither a
 * duplicate address nor a weak password may burn a live invite.
 */
const { RedirectSignal, cookieJar } = vi.hoisted(() => {
  class RedirectSignal extends Error {
    url: string;
    constructor(url: string) {
      super(`redirect:${url}`);
      this.url = url;
    }
  }
  return { RedirectSignal, cookieJar: new Map<string, string>() };
});

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      cookieJar.has(name) ? { name, value: cookieJar.get(name)! } : undefined,
    set: (name: string, value: string) => cookieJar.set(name, value),
  }),
  // Multi-hop on purpose: this action used to store the WHOLE header into
  // sessions.ip instead of the first hop.
  headers: async () =>
    new Headers({ "user-agent": "vitest", "x-forwarded-for": "203.0.113.7, 10.0.0.1" }),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new RedirectSignal(url);
  },
}));

import { getSessionUser } from "@/lib/auth";
import { createInvite } from "@/lib/auth/invite";
import { sha256Hex } from "@codefox/shared/auth/tokens.ts";
import { db } from "@/lib/db/client";
import { sessions, userInvites, users } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { acceptInviteAction } from "./actions";

const SESSION_COOKIE = "corsac_session";
const DEAD_TOKEN_MESSAGE =
  "This invitation link is no longer valid. Ask someone who can manage Corsac to send you a new one.";

function acceptForm(over: { name?: string; password?: string } = {}): FormData {
  const fd = new FormData();
  fd.set("name", over.name ?? "Nina Newcomer");
  fd.set("password", over.password ?? "correcthorsebattery");
  return fd;
}

/** Runs an action expected to redirect; returns the target URL. */
async function expectRedirect(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
  } catch (e) {
    if (e instanceof RedirectSignal) return e.url;
    throw e;
  }
  throw new Error("expected a redirect");
}

let adminId: string;
const createdEmails: string[] = [];

// The auth suite bootstraps against an EMPTY users table (first boot) —
// leave it the way we found it.
beforeAll(async () => {
  adminId = newId("usr");
  await db.insert(users).values({
    id: adminId,
    email: `inviter-${adminId}@x.com`,
    name: "Ada Admin",
    passwordHash: "x",
    role: "admin",
  });
  createdEmails.push(`inviter-${adminId}@x.com`);
});

afterAll(async () => {
  const rows = await db.select({ id: users.id }).from(users).where(inArray(users.email, createdEmails));
  const ids = rows.map((r) => r.id);
  await db.delete(userInvites).where(eq(userInvites.invitedBy, adminId));
  if (ids.length > 0) {
    await db.delete(sessions).where(inArray(sessions.userId, ids));
    await db.delete(users).where(inArray(users.id, ids));
  }
});

beforeEach(() => {
  cookieJar.clear();
});

describe("invite accept", () => {
  it("a fresh invite creates the member, signs them in, and lands on /documents", async () => {
    const email = `fresh-${newId("usr")}@x.com`;
    createdEmails.push(email);
    const raw = await createInvite(db, adminId, email);

    expect(await expectRedirect(() => acceptInviteAction(raw, {}, acceptForm()))).toBe("/documents");

    const [user] = await db.select().from(users).where(eq(users.email, email));
    expect(user.role).toBe("member");
    expect(user.name).toBe("Nina Newcomer");

    // Signed in for real: the cookie value resolves to the new user.
    const token = cookieJar.get(SESSION_COOKIE)!;
    expect(token).toMatch(/^ses_/);
    expect((await getSessionUser(db, token))?.id).toBe(user.id);
    const [session] = await db.select().from(sessions).where(eq(sessions.userId, user.id));
    expect(session.ip).toBe("203.0.113.7"); // first hop only, same as the login route

    // Single use: the invite is burned and the link is dead from here on.
    const [invite] = await db.select().from(userInvites).where(eq(userInvites.tokenHash, sha256Hex(raw)));
    expect(invite.usedAt).not.toBeNull();
    expect(await acceptInviteAction(raw, {}, acceptForm())).toEqual({ error: DEAD_TOKEN_MESSAGE });
  });

  it("an address that already has an account is refused, leaving the invite live", async () => {
    const email = `taken-${newId("usr")}@x.com`;
    createdEmails.push(email);
    await db.insert(users).values({ id: newId("usr"), email, name: "Existing", passwordHash: "x" });
    const raw = await createInvite(db, adminId, email);

    const res = await acceptInviteAction(raw, {}, acceptForm());
    expect(res.error).toBe(`An account already exists for ${email}`);
    expect(cookieJar.has(SESSION_COOKIE)).toBe(false);

    const [invite] = await db.select().from(userInvites).where(eq(userInvites.tokenHash, sha256Hex(raw)));
    expect(invite.usedAt).toBeNull(); // NOT burned — the conflict can be cleared
  });

  it("a short password is refused inline and does not burn the invite", async () => {
    const email = `short-${newId("usr")}@x.com`;
    createdEmails.push(email);
    const raw = await createInvite(db, adminId, email);

    const res = await acceptInviteAction(raw, {}, acceptForm({ password: "elevenchars" }));
    expect(res.error).toMatch(/at least 12 characters/);
    expect(await db.select().from(users).where(eq(users.email, email))).toEqual([]);
    const [invite] = await db.select().from(userInvites).where(eq(userInvites.tokenHash, sha256Hex(raw)));
    expect(invite.usedAt).toBeNull();

    // The same link still works once the password is long enough.
    expect(await expectRedirect(() => acceptInviteAction(raw, {}, acceptForm()))).toBe("/documents");
  });

  it("requires a name", async () => {
    const raw = await createInvite(db, adminId, `named-${newId("usr")}@x.com`);
    expect(await acceptInviteAction(raw, {}, acceptForm({ name: "  " }))).toEqual({
      error: "Enter your name",
    });
  });

  it("an unknown and an expired token are refused with the SAME message", async () => {
    const expiredEmail = `expired-${newId("usr")}@x.com`;
    const expiredRaw = await createInvite(db, adminId, expiredEmail);
    await db
      .update(userInvites)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(userInvites.tokenHash, sha256Hex(expiredRaw)));

    const unknown = await acceptInviteAction("inv_nothing_like_a_token", {}, acceptForm());
    const expired = await acceptInviteAction(expiredRaw, {}, acceptForm());
    expect(unknown).toEqual({ error: DEAD_TOKEN_MESSAGE });
    expect(expired).toEqual(unknown); // nothing distinguishes never-existed from expired
    // ...and no account is created for the expired invite's address.
    expect(await db.select().from(users).where(eq(users.email, expiredEmail))).toEqual([]);
    expect(cookieJar.has(SESSION_COOKIE)).toBe(false);
  });
});
