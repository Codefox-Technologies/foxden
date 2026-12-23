import { and, eq, isNull, sql, type SQL } from "drizzle-orm";
import { normalizePhone } from "@/common/normalize";
import type { DbOrTx } from "@/db/client";
import { calls as callsTable, contacts } from "@/db/schema";
import { recordActivity } from "@/modules/activities/service";
import { openDealForContact } from "@/modules/deals/contacts";
import { standingOf } from "@/modules/contacts/standing";
import { CALL_LINES, type CallLine } from "./lines";
import { stageSql } from "@/modules/leads/stage-sql";

export type { CallLine } from "./lines";

/**
 * A call from an unknown number is stored with `contact_id = null` and its `external_number`. Call this
 * whenever a contact is born with, or gains, a phone: it links those calls and mirrors each onto the
 * timeline. Idempotent.
 */

/** A copy of capture/service.ts's title, to avoid an import cycle. */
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

/** Exact E.164: country codes that share trailing digits never match, so a relink cannot cross two people. */
export function callMatchesPhone(
  externalNumber: string | null,
  normalizedPhone: string,
): boolean {
  return normalizePhone(externalNumber) === normalizedPhone;
}

/**
 * The one rule for whose number a call is; every call path asks it. Best line first: a mobile
 * (`normalized_phone` is unique), then a direct line, then the contact's own HQ line, then their company's
 * number. When several share that line: whoever's lead the calling rep owns, else one with an open lead,
 * else anybody, each by most recent activity up to the call; an archived person only when nobody else
 * fits. A lead the rep turned down does not count as theirs, since disqualifying it is itself the latest
 * activity. Exact E.164 on both sides; the digit-suffix SQL is only a prefilter.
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
  // A regexp over every contact per lookup, fine at thousands; normalised direct and HQ columns with an
  // index are the next step.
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

/** With the line the number is theirs on and where they stand (`standingOf`). */
export async function findContactByPhone(db: DbOrTx, phone: string) {
  const match = await matchCallNumber(db, { number: phone });
  if (!match) return null;
  const [contact] = await db.select().from(contacts).where(eq(contacts.id, match.contactId)).limit(1);
  return contact ? { ...contact, matchedVia: match.via, standing: await standingOf(db, contact.id) } : null;
}

type StoredCall = Pick<
  typeof callsTable.$inferSelect,
  "id" | "provider" | "providerCallId" | "direction" | "connected" | "talkTimeSec" | "aiNotes" | "aiSummary" | "startedAt" | "ownerId" | "recordingUrl"
>;

/**
 * On their open deal when they have one, as for a live call. Claimed atomically on `contact_id` still
 * being null, so two concurrent relinks cannot both mirror it: the loser returns false.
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

/** A digit-suffix SQL prefilter narrows the scan, then `normalizePhone` confirms an exact E.164 match. */
export async function relinkOrphanCalls(
  tx: DbOrTx,
  contactId: string,
  normalizedPhone: string | null,
): Promise<RelinkResult> {
  if (!normalizedPhone) return { linked: 0 };
  const sig = normalizedPhone.replace(/\D/g, "").slice(-8); // national subscriber digits
  if (sig.length < 6) return { linked: 0 }; // too short to match safely

  // LIMIT bounds the scan here; the hourly `call.relink_unmatched` sweep catches anything past it.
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
