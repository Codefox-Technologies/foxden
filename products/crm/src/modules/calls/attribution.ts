import { and, eq, isNull, sql, type SQL } from "drizzle-orm";
import { normalizePhone } from "@/common/normalize";
import type { DbOrTx } from "@/db/client";
import { calls as callsTable, contacts } from "@/db/schema";
import { recordActivity } from "@/modules/activities/service";
import { openDealForContact } from "@/modules/deals/contacts";
import { standingOf } from "@/modules/contacts/standing";
import { CALL_LINES, type CallLine } from "./lines";
import { stageSql } from "@/modules/leads/stage-sql";

export { isCallLine, type CallLine } from "./lines";

/**
 * Retroactive call attribution. A call to a number that wasn't a CRM contact yet
 * is logged with `contact_id = null` (the `external_number` is kept precisely so
 * it can be relinked later — see calls schema). When that person is added to the
 * CRM, this links those prior calls to the new contact and mirrors each onto the
 * timeline, so the transcript/notes appear on their lead page.
 *
 * Called from createOrMergeContact whenever a contact is born with, or gains, a
 * phone. Idempotent: a call already linked has a non-null contact_id and is
 * skipped; re-running finds nothing.
 */

/** Mirror of capture/service.ts's title (kept leaf-local to avoid an import
 * cycle contacts → calls → capture → leads → contacts). */
function renderCallTitle(
  direction: "inbound" | "outbound",
  connected: boolean,
  talkTimeSec: number,
): string {
  const dir = direction === "inbound" ? "Inbound call" : "Outbound call";
  if (!connected) return `${dir} · no answer`;
  const mins = Math.floor(talkTimeSec / 60);
  const secs = talkTimeSec % 60;
  return `${dir} · ${mins > 0 ? `${mins}m ${secs}s` : `${secs}s`}`;
}

interface RelinkResult {
  linked: number;
}

/** True when a call's raw counterparty number is the SAME phone as
 * `normalizedPhone` (exact E.164 — different country codes that share trailing
 * digits never match, so a relink can't cross-wire two people). */
export function callMatchesPhone(
  externalNumber: string | null,
  normalizedPhone: string,
): boolean {
  return normalizePhone(externalNumber) === normalizedPhone;
}

/**
 * The person a call's number belongs to, and the line it reached them on
 * (Bastian: "it's not associating HQ, direct line to the lead"). Every
 * call path asks this: the CloudTalk webhook (calls rung from Fennec's
 * click-to-call arrive that way too) and the sweep that re-links the calls
 * stored with nobody (`relinkUnmatchedCalls`). A call logged by hand is
 * already on its lead.
 *
 * The rule, best line first:
 *   1. a mobile: `normalized_phone` is unique, so it names one person;
 *   2. a direct line, then a contact's own HQ line, then their company's
 *      number. A personal number always wins over a shared line, and a person
 *      whose own record carries the switchboard over a colleague who only
 *      shares the company (a rep rings an HQ line from the person's record).
 * When several people share the best line that fits, the most plausible one:
 *   a. a person whose lead the calling rep owns, most recent activity first
 *      (a call, an email, a stage move: their timeline, up to the call). A
 *      lead the rep turned down is not one they are working: disqualifying it
 *      is itself the latest activity, and would win every tie after it;
 *   b. else a person with an open lead (not converted, not disqualified, as
 *      `openWorkingLead` reads open), most recently active first;
 *   c. else the most recently active person;
 * an archived person only when nobody else fits, newest first on a tie.
 *
 * Exact E.164 only (`normalizePhone` on both sides): the digit-suffix SQL is a
 * prefilter, so two countries sharing trailing digits never cross-wire.
 */
export async function matchCallNumber(
  tx: DbOrTx,
  input: { number: string | null | undefined; ownerId?: string | null; at?: Date },
): Promise<{ contactId: string; via: CallLine } | null> {
  const normalized = normalizePhone(input.number);
  if (!normalized) return null;
  const [mobile] = await tx
    .select({ id: contacts.id })
    .from(contacts)
    .where(eq(contacts.normalizedPhone, normalized))
    .limit(1);
  if (mobile) return { contactId: mobile.id, via: "mobile" };

  const sig = normalized.replace(/\D/g, "").slice(-8);
  if (sig.length < 6) return null; // too short to match safely
  const at = (input.at ?? new Date()).toISOString();
  const ownerId = input.ownerId ?? null;
  const ends = (column: SQL) => sql`regexp_replace(coalesce(${column}, ''), '[^0-9]', '', 'g') LIKE ${"%" + sig}`;
  // ponytail: a regexp over every contact per lookup, fine at thousands of
  // contacts; normalised direct/HQ columns with an index are the next step.
  const rows = await tx.execute<{ id: string; direct: string | null; hq: string | null; company: string | null }>(sql`
    SELECT ct.id, ct.phone_direct AS direct, ct.phone_hq AS hq, co.phone AS company
    FROM contacts ct LEFT JOIN companies co ON co.id = ct.company_id
    CROSS JOIN LATERAL (SELECT
      ${ownerId}::text IS NOT NULL AND EXISTS (
        SELECT 1 FROM leads l WHERE l.contact_id = ct.id AND l.owner_id = ${ownerId}
          AND l.status <> ${stageSql("disqualified")}) AS reps,
      EXISTS (SELECT 1 FROM leads l WHERE l.contact_id = ct.id
        AND l.status NOT IN (${stageSql("converted")}, ${stageSql("disqualified")})) AS open,
      (SELECT max(a.occurred_at) FROM activities a
        WHERE a.contact_id = ct.id AND a.occurred_at <= ${at}::timestamptz) AS active) r
    WHERE ${ends(sql`ct.phone_direct`)} OR ${ends(sql`ct.phone_hq`)} OR ${ends(sql`co.phone`)}
    ORDER BY (ct.archived_at IS NULL) DESC, r.reps DESC, (r.reps OR r.open) DESC,
      r.active DESC NULLS LAST, ct.created_at DESC, ct.id DESC`);

  // In the SQL's order, so the first person on the best line is the most plausible.
  let best: { contactId: string; via: CallLine } | null = null;
  for (const row of rows) {
    const via: CallLine | null =
      normalizePhone(row.direct) === normalized ? "direct"
      : normalizePhone(row.hq) === normalized ? "hq"
      : normalizePhone(row.company) === normalized ? "company"
      : null;
    if (via && (!best || CALL_LINES.indexOf(via) < CALL_LINES.indexOf(best.via))) best = { contactId: row.id, via };
  }
  return best;
}

