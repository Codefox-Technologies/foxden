import { and, asc, count, desc, eq, gt, inArray, sql } from "drizzle-orm";
import { writeAudit } from "@/lib/audit/write";
import { env } from "@/lib/config/env";
import { db, type DbOrTx } from "@/lib/db/client";
import { auditEvents, deliveries, deliveryAttempts, destinations, forms, responses, users } from "@/lib/db/schema";
import { renderDigestEmail, renderOwnerDigestEmail } from "@/lib/email/templates";
import { MAIL_OFF, mailConfigured, sendMail } from "@/lib/email/transport";
import { newId } from "@/lib/ids";
import { enqueueChainOnBoot, enqueueNextRun } from "@/lib/jobs/service";
import { notifyForm } from "@/lib/notifications/service";
import { INSTANCE_DRAFTS_TOTAL_BYTES, unsubmittedUploadBytes } from "@/lib/uploads/quotas";
import { orgName } from "@/lib/config/org";

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
/** Responses a digest lists by link; it counts them all, and the rest are one link to the form's responses. */
const DIGEST_LISTED = 200;
/** Delivery rows written per statement, well inside Postgres' parameter limit. */
const WRITE_CHUNK = 1000;
/** Hourly tries before a digest's deliveries are given up on: the tries an immediate delivery gets. */
const DIGEST_ATTEMPTS = 8;

export async function enqueueDigestsOnBoot(
  dbx: DbOrTx = db,
  now = new Date(),
): Promise<void> {
  await enqueueChainOnBoot(dbx, "digest.sweep", `digest.sweep:boot:${now.toISOString().slice(0, 10)}`);
}

type OpenDelivery = { id: string; attempts: number; responseId: string; submittedAt: Date | null };

function idChunks(rows: Array<{ id: string }>): string[][] {
  const ids = rows.map((r) => r.id);
  return Array.from({ length: Math.ceil(ids.length / WRITE_CHUNK) }, (_, i) => ids.slice(i * WRITE_CHUNK, (i + 1) * WRITE_CHUNK));
}

/** One attempt on every delivery of a digest, and the state it leaves them in. */
async function recordAttempt(
  tx: DbOrTx,
  rows: OpenDelivery[],
  now: Date,
  outcome: { status: "delivered" | "cancelled" | "failed" | "dead"; statusCode?: number; error?: string },
): Promise<void> {
  const { status, statusCode, error } = outcome;
  for (const ids of idChunks(rows)) {
    await tx.insert(deliveryAttempts).values(ids.map((deliveryId) => ({ id: newId("att"), deliveryId, at: now, statusCode, error })));
    await tx
      .update(deliveries)
      .set({ status, attempts: sql`${deliveries.attempts} + 1`, lastStatusCode: statusCode, lastError: error ?? null, updatedAt: now })
      .where(inArray(deliveries.id, ids));
  }
}

/** A digest the mail service did not take: the attempt on each delivery, and the end of those out of tries. */
async function recordFailedDigest(dest: typeof destinations.$inferSelect, open: OpenDelivery[], now: Date, error: string): Promise<void> {
  const dead = open.filter((r) => r.attempts + 1 >= DIGEST_ATTEMPTS);
  await db.transaction(async (tx) => {
    await recordAttempt(tx, open.filter((r) => r.attempts + 1 < DIGEST_ATTEMPTS), now, { status: "failed", error });
    await recordAttempt(tx, dead, now, { status: "dead", error });
    await tx.update(destinations).set({ consecutiveFailures: sql`${destinations.consecutiveFailures} + 1` }).where(eq(destinations.id, dest.id));
    for (const r of dead) {
      await writeAudit(tx, { actor: { type: "system" }, action: "delivery.dead", targetType: "delivery", targetId: r.id, meta: { destinationId: dest.id, event: "response.submitted" } });
    }
  });
  for (const r of dead) await notifyForm(db, { event: "delivery.failed", formId: dest.formId, responseId: r.responseId, detail: dest.type });
}

