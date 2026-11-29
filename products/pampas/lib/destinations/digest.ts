import { and, asc, count, desc, eq, gt, inArray } from "drizzle-orm";
import { writeAudit } from "@/lib/audit/write";
import { env } from "@/lib/config/env";
import { db, type DbOrTx } from "@/lib/db/client";
import { auditEvents, deliveries, deliveryAttempts, destinations, forms, responses, users } from "@/lib/db/schema";
import { renderDigestEmail, renderOwnerDigestEmail } from "@/lib/email/templates";
import { MAIL_OFF, mailConfigured, sendMail } from "@/lib/email/transport";
import { newId } from "@/lib/ids";
import { enqueueChainOnBoot, enqueueNextRun } from "@/lib/jobs/service";
import { INSTANCE_DRAFTS_TOTAL_BYTES, unsubmittedUploadBytes } from "@/lib/uploads/quotas";
import { orgName } from "@/lib/config/org";

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
/** Row cap per destination per run — the hourly cadence absorbs any backlog. */
export const DIGEST_BATCH = 200;

/**
 * Boot-enqueue guard (the `reminder.sweep` pattern): one live digest
 * chain at a time; the daily boot key dedupes racing boots while still
 * letting a fresh boot recover from a dead prior-day job.
 */
export async function enqueueDigestsOnBoot(
  dbx: DbOrTx = db,
  now = new Date(),
): Promise<void> {
  await enqueueChainOnBoot(dbx, "digest.sweep", `digest.sweep:boot:${now.toISOString().slice(0, 10)}`);
}

/**
 * Hourly digest sweep (§8, rulings 8/9). Two jobs in one pass:
 *
 * Destination fold — enabled hourly/daily `email_notify` destinations
 * whose window has elapsed (`last_digest_at IS NULL OR <= now - window`)
 * get their open deliveries (`pending` AND `failed` — Task 4 creates them
 * jobless) folded into ONE digest email; on success each folds to
 * `delivered` with a `{ statusCode: 250 }` attempt row and the destination
 * stamps `last_digest_at`, all in one transaction. Tombstoned responses'
 * deliveries cancel instead (§10 — the tombstone removes the response from
 * every destination's view). A failed send leaves everything untouched for
 * the next hour's retry.
 *
 * Owner daily digest — gated on the newest `system.owner_digest` audit
 * being older than 24h; gathers the last day's dead deliveries,
 * respondent deletions, ceiling hit, soft-limit trips, and the §10 upload
 * quota (>= 80% of `quotaBytesTotal`, injectable for tests). ANY signal
 * sends one mail to every admin user and writes the gate audit with
 * scalar counts; no signal writes nothing (the gate re-checks hourly).
 *
 * Both ride `sendMail` directly (operator email, ruling 9) — never the
 * respondent daily ceiling. The +1h successor is enqueued before the
 * sweep starts, so a failing run cannot end the chain.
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
      .orderBy(asc(deliveries.createdAt))
      .limit(DIGEST_BATCH);
    // §10: a tombstoned response leaves every destination's view — its
    // delivery cancels terminally (no attempt row), never folds.
    const deleted = rows.filter((r) => r.deletedAt !== null);
    if (deleted.length > 0) {
      await db
        .update(deliveries)
        .set({ status: "cancelled", lastError: "response deleted", updatedAt: now })
        .where(inArray(deliveries.id, deleted.map((r) => r.id)));
    }
    const open = rows.filter((r) => r.deletedAt === null);
    if (open.length === 0) continue;
    if (!mailConfigured()) {
      // No mail service is set up: nothing would leave, so each delivery
      // records why and cancels (Replay sends it once mail is set up),
      // rather than folding to a 250 nobody returned.
      await db.transaction(async (tx) => {
        for (const r of open) {
          await tx.insert(deliveryAttempts).values({ id: newId("att"), deliveryId: r.id, at: now, error: MAIL_OFF });
          await tx
            .update(deliveries)
            .set({ status: "cancelled", attempts: r.attempts + 1, lastError: MAIL_OFF, updatedAt: now })
            .where(eq(deliveries.id, r.id));
        }
        await tx.update(destinations).set({ lastDigestAt: now }).where(eq(destinations.id, dest.id));
      });
      continue;
    }

    const [form] = await db.select({ name: forms.name }).from(forms).where(eq(forms.id, dest.formId)).limit(1);
    const mail = renderDigestEmail({
      formName: form.name,
      orgName: orgName(),
      count: open.length,
      rows: open.map((r) => ({
        responseId: r.responseId,
        submittedAt: r.submittedAt,
        deepLink: `${env().BASE_URL}/forms/${dest.formId}/responses/${r.responseId}`,
      })),
    });
    try {
      // Operator email (ruling 9): straight through the transport, never the
      // respondent daily ceiling.
      await sendMail({ to: config.to.join(", "), subject: mail.subject, html: mail.html, text: mail.text, emailType: "notify_digest" });
    } catch {
      continue; // ruling 8: a failed send leaves everything for the next hour
    }
    await db.transaction(async (tx) => {
      for (const r of open) {
        await tx.insert(deliveryAttempts).values({ id: newId("att"), deliveryId: r.id, at: now, statusCode: 250 });
        await tx
          .update(deliveries)
          .set({ status: "delivered", attempts: r.attempts + 1, lastStatusCode: 250, lastError: null, updatedAt: now })
          .where(eq(deliveries.id, r.id));
      }
      await tx.update(destinations).set({ lastDigestAt: now }).where(eq(destinations.id, dest.id));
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
      try {
        for (const admin of admins) {
          await sendMail({ to: admin.email, subject: mail.subject, html: mail.html, text: mail.text, emailType: "owner_digest" });
        }
        await writeAudit(db, {
          actor: { type: "system" },
          action: "system.owner_digest",
          meta: { dead: deadTotal, deletes, softLimits: softLimits.length, ceiling, quotaPct },
        });
        ownerDigests = 1;
      } catch {
        // a failed send writes no gate audit — the hourly re-check retries
      }
    }
  }

  if (digests > 0 || ownerDigests > 0) {
    await writeAudit(db, { actor: { type: "system" }, action: "system.digest_sweep", meta: { digests, ownerDigests } });
  }
  return { digests, ownerDigests };
}
