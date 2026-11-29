import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { bootstrapAdmin } from "@/lib/auth/bootstrap";
import { confirmPassword, reauthFresh, stampReauth } from "@/lib/auth/reauth";
import { createSession } from "@/lib/auth/session";
import { sha256Hex } from "@codefox/shared/auth/tokens.ts";
import { decryptSecret } from "@/lib/crypto/secretbox";
import { db } from "@/lib/db/client";
import { auditEvents, pairings, sessions, users } from "@/lib/db/schema";
import { resetDb } from "@/lib/test/db";
import { clearPairing, getPairing, markPairingOk, setPairing } from "./pairing";

const PASSWORD = "correct-horse-battery";
// TEST-NET-3 literals: publicly routable per the outbound guard, no DNS.
const BASE_URL = "http://203.0.113.9/";
const SECRET = "fennec_secret_0123456789";

async function seedAdminSession() {
  const user = await bootstrapAdmin(db, {
    email: "admin@codefox.ai",
    name: "Pampas Admin",
    password: PASSWORD,
  });
  const { token } = await createSession(db, user.id, {});
  return { user, sessionId: sha256Hex(token) };
}

async function sessionRow(sessionId: string) {
  const [row] = await db.select().from(sessions).where(eq(sessions.id, sessionId));
  return row;
}

async function freshActor() {
  const { user, sessionId } = await seedAdminSession();
  await confirmPassword(user.id, sessionId, PASSWORD);
  return { userId: user.id, session: await sessionRow(sessionId) };
}

beforeEach(async () => {
  await resetDb();
});

describe("admin step-up re-auth", () => {
  it("setPairing without a fresh reauth_at is refused and writes no row", async () => {
    const { user, sessionId } = await seedAdminSession();
    const result = await setPairing(
      { userId: user.id, session: await sessionRow(sessionId) },
      { kind: "fennec", baseUrl: BASE_URL, secret: SECRET },
    );
    expect(result).toEqual({ error: "reauth_required" });
    expect(await db.select().from(pairings)).toHaveLength(0);
  });

  it("confirmPassword stamps reauth_at and setPairing then succeeds", async () => {
    const { user, sessionId } = await seedAdminSession();
    expect((await sessionRow(sessionId)).reauthAt).toBeNull();

    expect(await confirmPassword(user.id, sessionId, PASSWORD)).toBe(true);
    const session = await sessionRow(sessionId);
    expect(session.reauthAt).toBeInstanceOf(Date);

    const result = await setPairing(
      { userId: user.id, session },
      { kind: "fennec", baseUrl: BASE_URL, secret: SECRET },
    );
    expect(result).toEqual({ ok: true });

    const pairing = await getPairing("fennec");
    expect(pairing).not.toBeNull();
    expect(pairing!.baseUrl).toBe(BASE_URL);
    expect(pairing!.pairedBy).toBe(user.id);
    expect(pairing!.lastOkAt).toBeNull();
    expect(decryptSecret(pairing!.secretEnc)).toBe(SECRET);

    const audits = await db
      .select()
      .from(auditEvents)
      .where(eq(auditEvents.action, "pairing.set"));
    expect(audits).toHaveLength(1);
    // Meta carries the kind and NOTHING else — never the URL or the secret.
    expect(audits[0].meta).toEqual({ kind: "fennec" });
    expect(audits[0].actorId).toBe(user.id);
  });

  it("confirmPassword with the wrong password returns false and leaves reauth_at unchanged", async () => {
    const { user, sessionId } = await seedAdminSession();
    expect(await confirmPassword(user.id, sessionId, "wrong-password-entirely")).toBe(false);
    expect((await sessionRow(sessionId)).reauthAt).toBeNull();
  });

  it("reauthFresh is false 11 minutes after the stamp", async () => {
    const stampedAt = new Date("2026-08-23T12:00:00Z");
    expect(reauthFresh({ reauthAt: stampedAt }, new Date("2026-08-23T12:09:00Z"))).toBe(true);
    expect(reauthFresh({ reauthAt: stampedAt }, new Date("2026-08-23T12:11:00Z"))).toBe(false);
    expect(reauthFresh({ reauthAt: null })).toBe(false);
  });

  it("an admin with no password (signed in through Codefox) cannot pass the password step-up; the Codefox one's stamp lets them pair", async () => {
    const { user, sessionId } = await seedAdminSession();
    await db.update(users).set({ passwordHash: null }).where(eq(users.id, user.id));
    // The bug this closes: no password to type, so the password door is no way through for them.
    expect(await confirmPassword(user.id, sessionId, "")).toBe(false);
    expect(await confirmPassword(user.id, sessionId, PASSWORD)).toBe(false);
    // What the kit's onStepUp runs once verifyCodefoxStepUp has accepted a fresh sign-in at Admin.
    await stampReauth(sessionId);
    const result = await setPairing(
      { userId: user.id, session: await sessionRow(sessionId) },
      { kind: "fennec", baseUrl: BASE_URL, secret: SECRET },
    );
    expect(result).toEqual({ ok: true });
  });
});

