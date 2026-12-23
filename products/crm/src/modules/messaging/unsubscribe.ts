import { and, asc, eq, gte, isNull, like } from "drizzle-orm";
import { deriveToken, safeEqual } from "@/common/crypto";
import { env } from "@/config/env";
import type { Db, DbOrTx } from "@/db/client";
import { auditEvents, contacts, keptUnsubscribes } from "@/db/schema";
import { writeAudit } from "@/modules/activities/service";
import { unsubscribeHeaders as oneClickHeaders } from "./layout";

/**
 * Deliberately not expiring, unlike every other signed token here: somebody clicking "unsubscribe" in a
 * year-old email must still be honoured. The only thing it grants is "stop mailing this contact".
 * `deriveToken`'s per-purpose key keeps it from verifying as any other token.
 */

export function unsubscribeToken(contactId: string): string {
  return `${contactId}.${deriveToken(contactId, "unsubscribe")}`;
}

/** Null if it does not verify. */
export function verifyUnsubscribeToken(token: string): string | null {
  const dot = token.indexOf(".");
  if (dot <= 0) return null;
  const contactId = token.slice(0, dot);
  const mac = token.slice(dot + 1);
  return safeEqual(deriveToken(contactId, "unsubscribe"), mac) ? contactId : null;
}

export function unsubscribeUrl(contactId: string): string {
  return `${env().APP_ORIGIN}/api/unsubscribe?t=${encodeURIComponent(unsubscribeToken(contactId))}`;
}

/**
 * The bulk-sender rules need `List-Unsubscribe-Post` too, and it obliges the URL to accept an
 * unauthenticated POST: mail providers send it from their own servers, never from the recipient's session.
 */
export function unsubscribeHeaders(contactId: string): Record<string, string> {
  return oneClickHeaders(unsubscribeUrl(contactId), { oneClick: true });
}

/** A product that asks writes `contact.unsubscribed_by_<id>` instead. */
const UNSUBSCRIBED_ACTION = "contact.unsubscribed";
const EMAIL_ALLOWED_ACTION = "contact.email_allowed";

/** How far an audit row's time (its transaction's start) may stand from the flag's (the app's clock). */
const SLACK_MS = 60_000;

/** One product's ask to stop email to a person, as the audit log keeps it. */
interface AskedStop {
  by: string;
  reason: string | null;
  /** As that product said it. */
  at: string | null;
  /** The address it was for; null on a row written before it was kept. */
  email: string | null;
}

/** Who asked for the stop that stands on a contact, as far as the audit log says. */
export interface EmailStop {
  since: Date;
  /** First or since. */
  link: boolean;
  /**
   * The first product's ask that set the flag. Null: the link did, or nothing on record did (the link used
   * to leave no audit row).
   */
  setBy: AskedStop | null;
  /** Every product's ask since the flag was set. */
  asked: AskedStop[];
  /** When the last of them was recorded. */
  last: Date | null;
}

export async function emailStopOf(tx: DbOrTx, contact: { id: string; emailUnsubscribedAt: Date | null }): Promise<EmailStop | null> {
  const since = contact.emailUnsubscribedAt;
  if (!since) return null;
  const rows = await tx
    .select({ action: auditEvents.action, after: auditEvents.after, createdAt: auditEvents.createdAt })
    .from(auditEvents)
    .where(
      and(
        eq(auditEvents.entityType, "contact"),
        eq(auditEvents.entityId, contact.id),
        like(auditEvents.action, `${UNSUBSCRIBED_ACTION}%`),
        gte(auditEvents.createdAt, new Date(since.getTime() - SLACK_MS)),
      ),
    )
    .orderBy(asc(auditEvents.createdAt), asc(auditEvents.id));
  const text = (v: unknown) => (typeof v === "string" ? v : null);
  const products = rows
    .filter((r) => r.action !== UNSUBSCRIBED_ACTION)
    // One kept from a deleted record is written down later than the flag's own time (`restoreUnsubscribe`).
    .map((r) => ({ on: r.after?.kept === true ? since : r.createdAt, again: r.after?.again === true, ask: { by: text(r.after?.by) ?? "", reason: text(r.after?.reason), at: text(r.after?.at), email: text(r.after?.email) } }));
  const link = rows.some((r) => r.action === UNSUBSCRIBED_ACTION);
  return {
    since,
    link,
    setBy: products.find((p) => !p.again && p.on.getTime() <= since.getTime() + SLACK_MS)?.ask ?? null,
    asked: products.map((p) => p.ask),
    last: rows.at(-1)?.createdAt ?? null,
  };
}