/** `matchCallNumber` as a lookup: the person's row, with the line the number is theirs on and where they stand (`standingOf`). */
export async function findContactByPhone(db: DbOrTx, phone: string) {
  const match = await matchCallNumber(db, { number: phone });
  if (!match) return null;
  const [contact] = await db.select().from(contacts).where(eq(contacts.id, match.contactId)).limit(1);
  return contact ? { ...contact, matchedVia: match.via, standing: await standingOf(db, contact.id) } : null;
}

/** A stored call, as `linkCall` reads it. */
type StoredCall = Pick<
  typeof callsTable.$inferSelect,
  "id" | "provider" | "providerCallId" | "direction" | "connected" | "talkTimeSec" | "aiNotes" | "aiSummary" | "startedAt" | "ownerId" | "recordingUrl"
>;

/**
 * File a call stored with nobody on `contactId`, on their open deal when they
 * have one (parity with live call ingest), and mirror it onto their timeline.
 * Claimed atomically, guarded on `contact_id` STILL being null, so a
 * concurrent relink (the sweep vs the go-forward hook) can't both mirror it:
 * the loser's UPDATE matches 0 rows and this returns false.
 */
export async function linkCall(tx: DbOrTx, call: StoredCall, contactId: string, via: CallLine): Promise<boolean> {
  const openDeal = await openDealForContact(tx, contactId);
  const claimed = await tx
    .update(callsTable)
    .set({ contactId, dealId: openDeal?.id ?? null, updatedAt: new Date() })
    .where(and(eq(callsTable.id, call.id), isNull(callsTable.contactId)))
    .returning({ id: callsTable.id });
  if (claimed.length === 0) return false; // another transaction linked it first
  const activityId = await recordActivity(tx, {
    kind: "call",
    subjectType: openDeal ? "deal" : "contact",
    subjectId: openDeal ? openDeal.id : contactId,
    contactId,
    dealId: openDeal?.id ?? null,
    actorUserId: call.ownerId,
    title: renderCallTitle(call.direction, call.connected, call.talkTimeSec),
    body: call.aiNotes ?? call.aiSummary ?? null,
    durationMinutes: call.talkTimeSec > 0 ? Math.max(1, Math.round(call.talkTimeSec / 60)) : null,
    outcomeSummary: call.aiSummary?.slice(0, 500) ?? null,
    occurredAt: call.startedAt,
    payload: {
      // The call's own provider: a relinked Cape call is not labelled CloudTalk.
      source: call.provider,
      callId: call.providerCallId,
      direction: call.direction,
      recordingUrl: call.recordingUrl ?? null,
      relinked: true,
      via,
    },
  });
  await tx.update(callsTable).set({ activityId }).where(eq(callsTable.id, call.id));
  return true;
}

/**
 * Link every orphaned call whose counterparty number matches `normalizedPhone`
 * to `contactId`, creating the mirrored `call` timeline activity for each.
 * Matching is exact E.164 (a digit-suffix SQL prefilter narrows the scan, then
 * `normalizePhone` confirms — so different country codes sharing trailing digits
 * never cross-link).
 */
export async function relinkOrphanCalls(
  tx: DbOrTx,
  contactId: string,
  normalizedPhone: string | null,
): Promise<RelinkResult> {
  if (!normalizedPhone) return { linked: 0 };
  const sig = normalizedPhone.replace(/\D/g, "").slice(-8); // national subscriber digits
  if (sig.length < 6) return { linked: 0 }; // too short to match safely

  // Candidates: unlinked calls whose digit-stripped number ends with `sig`.
  // ponytail: LIMIT bounds the scan on the go-forward hook; the hourly
  // `call.relink_unmatched` sweep catches anything past it.
  const candidates = await tx
    .select()
    .from(callsTable)
    .where(
      and(
        isNull(callsTable.contactId),
        sql`regexp_replace(coalesce(${callsTable.externalNumber}, ''), '[^0-9]', '', 'g') LIKE ${"%" + sig}`,
      ),
    )
    .limit(500);

  let linked = 0;
  for (const call of candidates) {
    if (callMatchesPhone(call.externalNumber, normalizedPhone) && (await linkCall(tx, call, contactId, "mobile"))) linked++;
  }
  return { linked };
}
