import { randomInt } from "node:crypto";
import { and, eq, gt, isNull, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { contacts, emailJoinHandles, siteVisitors, siteVisits, trackedEvents, visitObjections } from "@/lib/db/schema";
import { backfillSiteActivity } from "@/lib/scoring/activity/record";
import { erasedNoesOf } from "@/lib/audience/erased-noes";

/**
 * An email link's handle is a random key made at the click (never a token over the contact's id), good once and for
 * ten minutes: a forwarded, bookmarked or shared link joins nobody. A browser joined to one person is never joined to
 * another; a person who stopped their visits being connected is never joined again.
 */

export const HANDLE_MS = 10 * 60_000;
const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";

export const newHandle = (): string => Array.from({ length: 16 }, () => ALPHABET[randomInt(ALPHABET.length)]).join("");

/** Keep a handle made at a click (in the click's deferred task, so the redirect never waits on it). */
export async function keepHandle(dbx: DbOrTx, h: { handle: string; contactId: string; linkId: string; campaignId: string; at: Date }): Promise<void> {
  await dbx.insert(emailJoinHandles).values({ handle: h.handle, contactId: h.contactId, linkId: h.linkId, campaignId: h.campaignId, madeAt: h.at }).onConflictDoNothing();
}

/** Unused and under ten minutes old, else null. Used once. */
export async function spendHandle(dbx: DbOrTx, handle: string, now: Date): Promise<{ contactId: string; click: string } | null> {
  const [row] = await dbx
    .update(emailJoinHandles)
    .set({ usedAt: now })
    .where(and(eq(emailJoinHandles.handle, handle), isNull(emailJoinHandles.usedAt), gt(emailJoinHandles.madeAt, new Date(now.getTime() - HANDLE_MS))))
    .returning({ contactId: emailJoinHandles.contactId, linkId: emailJoinHandles.linkId, campaignId: emailJoinHandles.campaignId });
  return row ? { contactId: row.contactId, click: `${row.campaignId ?? ""}:${row.linkId ?? ""}` } : null;
}

export type JoinOutcome = "joined" | "already" | "refused" | "stopped" | "none";

/** A browser joined to someone else stays theirs and counts the refused claim. */
export async function joinVisitor(dbx: DbOrTx, visitorId: string, contactId: string, how: "signup" | "email", now: Date): Promise<JoinOutcome> {
  // The contact's row, shared: a stop in flight (it locks the row) finishes first, and its objection is then seen.
  await dbx.execute(sql`SELECT 1 FROM contacts WHERE id = ${contactId} FOR SHARE`);
  const [stopped] = await dbx.select({ id: visitObjections.contactId }).from(visitObjections).where(eq(visitObjections.contactId, contactId)).limit(1);
  if (stopped) return "stopped";
  const [v] = await dbx.select({ contactId: siteVisitors.contactId }).from(siteVisitors).where(eq(siteVisitors.id, visitorId)).for("update").limit(1);
  if (!v) return "none";
  if (v.contactId === contactId) return "already";
  if (v.contactId) {
    await dbx.update(siteVisitors).set({ claimsRefused: sql`${siteVisitors.claimsRefused} + 1` }).where(eq(siteVisitors.id, visitorId));
    return "refused";
  }
  await dbx.update(siteVisitors).set({ contactId, joinedAt: now, joinedHow: how }).where(eq(siteVisitors.id, visitorId));
  // The browser's visits become theirs: a click id kept while it was nobody's stays only if theirs may.
  const mayKeep = (await clickIdsAllowed(dbx, [contactId]))(contactId);
  await dbx.update(siteVisits).set({ contactId, ...(mayKeep ? {} : { clickId: null }) }).where(eq(siteVisits.visitorId, visitorId));
  // Those visits' pages become their activity, never live.
  await backfillSiteActivity(dbx, visitorId, contactId);
  await dbx.update(trackedEvents).set({ contactId }).where(eq(trackedEvents.visitorId, visitorId));
  return "joined";
}

/**
 * A no to ads keeps no click id; with "Keep click ids only for people who said yes to ads" on, only a yes keeps one.
 * `null` is a browser joined to nobody.
 */
export async function clickIdsAllowed(dbx: DbOrTx, contactIds: ReadonlyArray<string | null>): Promise<(contactId: string | null) => boolean> {
  const ids = [...new Set(contactIds.filter((x): x is string => !!x))];
  const [settings] = await dbx.execute<{ yes_only: boolean }>(sql`SELECT click_ids_yes_only AS yes_only FROM ad_settings WHERE id = 'default'`);
  const yesOnly = settings?.yes_only === true;
  const answers = new Map(ids.length ? [...(await dbx.execute<{ contact_id: string; answer: string }>(sql`SELECT contact_id, answer FROM ad_permissions WHERE contact_id IN ${ids}`))].map((r) => [r.contact_id, r.answer]) : []);
  return (contactId) => {
    const answer = contactId ? answers.get(contactId) : undefined;
    if (answer === "no") return false;
    return !yesOnly || answer === "yes";
  };
}
