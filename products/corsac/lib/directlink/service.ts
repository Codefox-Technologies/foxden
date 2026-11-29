import { createHash, randomBytes } from "node:crypto";
import { and, eq, gt, isNotNull, isNull, lt, notExists, or, sql } from "drizzle-orm";
import { appendEvent } from "@/lib/audit/log";
import { NotFoundError } from "@/lib/ceremony/errors";
import { env } from "@/lib/config/env";
import { db, type Db, type DbOrTx } from "@/lib/db/client";
import { apiIdempotency, documents, fields, otpCodes, recipients, users } from "@/lib/db/schema";
import { InvalidStateError, voidDocument } from "@/lib/documents/service";
import { instantiate } from "@/lib/documents/templates";
import { codeEmail, directLinkOpenedNotice } from "@/lib/email/templates";
import { newId } from "@/lib/ids";
import { registerHandler } from "@/lib/jobs/handlers";
import { enqueueJob } from "@/lib/jobs/service";
import { issueOtp, OTP_TTL_MS, verifyOtp } from "@/lib/otp";
import { rateLimit } from "@codefox/shared/http/rate-limit";
import { RateLimitedError } from "@/lib/rate-limit";
import { playgroundOn } from "@/lib/playground";

/**
 * Direct links (spec §8): a public template slug where anyone can start a
 * signing ceremony — but a document is created ONLY after the visitor
 * proves mailbox control with an emailed code (create-at-open; bots create
 * nothing). Pre-creation there is no document and therefore no audit
 * chain: the OTP request/failure/lockout leaves no evidence by necessity —
 * the chain opens at verified create with `created` + `otp_verified`.
 */

export type TemplateRow = typeof documents.$inferSelect;

const ABANDON_REASON = "Abandoned: no activity within 48 hours";
const REAP_AGE_MS = 48 * 3600e3;
const HOUR_MS = 3600e3;
/** api_idempotency GC horizon — the intended replay window (norm ~24 h). */
const IDEMPOTENCY_GC_MS = 24 * 3600e3;

/** Pre-creation OTP subject — no document exists to key on yet. */
const dlSubject = (slug: string, email: string): string => `dl:${slug}:${email.toLowerCase()}`;

/** Live template behind a slug: kind template, slug match, not deleted. */
export async function resolveSlug(dbx: DbOrTx, slug: string): Promise<TemplateRow | null> {
  // The playground serves no direct link, even one minted before the mode was on.
  if (playgroundOn()) return null;
  const [row] = await dbx
    .select()
    .from(documents)
    .where(
      and(
        eq(documents.directLinkSlug, slug),
        eq(documents.kind, "template"),
        isNull(documents.deletedAt),
      ),
    )
    .limit(1);
  return row ?? null;
}

/**
 * Identity-capture step: rate-limited (per-IP 10/10min, per-slug 30/10min),
 * then a 6-digit code is issued for `dl:${slug}:${email}` and emailed.
 * Throws NotFoundError (dead slug), RateLimitedError, or OtpLockedError
 * (issueOtp refuses while the subject is locked out).
 */
export async function requestDirectLinkCode(
  dbx: Db,
  slug: string,
  args: { name: string; email: string; ip?: string },
): Promise<void> {
  // Limits before any DB work — the public surface's first line of defense.
  if (!rateLimit("dl-request-ip", args.ip ?? "unknown", { max: 10, windowMs: 10 * 60_000 }))
    throw new RateLimitedError("Too many code requests. Try again later");
  if (!rateLimit("dl-request-slug", slug, { max: 30, windowMs: 10 * 60_000 }))
    throw new RateLimitedError("Too many code requests for this link. Try again later");
  await dbx.transaction(async (tx) => {
    const template = await resolveSlug(tx, slug);
    if (!template) throw new NotFoundError("Unknown direct link");
    // No documentId: pre-creation OTP traffic is un-audited by necessity.
    const { code } = await issueOtp(tx, { subject: dlSubject(slug, args.email) });
    const ttlMin = Math.round(OTP_TTL_MS / 60_000);
    const mail = codeEmail({ to: args.email, code, minutes: ttlMin });
    await enqueueJob(tx, "email.send", { ...mail });
  });
}

/**
 * OTP verify + create-at-open, ONE transaction. Wrong code → {verified:false}
 * with NOTHING created (the commit still records the attempt count). Right
 * code → instantiate bound to the proven identity (distribution
 * 'direct_link', authMethod 'email_link_otp'), pending immediately (both
 * sentAt columns, but NO `sent` event — nothing was sent), `otp_verified`
 * keyed on the NEW signing token, a consumed otp_codes row under that token
 * (the bridge: the ceremony's requireOtpSatisfied sees mailbox control as
 * already proven — no second code), and an owner notice.
 */