/**
 * The owner digest's audit is written once any admin took the mail, so an address that refuses does not bring the
 * others the same digest every hour.
 * Both digests use `sendMail` directly, never the respondent daily ceiling. The next run is enqueued before the sweep
 * starts, so a failing run cannot end the chain.
 */
export async function runDigestSweep(
  jobId: string,
  now = new Date(),
  opts: { quotaBytesTotal?: number } = {},
): Promise<{ digests: number; ownerDigests: number }> {
  await enqueueNextRun(db, "digest.sweep", jobId, new Date(now.getTime() + HOUR_MS));
  let digests = 0;
  const dests = await db
    .select()
    .from(destinations)
    .where(and(
      eq(destinations.enabled, true),
      eq(destinations.type, "email_notify"),
      inArray(destinations.frequency, ["hourly", "daily"]),
    ));
  for (const dest of dests) {
    const config = dest.config;
    if (config.type !== "email_notify") continue; // malformed row — type column and config disagree
    const windowMs = dest.frequency === "hourly" ? HOUR_MS : DAY_MS;
    if (dest.lastDigestAt !== null && dest.lastDigestAt.getTime() > now.getTime() - windowMs) continue;

    const rows = await db
      .select({ id: deliveries.id, attempts: deliveries.attempts, responseId: responses.id, submittedAt: responses.submittedAt, deletedAt: responses.deletedAt })
      .from(deliveries)
      .innerJoin(responses, eq(responses.id, deliveries.responseId))
      .where(and(eq(deliveries.destinationId, dest.id), inArray(deliveries.status, ["pending", "failed"])))
      .orderBy(asc(deliveries.createdAt));
    // §10: a tombstoned response leaves every destination's view — its
    // delivery cancels terminally (no attempt row), never folds.
    const deleted = rows.filter((r) => r.deletedAt !== null);
    if (deleted.length > 0) {
      for (const ids of idChunks(deleted)) {
        await db.update(deliveries).set({ status: "cancelled", lastError: "response deleted", updatedAt: now }).where(inArray(deliveries.id, ids));
      }
    }
    const open = rows.filter((r) => r.deletedAt === null);
    if (open.length === 0) continue;
    if (!mailConfigured()) {
      // No mail service is set up: nothing would leave, so each delivery
      // records why and cancels (Replay sends it once mail is set up),
      // rather than folding to a 250 nobody returned.
      await db.transaction(async (tx) => {
        await recordAttempt(tx, open, now, { status: "cancelled", error: MAIL_OFF });
        await tx.update(destinations).set({ lastDigestAt: now }).where(eq(destinations.id, dest.id));
      });
      continue;
    }

    const [form] = await db.select({ name: forms.name }).from(forms).where(eq(forms.id, dest.formId)).limit(1);
    const mail = renderDigestEmail({
      formName: form.name,
      orgName: orgName(),
      count: open.length,
      responsesUrl: `${env().BASE_URL}/forms/${dest.formId}/responses`,
      rows: open.slice(0, DIGEST_LISTED).map((r) => ({
        responseId: r.responseId,
        submittedAt: r.submittedAt,
        deepLink: `${env().BASE_URL}/forms/${dest.formId}/responses/${r.responseId}`,
      })),
    });
    try {
      // Operator email (ruling 9): straight through the transport, never the
      // respondent daily ceiling.
      await sendMail({ to: config.to.join(", "), subject: mail.subject, html: mail.html, text: mail.text, emailType: "notify_digest" });
    } catch (err) {
      await recordFailedDigest(dest, open, now, (err as Error).message.slice(0, 1000));
      continue; // ruling 8: the next hour tries again
    }
    await db.transaction(async (tx) => {
      await recordAttempt(tx, open, now, { status: "delivered", statusCode: 250 });
      await tx.update(destinations).set({ lastDigestAt: now, consecutiveFailures: 0 }).where(eq(destinations.id, dest.id));
    });
    digests += 1;
  }

  // Owner daily digest — the newest gate audit younger than 24h means
  // today's already went out (ruling 8).
  let ownerDigests = 0;
  const [gate] = await db
    .select({ at: auditEvents.at })
    .from(auditEvents)
    .where(eq(auditEvents.action, "system.owner_digest"))
    .orderBy(desc(auditEvents.at))
    .limit(1);
  if (!gate || gate.at.getTime() <= now.getTime() - DAY_MS) {
    const cutoff = new Date(now.getTime() - DAY_MS);
    const dead = await db
      .select({ formName: forms.name, type: destinations.type, count: count() })
      .from(deliveries)
      .innerJoin(destinations, eq(destinations.id, deliveries.destinationId))
      .innerJoin(forms, eq(forms.id, destinations.formId))
      .where(and(eq(deliveries.status, "dead"), gt(deliveries.updatedAt, cutoff)))
      .groupBy(destinations.id, forms.name, destinations.type);
    const [deleteRow] = await db
      .select({ n: count() })
      .from(auditEvents)
      .where(and(eq(auditEvents.action, "response.delete"), gt(auditEvents.at, cutoff)));
    const deletes = Number(deleteRow?.n ?? 0);
    const [ceilingRow] = await db
      .select({ id: auditEvents.id })
      .from(auditEvents)
      .where(and(eq(auditEvents.action, "system.email_ceiling"), gt(auditEvents.at, cutoff)))
      .limit(1);
    const ceiling = ceilingRow !== undefined;
    const softRows = await db
      .select({ formId: auditEvents.targetId })
      .from(auditEvents)
      .where(and(eq(auditEvents.action, "form.soft_limit"), gt(auditEvents.at, cutoff)));
    const softIds = [...new Set(softRows.map((r) => r.formId).filter((x): x is string => x !== null))];
    const softLimits = softIds.length > 0
      ? (await db.select({ name: forms.name }).from(forms).where(inArray(forms.id, softIds))).map((f) => f.name)
      : [];
    // §10: warn at 80% of the instance draft-upload ceiling (injectable
    // total — the constant is not per-instance).
    const quotaBytesTotal = opts.quotaBytesTotal ?? INSTANCE_DRAFTS_TOTAL_BYTES;
    const pct = Math.round(((await unsubmittedUploadBytes(db)) / quotaBytesTotal) * 100);
    const quotaPct = pct >= 80 ? pct : null;
    const deadTotal = dead.reduce((s, d) => s + Number(d.count), 0);

    // With no mail service set up nothing would reach the admins, so no gate
    // audit claims it went out; the hourly re-check sends once mail is set up.
    if (mailConfigured() && (deadTotal > 0 || deletes > 0 || ceiling || softLimits.length > 0 || quotaPct !== null)) {
      const mail = renderOwnerDigestEmail({
        orgName: orgName(),
        baseUrl: env().BASE_URL,
        dead: dead.map((d) => ({ formName: d.formName, type: d.type, count: Number(d.count) })),
        deletes,
        ceiling,
        softLimits,
        quotaPct,
      });
      const admins = await db.select({ email: users.email }).from(users).where(eq(users.role, "admin"));
      let reached = 0;
      for (const admin of admins) {
        try {
          await sendMail({ to: admin.email, subject: mail.subject, html: mail.html, text: mail.text, emailType: "owner_digest" });
          reached += 1;
        } catch {
          // counted as `failed` below; the next person still gets theirs
        }
      }
      // Nobody reached writes no gate audit: the hourly re-check retries.
      if (reached > 0) {
        await writeAudit(db, {
          actor: { type: "system" },
          action: "system.owner_digest",
          meta: { dead: deadTotal, deletes, softLimits: softLimits.length, ceiling, quotaPct, failed: admins.length - reached },
        });
        ownerDigests = 1;
      }
    }
  }

  if (digests > 0 || ownerDigests > 0) {
    await writeAudit(db, { actor: { type: "system" }, action: "system.digest_sweep", meta: { digests, ownerDigests } });
  }
  return { digests, ownerDigests };
}