describe("fennec pairing", () => {
  it("a second setPairing upserts — still one row", async () => {
    const actor = await freshActor();
    expect(await setPairing(actor, { kind: "fennec", baseUrl: BASE_URL, secret: SECRET })).toEqual({ ok: true });
    expect(
      await setPairing(actor, { kind: "fennec", baseUrl: "http://203.0.113.10/", secret: "another_secret_9876543210" }),
    ).toEqual({ ok: true });

    const rows = await db.select().from(pairings);
    expect(rows).toHaveLength(1);
    expect(rows[0].baseUrl).toBe("http://203.0.113.10/");
    expect(decryptSecret(rows[0].secretEnc)).toBe("another_secret_9876543210");
  });

  it("a private base URL is refused with webhook_url_blocked", async () => {
    const actor = await freshActor();
    const result = await setPairing(actor, { kind: "fennec", baseUrl: "http://10.0.0.1/", secret: SECRET });
    expect(result).toEqual({ error: "webhook_url_blocked" });
    expect(await db.select().from(pairings)).toHaveLength(0);
  });

  it("a secret under 16 characters is refused as invalid", async () => {
    const actor = await freshActor();
    const result = await setPairing(actor, { kind: "fennec", baseUrl: BASE_URL, secret: "shortsec" });
    expect(result).toEqual({ error: "invalid" });
    expect(await db.select().from(pairings)).toHaveLength(0);
  });

  it("clearPairing deletes the row and audits pairing.clear", async () => {
    const actor = await freshActor();
    await setPairing(actor, { kind: "fennec", baseUrl: BASE_URL, secret: SECRET });

    expect(await clearPairing(actor, "fennec")).toEqual({ ok: true });
    expect(await getPairing("fennec")).toBeNull();

    const audits = await db
      .select()
      .from(auditEvents)
      .where(eq(auditEvents.action, "pairing.clear"));
    expect(audits).toHaveLength(1);
    expect(audits[0].meta).toEqual({ kind: "fennec" });
  });

  it("clearPairing requires a fresh reauth", async () => {
    const actor = await freshActor();
    await setPairing(actor, { kind: "fennec", baseUrl: BASE_URL, secret: SECRET });

    const stale = { ...actor, session: { ...actor.session, reauthAt: null } };
    expect(await clearPairing(stale, "fennec")).toEqual({ error: "reauth_required" });
    expect(await getPairing("fennec")).not.toBeNull();
  });

  it("markPairingOk stamps last_ok_at", async () => {
    const actor = await freshActor();
    await setPairing(actor, { kind: "fennec", baseUrl: BASE_URL, secret: SECRET });

    const now = new Date("2026-08-23T15:00:00Z");
    await markPairingOk("fennec", now);
    expect((await getPairing("fennec"))!.lastOkAt).toEqual(now);
  });
});