export async function verifyAndCreate(
  dbx: Db,
  slug: string,
  args: { name: string; email: string; code: string; ip?: string; userAgent?: string },
): Promise<{ signingUrl: string } | { verified: false }> {
  return dbx.transaction(async (tx) => {
    const template = await resolveSlug(tx, slug);
    if (!template) throw new NotFoundError("Unknown direct link");
    const ok = await verifyOtp(tx, { subject: dlSubject(slug, args.email), code: args.code });
    if (!ok) return { verified: false as const };

    const placeholders = await tx
      .select()
      .from(recipients)
      .where(eq(recipients.documentId, template.id));
    const signerRoles = placeholders.filter((p) => p.role === "signer");
    if (placeholders.some((p) => p.role === "approver" || p.role === "viewer"))
      throw new InvalidStateError(
        `direct links support signer and cc roles only; template ${template.id} has an approver or viewer`,
      );
    // The mint route enforces one signer role, but templates stay editable —
    // re-check at open so a mutated template fails loudly, creating nothing.
    if (signerRoles.length !== 1)
      throw new InvalidStateError(
        `direct links require exactly one signer role; template ${template.id} has ${signerRoles.length}`,
      );
    // The signer role binds to the OTP-proven identity; CC placeholders keep
    // their template contacts.
    const bindings = placeholders.map((p) =>
      p.role === "signer"
        ? {
            roleName: p.roleName ?? "",
            name: args.name,
            email: args.email,
            authMethod: "email_link_otp" as const,
          }
        : { roleName: p.roleName ?? "", name: p.name, email: p.email },
    );
    const { id } = await instantiate(tx, template.id, {
      ownerId: template.ownerId,
      distribution: "direct_link",
      bindings,
    });

    // §8: no draft phase — pending immediately. No `sent` event: the chain
    // records what happened, and nothing was sent.
    const now = new Date();
    await tx.update(documents).set({ sentAt: now }).where(eq(documents.id, id));
    const createdRcps = await tx.select().from(recipients).where(eq(recipients.documentId, id));
    const signer = createdRcps.find((r) => r.role === "signer")!;
    await tx.update(recipients).set({ sentAt: now }).where(eq(recipients.id, signer.id));
    const token = signer.signingToken!;

    // Subject = the SIGNING token — the §7 certificate's otp mapping keys on it.
    await appendEvent(tx, {
      documentId: id,
      type: "otp_verified",
      payload: { subject: token },
      actor: { name: args.name, email: args.email, ip: args.ip, userAgent: args.userAgent },
    });
    // The consumed-OTP bridge: isOtpVerified counts consumed-within-24h rows
    // (no expiry check on consumed rows), so this satisfies the ceremony
    // without a second code. The hash is a random discard — matches no code.
    await tx.insert(otpCodes).values({
      id: newId("otp"),
      subject: token,
      codeHash: createHash("sha256").update(randomBytes(32)).digest("hex"),
      consumedAt: now,
      expiresAt: now,
    });

    if (template.ownerId) {
      const [owner] = await tx
        .select({ email: users.email })
        .from(users)
        .where(eq(users.id, template.ownerId))
        .limit(1);
      if (owner) {
        await enqueueJob(tx, "email.send", {
          ...directLinkOpenedNotice({
            doc: { id, title: template.title },
            to: owner.email,
            signerName: args.name,
          }),
        });
      }
    }
    return { signingUrl: `${env().BASE_URL}/sign/${token}` };
  });
}

/** Still-pending direct-link doc, older than 48 h, with zero inserted fields. */
function abandonedConds(now: Date) {
  return and(
    eq(documents.kind, "document"),
    eq(documents.distribution, "direct_link"),
    isNull(documents.deletedAt),
    isNotNull(documents.sentAt),
    isNull(documents.completedAt),
    isNull(documents.declinedAt),
    isNull(documents.voidedAt),
    or(isNull(documents.expiresAt), gt(documents.expiresAt, now)),
    lt(documents.createdAt, new Date(now.getTime() - REAP_AGE_MS)),
    notExists(
      db
        .select({ one: sql`1` })
        .from(fields)
        .where(and(eq(fields.documentId, documents.id), isNotNull(fields.insertedAt))),
    ),
  );
}

/**
 * The directlink.reap sweep body: void (voidDocument — audit `voided`, seal
 * pipeline, void notice to the sentAt signer per the accepted ruling) and
 * tombstone each abandoned doc in one transaction per doc. Returns the count.
 */
export async function reapAbandoned(dbx: Db): Promise<number> {
  const candidates = await dbx
    .select({ id: documents.id })
    .from(documents)
    .where(abandonedConds(new Date()));
  let reaped = 0;
  for (const { id } of candidates) {
    await dbx.transaction(async (tx) => {
      // Re-check under the transaction — a field inserted (or any lifecycle
      // transition) since the sweep query skips the doc.
      const [still] = await tx
        .select({ id: documents.id })
        .from(documents)
        .where(and(eq(documents.id, id), abandonedConds(new Date())));
      if (!still) return;
      await voidDocument(tx, id, { reason: ABANDON_REASON });
      // Tombstone in the SAME transaction: gone from every surface at once.
      await tx.update(documents).set({ deletedAt: new Date() }).where(eq(documents.id, id));
      reaped++;
    });
  }
  return reaped;
}

/**
 * Enqueue the next hourly sweep. The idempotency key is the NEXT hour
 * window, so re-entry (worker restarts, a handler retry) never stacks jobs.
 */
export async function enqueueReapSweep(dbx: DbOrTx, now: Date = new Date()): Promise<void> {
  const nextWindow = Math.floor(now.getTime() / HOUR_MS) + 1;
  await enqueueJob(
    dbx,
    "directlink.reap",
    {},
    { runAt: new Date(now.getTime() + HOUR_MS), idempotencyKey: `directlink.reap:${nextWindow}` },
  );
}

/**
 * Worker registration. The next sweep is enqueued BEFORE reaping: a reap
 * that fails until its job deads must not break the hourly chain, and the
 * idempotency key keeps retries from stacking sweeps.
 */
export function registerDirectLinkHandlers(): void {
  registerHandler("directlink.reap", async () => {
    await enqueueReapSweep(db);
    // Hourly instance housekeeping riding the reap tick: GC api_idempotency
    // rows older than 24 h. Stored 2xx bodies carry recipient PII and must
    // not persist forever, and keys must not replay indefinitely. After GC
    // a reused old key re-executes its handler — that is the intended
    // ~24 h idempotency window, not a bug.
    await db
      .delete(apiIdempotency)
      .where(lt(apiIdempotency.createdAt, new Date(Date.now() - IDEMPOTENCY_GC_MS)));
    await reapAbandoned(db);
  });
}
