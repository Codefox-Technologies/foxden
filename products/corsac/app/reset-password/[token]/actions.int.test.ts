import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * The password-reset flow end to end by direct invocation: the request route
 * (which mints the token and enqueues its mail in one transaction) and the
 * accept action (which burns it). Like the invite twin, the cases that matter
 * are the refusals — this is an unauthenticated surface that changes a
 * credential, and an unknown address must be indistinguishable from a known
 * one.
 */
const { RedirectSignal } = vi.hoisted(() => {
  class RedirectSignal extends Error {
    url: string;
    constructor(url: string) {
      super(`redirect:${url}`);
      this.url = url;
    }
  }
  return { RedirectSignal };
});

vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new RedirectSignal(url);
  },
}));

import { POST as forgotPOST } from "@/app/api/auth/forgot-password/route";
import { verifyUserPassword } from "@/lib/auth";
import { sha256Hex } from "@codefox/shared/auth/tokens.ts";
import { db } from "@/lib/db/client";
import { jobOutbox, passwordResetTokens, users } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { resetPasswordAction } from "./actions";

const DEAD_TOKEN_MESSAGE =
  "This reset link is no longer valid. Ask for a new one and use the most recent email.";
const NEW_PASSWORD = "brand-new-passphrase";

const createdIds: string[] = [];

function form(password: string): FormData {
  const fd = new FormData();
  fd.set("password", password);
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

/** The reset request as the form makes it — same-origin, form-encoded. */
function forgotRequest(email: string): Request {
  const body = new FormData();
  body.set("email", email);
  return new Request("http://localhost:3000/api/auth/forgot-password", { method: "POST", body });
}

/** The raw token out of the mail the request enqueued. */
async function tokenFromMail(email: string): Promise<string | null> {
  const jobs = await db.select().from(jobOutbox).where(eq(jobOutbox.kind, "email.send"));
  const mine = jobs.filter((j) => (j.payload as { to?: string }).to === email);
  if (mine.length === 0) return null;
  const { text } = mine[mine.length - 1].payload as { text: string };
  return text.match(/\/reset-password\/([A-Za-z0-9_-]+)/)?.[1] ?? null;
}

async function makeUser(label: string): Promise<{ id: string; email: string }> {
  const id = newId("usr");
  const email = `reset-${label}-${id}@x.com`;
  await db.insert(users).values({ id, email, name: "Rita Reset", passwordHash: "x" });
  createdIds.push(id);
  return { id, email };
}

// The auth suite bootstraps against an EMPTY users table (first boot) —
// leave it the way we found it.
beforeAll(async () => {
  await db.delete(jobOutbox).where(eq(jobOutbox.kind, "email.send"));
});

afterAll(async () => {
  if (createdIds.length > 0) {
    await db.delete(passwordResetTokens).where(inArray(passwordResetTokens.userId, createdIds));
    await db.delete(users).where(inArray(users.id, createdIds));
  }
  await db.delete(jobOutbox).where(eq(jobOutbox.kind, "email.send"));
});

describe("password reset", () => {
  it("1. a known address gets a token and its mail, in one transaction", async () => {
    const { id, email } = await makeUser("known");

    const res = await forgotPOST(forgotRequest(email));
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toContain("/forgot-password?sent=1");

    const rows = await db
      .select()
      .from(passwordResetTokens)
      .where(eq(passwordResetTokens.userId, id));
    expect(rows).toHaveLength(1);

    // The row and the mail arrive together — the emailed token has a row
    // behind it, and the row is not orphaned without its mail.
    const raw = await tokenFromMail(email);
    expect(raw).not.toBeNull();
    expect(rows[0].tokenHash).toBe(sha256Hex(raw!));
  });

  it("2. an unknown address is indistinguishable from a known one — and mails nobody", async () => {
    const stranger = `nobody-${newId("usr")}@x.com`;
    const res = await forgotPOST(forgotRequest(stranger));
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toContain("/forgot-password?sent=1");
    expect(await tokenFromMail(stranger)).toBeNull();
  });

  it("3. a cross-origin POST is refused before anything is minted", async () => {
    const { id, email } = await makeUser("crossorigin");
    const body = new FormData();
    body.set("email", email);
    const res = await forgotPOST(
      new Request("http://localhost:3000/api/auth/forgot-password", {
        method: "POST",
        headers: { origin: "https://evil.example" },
        body,
      }),
    );
    expect(res.status).toBe(403);
    expect(
      await db.select().from(passwordResetTokens).where(eq(passwordResetTokens.userId, id)),
    ).toHaveLength(0);
  });

  it("4. the token sets the new password once, then is dead", async () => {
    const { id, email } = await makeUser("consume");
    await forgotPOST(forgotRequest(email));
    const raw = (await tokenFromMail(email))!;

    expect(await expectRedirect(() => resetPasswordAction(raw, {}, form(NEW_PASSWORD)))).toBe(
      "/login?reset=1",
    );

    const [user] = await db.select().from(users).where(eq(users.id, id));
    expect(await verifyUserPassword(user.passwordHash, NEW_PASSWORD)).toBe(true);

    const [row] = await db
      .select()
      .from(passwordResetTokens)
      .where(eq(passwordResetTokens.tokenHash, sha256Hex(raw)));
    expect(row.usedAt).not.toBeNull();
    expect(await resetPasswordAction(raw, {}, form("another-good-password"))).toEqual({
      error: DEAD_TOKEN_MESSAGE,
    });
  });

  it("5. unknown, expired and used tokens all give the SAME sentence", async () => {
    const { id, email } = await makeUser("dead");
    await forgotPOST(forgotRequest(email));
    const expired = (await tokenFromMail(email))!;
    await db
      .update(passwordResetTokens)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(passwordResetTokens.userId, id));

    for (const token of [expired, "csk_not_a_reset_token_at_all"]) {
      expect(await resetPasswordAction(token, {}, form(NEW_PASSWORD))).toEqual({
        error: DEAD_TOKEN_MESSAGE,
      });
    }
  });

  it("6. a short password is refused inline and does not burn the token", async () => {
    const { email } = await makeUser("short");
    await forgotPOST(forgotRequest(email));
    const raw = (await tokenFromMail(email))!;

    const res = await resetPasswordAction(raw, {}, form("short"));
    expect(res.error).toMatch(/at least \d+ characters/);
    const [row] = await db
      .select()
      .from(passwordResetTokens)
      .where(eq(passwordResetTokens.tokenHash, sha256Hex(raw)));
    expect(row.usedAt).toBeNull(); // still live — the visitor can try again

    expect(await expectRedirect(() => resetPasswordAction(raw, {}, form(NEW_PASSWORD)))).toBe(
      "/login?reset=1",
    );
  });
});