/**
 * A second use keeps the first time. The link gets one audit row per stop, even while a product's ask
 * holds the flag: it is the person's own word, so the product taking its ask back does not lift it.
 */
export async function unsubscribeContact(db: Db, contactId: string): Promise<void> {
  await db.transaction(async (tx) => {
    const [row] = await tx.select({ id: contacts.id, emailUnsubscribedAt: contacts.emailUnsubscribedAt }).from(contacts).where(eq(contacts.id, contactId)).for("update").limit(1);
    if (!row) return;
    if (!row.emailUnsubscribedAt) await tx.update(contacts).set({ emailUnsubscribedAt: new Date() }).where(eq(contacts.id, contactId));
    else if ((await emailStopOf(tx, row))?.link) return;
    await writeAudit(tx, { actorUserId: null, action: UNSUBSCRIBED_ACTION, entityType: "contact", entityId: contactId, after: { by: "link" } });
  });
}

/**
 * For a person who can manage Fennec. `seenAt` is when the page they decided on was drawn: a stop asked
 * for after it is one they have not read, so it stays.
 */
export async function allowContactEmail(db: Db, input: { contactId: string; seenAt: Date; actorUserId: string }): Promise<"allowed" | "clear" | "newer"> {
  return db.transaction(async (tx) => {
    const [row] = await tx.select({ id: contacts.id, emailUnsubscribedAt: contacts.emailUnsubscribedAt }).from(contacts).where(eq(contacts.id, input.contactId)).for("update").limit(1);
    const stop = row ? await emailStopOf(tx, row) : null;
    if (!stop) return "clear";
    if (stop.since > input.seenAt || (stop.last && stop.last > input.seenAt)) return "newer";
    await liftStop(tx, input.contactId, stop, { actorUserId: input.actorUserId, action: EMAIL_ALLOWED_ACTION });
    return "allowed";
  });
}

/** The caller holds the contact's row lock and has decided it may go. */
export async function liftStop(tx: DbOrTx, contactId: string, stop: EmailStop, entry: { actorUserId: string | null; action: string; after?: Record<string, unknown> }): Promise<void> {
  await tx.update(contacts).set({ emailUnsubscribedAt: null }).where(eq(contacts.id, contactId));
  await writeAudit(tx, {
    actorUserId: entry.actorUserId,
    action: entry.action,
    entityType: "contact",
    entityId: contactId,
    before: { unsubscribedAt: stop.since.toISOString(), link: stop.link, by: stop.setBy?.by ?? null, reason: stop.setBy?.reason ?? null },
    after: entry.after ?? null,
  });
}

/** One product's ask on a kept no. `again`: it did not set the flag. `other`: it was for another address the person had. */
export interface KeptAsk {
  by: string;
  reason: string | null;
  at: string | null;
  again?: true;
  other?: true;
}
/** Stands in for an address that was not kept, so it equals none. */
const OTHER_ADDRESS = "another address";

/** Keyed with APP_SECRET, so whoever reads the table cannot try addresses against it or list whom it holds. */
const keptCode = (normalizedEmail: string) => deriveToken(normalizedEmail, "kept-unsubscribe");

/**
 * Call before the person's record is deleted. Their no to email stays as a code of their address, with
 * when, which product asked and why, and nothing else about them. `keepRefusals` does the same for calls.
 * Whoever is added with that address starts unsubscribed (`restoreUnsubscribe`).
 */
