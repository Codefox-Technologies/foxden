import { createHash } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { auditEvents, documents, otpCodes } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { isOtpVerified, issueOtp, OtpLockedError, verifyOtp } from "./otp";

async function makeDoc() {
  const id = newId("doc");
  await db.insert(documents).values({ id, kind: "document", title: "t" });
  return id;
}

/** Unique per test — subjects are signing tokens in production. */
function makeSubject() {
  return `tok_${newId("otp")}`;
}

/** A guaranteed-wrong 6-digit code. */
function wrongCode(code: string) {
  return ((Number(code) + 1) % 1_000_000).toString().padStart(6, "0");
}

function sha256(s: string) {
  return createHash("sha256").update(s).digest("hex");
}

async function eventsOfType(documentId: string, type: string) {
  return db
    .select()
    .from(auditEvents)
    .where(and(eq(auditEvents.documentId, documentId), eq(auditEvents.type, type)));
}

describe("otp", () => {
  it("issue → verify consumes; second verify of the same code is false", async () => {
    const subject = makeSubject();
    const { code } = await issueOtp(db, { subject });
    expect(code).toMatch(/^\d{6}$/);
    expect(await verifyOtp(db, { subject, code })).toBe(true);
    expect(await verifyOtp(db, { subject, code })).toBe(false);
    const [row] = await db.select().from(otpCodes).where(eq(otpCodes.subject, subject));
    expect(row.consumedAt).not.toBeNull();
    expect(row.attemptCount).toBe(0); // replay of a consumed code never touches the budget
  });

  it("5 wrong codes lock the subject; 6th issue refused; exactly one aggregated otp_failed", async () => {
    const doc = await makeDoc();
    const subject = makeSubject();
    const { code } = await issueOtp(db, { subject, documentId: doc });
    for (let i = 0; i < 5; i++) {
      expect(await verifyOtp(db, { subject, code: wrongCode(code), documentId: doc })).toBe(false);
    }
    const err = await issueOtp(db, { subject, documentId: doc }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(OtpLockedError);
    expect((err as OtpLockedError).lockedUntil).toBeInstanceOf(Date);
    expect((err as OtpLockedError).lockedUntil.getTime()).toBeGreaterThan(Date.now());
    // even the correct code is dead while locked
    expect(await verifyOtp(db, { subject, code, documentId: doc })).toBe(false);
    // one aggregated evidence event, not five
    const failed = await eventsOfType(doc, "otp_failed");
    expect(failed).toHaveLength(1);
    expect(failed[0].payload).toEqual({ subject, attempts: 5 });
  });

  it("re-issue after 4 failures inherits the attempt count; one more failure locks", async () => {
    const doc = await makeDoc();
    const subject = makeSubject();
    const { code } = await issueOtp(db, { subject, documentId: doc });
    for (let i = 0; i < 4; i++) {
      expect(await verifyOtp(db, { subject, code: wrongCode(code), documentId: doc })).toBe(false);
    }
    const { code: code2 } = await issueOtp(db, { subject, documentId: doc }); // not locked yet
    const [live] = await db
      .select()
      .from(otpCodes)
      .where(and(eq(otpCodes.subject, subject), isNull(otpCodes.consumedAt)));
    expect(live.attemptCount).toBe(4); // re-request never buys a fresh failure budget
    expect(await verifyOtp(db, { subject, code: wrongCode(code2), documentId: doc })).toBe(false);
    await expect(issueOtp(db, { subject, documentId: doc })).rejects.toThrow(OtpLockedError);
    const failed = await eventsOfType(doc, "otp_failed");
    expect(failed).toHaveLength(1);
    expect(failed[0].payload).toEqual({ subject, attempts: 5 });
  });

  it("expired code: verify is false, does not consume, does not touch the budget", async () => {
    const subject = makeSubject();
    const { code } = await issueOtp(db, { subject });
    await db
      .update(otpCodes)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(otpCodes.subject, subject));
    expect(await verifyOtp(db, { subject, code })).toBe(false);
    const [row] = await db.select().from(otpCodes).where(eq(otpCodes.subject, subject));
    expect(row.consumedAt).toBeNull();
    expect(row.attemptCount).toBe(0);
    expect(await isOtpVerified(db, subject)).toBe(false);
  });

  it("isOtpVerified: false for fresh subject, true after success, false beyond 24h", async () => {
    const subject = makeSubject();
    expect(await isOtpVerified(db, subject)).toBe(false);
    const { code } = await issueOtp(db, { subject });
    expect(await verifyOtp(db, { subject, code })).toBe(true);
    expect(await isOtpVerified(db, subject)).toBe(true);
    await db
      .update(otpCodes)
      .set({ consumedAt: new Date(Date.now() - 25 * 60 * 60 * 1000) })
      .where(eq(otpCodes.subject, subject));
    expect(await isOtpVerified(db, subject)).toBe(false);
  });

  it("re-issue supersedes: exactly one row remains and the old code is dead", async () => {
    const subject = makeSubject();
    const { code: code1 } = await issueOtp(db, { subject });
    const { code: code2 } = await issueOtp(db, { subject });
    const rows = await db.select().from(otpCodes).where(eq(otpCodes.subject, subject));
    expect(rows).toHaveLength(1);
    expect(rows[0].codeHash).toBe(sha256(code2)); // sha256 hex stored, old hash gone
    if (code1 !== code2) {
      // 1-in-1e6 collision guard: the dead-code assertion only means something when they differ
      expect(await verifyOtp(db, { subject, code: code1 })).toBe(false);
    }
    expect(await verifyOtp(db, { subject, code: code2 })).toBe(true);
  });

  it("evidence wired only through documentId: requested and verified events land on the chain", async () => {
    const doc = await makeDoc();
    const subject = makeSubject();
    const { code } = await issueOtp(db, { subject, documentId: doc });
    expect(await verifyOtp(db, { subject, code, documentId: doc })).toBe(true);
    const requested = await eventsOfType(doc, "otp_requested");
    const verified = await eventsOfType(doc, "otp_verified");
    expect(requested).toHaveLength(1);
    expect(requested[0].payload).toEqual({ subject });
    expect(verified).toHaveLength(1);
    expect(verified[0].payload).toEqual({ subject });
  });
});