export async function keepUnsubscribe(tx: DbOrTx, contactId: string): Promise<void> {
  const [row] = await tx.select({ id: contacts.id, email: contacts.normalizedEmail, emailUnsubscribedAt: contacts.emailUnsubscribedAt }).from(contacts).where(eq(contacts.id, contactId)).for("update").limit(1);
  const stop = row?.email ? await emailStopOf(tx, row) : null;
  if (!row?.email || !stop) return;
  const asked = stop.asked.map((a): KeptAsk => ({
    by: a.by, reason: a.reason, at: a.at,
    ...(a === stop.setBy ? {} : { again: true }),
    ...(a.email === null || a.email === row.email ? {} : { other: true }),
  }));
  const kept = { unsubscribedAt: stop.since, link: stop.link, asked };
  await tx.insert(keptUnsubscribes).values({ code: keptCode(row.email), ...kept }).onConflictDoUpdate({ target: keptUnsubscribes.code, set: kept });
}

/**
 * Call when a contact gets this address, new or filled in: a no kept for it becomes theirs, with its time
 * and who asked. The kept row goes, so it is held in one place and a lift leaves nothing behind.
 */
export async function restoreUnsubscribe(tx: DbOrTx, contactId: string, normalizedEmail: string | null | undefined): Promise<void> {
  if (!normalizedEmail) return;
  const [kept] = await tx.delete(keptUnsubscribes).where(eq(keptUnsubscribes.code, keptCode(normalizedEmail))).returning();
  if (!kept) return;
  const [flagged] = await tx.update(contacts).set({ emailUnsubscribedAt: kept.unsubscribedAt }).where(and(eq(contacts.id, contactId), isNull(contacts.emailUnsubscribedAt))).returning({ id: contacts.id });
  const entry = (action: string, after: Record<string, unknown>) => writeAudit(tx, { actorUserId: null, action, entityType: "contact", entityId: contactId, after });
  await entry("contact.email_stop_restored", { unsubscribedAt: kept.unsubscribedAt.toISOString() });
  if (kept.link) await entry(UNSUBSCRIBED_ACTION, { by: "link", kept: true });
  for (const { other, again, ...ask } of kept.asked) {
    await entry(`${UNSUBSCRIBED_ACTION}_by_${ask.by}`, { ...ask, email: other ? OTHER_ADDRESS : normalizedEmail, kept: true, ...(again || !flagged ? { again: true } : {}) });
  }
}

/**
 * For an address nobody here has. A no already kept for it takes the ask too, so taking back an earlier
 * one never lifts it.
 */
export async function askKeptUnsubscribe(tx: DbOrTx, normalizedEmail: string, ask: { by: string; reason: string; at: string }): Promise<void> {
  const [kept] = await tx.select().from(keptUnsubscribes).where(eq(keptUnsubscribes.code, keptCode(normalizedEmail))).for("update");
  if (!kept || kept.asked.some((a) => !a.other && isUpTo(ask.at, a, ask.by))) return;
  await tx.update(keptUnsubscribes).set({ asked: [...kept.asked, { ...ask, again: true }] }).where(eq(keptUnsubscribes.code, kept.code));
}

/** Whether `ask` is this product's, and as late as `at` or later. */
const isUpTo = (at: string, ask: { by: string; at: string | null }, by: string) => ask.by === by && ask.at !== null && Date.parse(ask.at) >= Date.parse(at);

/**
 * For an address nobody here has, by the rule a contact's goes by: only when that ask set the no and
 * nothing else, or later, holds it. Null: nothing is kept for the address.
 */
export async function liftKeptUnsubscribe(tx: DbOrTx, normalizedEmail: string, input: { by: string; at: string }, entry: { actorUserId: string | null; action: string; after: Record<string, unknown> }): Promise<"allowed" | "kept" | null> {
  const [kept] = await tx.select().from(keptUnsubscribes).where(eq(keptUnsubscribes.code, keptCode(normalizedEmail))).for("update");
  if (!kept) return null;
  const takenBack = kept.asked.every((a) => a.by === input.by && !a.other && a.at !== null && Date.parse(a.at) <= Date.parse(input.at));
  const setBy = kept.asked.find((a) => !a.again);
  if (kept.link || !setBy || !takenBack) return "kept";
  await tx.delete(keptUnsubscribes).where(eq(keptUnsubscribes.code, kept.code));
  await writeAudit(tx, { ...entry, entityType: "kept_unsubscribe", entityId: kept.code, before: { unsubscribedAt: kept.unsubscribedAt.toISOString(), link: false, by: setBy.by, reason: setBy.reason } });
  return "allowed";
}
