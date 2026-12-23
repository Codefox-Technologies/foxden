import { and, eq, inArray, sql } from "drizzle-orm";
import type { Db, DbOrTx } from "@/lib/db/client";
import { adAccounts, adConversionEvents, adConversions, adConversionSends, type ConversionEventKind } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { PAST_DAYS } from "./conversions";
import { conversionReach, factsFor, planSend } from "./match";

/**
 * A deal won, reopened and won again is two events (occurrences 1 and 2), the reopening a `taken_back`; a won deal's
 * value changed is a `value_changed`. A deal's person is its primary contact, matched through Growth's mirror of
 * Fennec's contacts. Events from up to 90 days before a conversion started are collected too, held back until a
 * person releases Send past events.
 */

const DAY_MS = 86_400_000;
/**
 * The won-deals cursor reads back this far before its last read: a mirror run stamps every row it writes with its own
 * start, and may commit them minutes later. The mirror's daily full read stamps every deal again, so a row missed even
 * so is read within a day.
 */
const DEALS_OVERLAP_MS = 60 * 60_000;
type ConversionRow = typeof adConversions.$inferSelect;
interface NewEvent {
  id: string;
  contactId: string | null;
  kind: ConversionEventKind;
  happenedAt: Date;
}

async function planNew(dbx: DbOrTx, row: ConversionRow, events: readonly NewEvent[], now: Date): Promise<void> {
  const released = row.released;
  if (!released || !events.length) return;
  const accounts = released.destinations.length ? await dbx.select({ id: adAccounts.id, platform: adAccounts.platform }).from(adAccounts).where(inArray(adAccounts.id, released.destinations.map((d) => d.accountId))) : [];
  const facts = await factsFor(dbx, events.map((e) => e.contactId).filter((x): x is string => !!x), accounts.map((a) => a.platform), await conversionReach(dbx, released));
  const rows = events.flatMap((e) =>
    accounts.map((a) => {
      const plan = planSend({
        platform: a.platform,
        kind: e.kind,
        happenedAt: e.happenedAt,
        allowed: e.contactId ? facts.allowed(e.contactId, a.platform) : null,
        clicks: (e.contactId && facts.clicks.get(e.contactId)) || [],
        hasAddress: !!e.contactId && facts.hasAddress.has(e.contactId),
        beforeStart: beforeStart(row, e.happenedAt),
        destinationOff: false,
        now,
      });
      return { eventId: e.id, accountId: a.id, state: plan.state, reason: plan.reason, matchedBy: plan.matchedBy, sendAfter: plan.sendAfter };
    }),
  );
  if (rows.length) await dbx.insert(adConversionSends).values(rows).onConflictDoNothing();
}

/**
 * It happened before the conversion started, and a person has not let this send go with Send past events: one
 * collected later waits for its own decision. `pastFrom` is an older kind of window, still honoured.
 */
const beforeStart = (row: Pick<ConversionRow, "startedFrom" | "pastFrom">, at: Date, released = false): boolean =>
  !!row.startedFrom && at.getTime() < row.startedFrom.getTime() && !released && !(row.pastFrom && at.getTime() >= row.pastFrom.getTime());

/** Decides again every send not made yet (waiting, due, or held back). Returns how many changed. */
export async function replanSends(dbx: DbOrTx, conversionId: string, now: Date, opts: { accountId?: string } = {}): Promise<number> {
  const [row] = await dbx.select().from(adConversions).where(eq(adConversions.id, conversionId)).limit(1);
  if (!row?.released) return 0;
  const open = (await dbx.execute(sql`
    SELECT s.event_id, s.account_id, s.state, s.reason, s.past_released_at, e.contact_id, e.kind, e.happened_at, a.platform
    FROM ad_conversion_sends s JOIN ad_conversion_events e ON e.id = s.event_id JOIN ad_accounts a ON a.id = s.account_id
    WHERE e.conversion_id = ${conversionId} AND (s.state IN ('waiting', 'due') OR (s.state = 'not_sent' AND s.reason = 'before_start'))
      AND (s.claimed_until IS NULL OR s.claimed_until < ${now.toISOString()}::timestamptz)
      ${opts.accountId ? sql`AND s.account_id = ${opts.accountId}` : sql``}`)) as unknown as Array<{ event_id: string; account_id: string; state: string; reason: string | null; past_released_at: string | Date | null; contact_id: string | null; kind: ConversionEventKind; happened_at: string | Date; platform: "google" | "meta" | "linkedin" | "microsoft" }>;
  if (!open.length) return 0;
  const facts = await factsFor(dbx, open.map((o) => o.contact_id).filter((x): x is string => !!x), [...new Set(open.map((o) => o.platform))], await conversionReach(dbx, row.released));
  const live = new Set(row.released.destinations.map((d) => d.accountId));
  let changed = 0;
  for (const o of open) {
    const plan = planSend({
      platform: o.platform,
      kind: o.kind,
      happenedAt: new Date(o.happened_at),
      allowed: o.contact_id ? facts.allowed(o.contact_id, o.platform) : null,
      clicks: (o.contact_id && facts.clicks.get(o.contact_id)) || [],
      hasAddress: !!o.contact_id && facts.hasAddress.has(o.contact_id),
      beforeStart: beforeStart(row, new Date(o.happened_at), o.past_released_at !== null),
      destinationOff: !live.has(o.account_id),
      now,
    });
    if (plan.state === o.state && plan.reason === o.reason && plan.state !== "waiting") continue;
    await dbx
      .update(adConversionSends)
      .set({ state: plan.state, reason: plan.reason, matchedBy: plan.matchedBy, sendAfter: plan.sendAfter })
      .where(and(eq(adConversionSends.eventId, o.event_id), eq(adConversionSends.accountId, o.account_id)));
    changed += 1;
  }
  return changed;
}

async function signups(db: Db, row: ConversionRow, from: Date, now: Date): Promise<number> {
  const forms = row.released?.forms ?? [];
  const found = (await db.execute(sql`
    SELECT s.id, s.contact_id, s.confirmed_at, f.name AS form_name, s.evidence->>'host' AS host
    FROM form_signups s JOIN forms f ON f.id = s.form_id
    WHERE s.state = 'confirmed' AND s.confirmed_at >= ${from.toISOString()}::timestamptz AND s.confirmed_at <= ${now.toISOString()}::timestamptz
      ${forms.length ? sql`AND s.form_id IN ${forms}` : sql``}
      AND NOT EXISTS (SELECT 1 FROM ad_conversion_events e WHERE e.conversion_id = ${row.id} AND e.source_ref = s.id AND e.kind = 'happened')
    ORDER BY s.confirmed_at LIMIT 2000`)) as unknown as Array<{ id: string; contact_id: string; confirmed_at: string | Date; form_name: string; host: string | null }>;
  const value = row.released?.value;
  const events = found.map((s) => ({
    id: newId("aev"),
    conversionId: row.id,
    contactId: s.contact_id,
    sourceRef: s.id,
    kind: "happened" as const,
    occurrence: 1,
    happenedAt: new Date(s.confirmed_at),
    valueMinor: value?.rule === "fixed" ? value.minor : null,
    currency: value?.rule === "fixed" ? value.currency : null,
    title: s.form_name,
    pageUrl: s.host ? `https://${s.host}` : null,
  }));
  return keep(db, row, events, now);
}

/** `after` runs in the same transaction as the events (a cursor moved on), so a crash between the two loses nothing. */
async function keep(db: Db, row: ConversionRow, events: Array<typeof adConversionEvents.$inferInsert>, now: Date, after?: (tx: DbOrTx) => Promise<void>): Promise<number> {
  if (!events.length) {
    if (after) await after(db);
    return 0;
  }
  return db.transaction(async (tx) => {
    const made = await tx.insert(adConversionEvents).values(events).onConflictDoNothing().returning({ id: adConversionEvents.id, contactId: adConversionEvents.contactId, kind: adConversionEvents.kind, happenedAt: adConversionEvents.happenedAt, sourceRef: adConversionEvents.sourceRef, occurrence: adConversionEvents.occurrence });
    await planNew(tx, row, made, now);
    // A deal taken back: none of its win's sends that have not gone (waiting, due, failed, refused, or held back as from
    // before the start, at any account) ever goes as won after, by a send or by Send past events. One a send job holds
    // is decided by the sender (it stops a waiting original too).
    for (const back of made.filter((m) => m.kind === "taken_back")) {
      await tx.execute(sql`
        UPDATE ad_conversion_sends s SET state = 'not_sent', reason = 'taken_back', send_after = NULL
        FROM ad_conversion_events e
        WHERE s.event_id = e.id AND e.conversion_id = ${row.id} AND e.source_ref = ${back.sourceRef} AND e.kind = 'happened' AND e.occurrence = ${back.occurrence}
          AND (s.state IN ('waiting', 'due', 'failed', 'refused') OR (s.state = 'not_sent' AND s.reason = 'before_start'))
          AND (s.claimed_until IS NULL OR s.claimed_until < ${now.toISOString()}::timestamptz)`);
    }
    if (after) await after(tx);
    return made.length;
  });
}

async function deals(db: Db, row: ConversionRow, from: Date, now: Date): Promise<number> {
  const value = row.released?.value;
  // Only the deals the mirror wrote since the last read, by its own write time (seen_at: a deal brought in late by the
  // mirror carries Fennec's old updatedAt) or marked gone since (a deal deleted in Fennec), with an overlap for a
  // mirror write still committing; the first read takes them all.
  const since = row.dealsReadAt ? new Date(row.dealsReadAt.getTime() - DEALS_OVERLAP_MS).toISOString() : null;
  const changed = since ? sql`AND (d.seen_at >= ${since}::timestamptz OR d.gone_at >= ${since}::timestamptz)` : sql``;
  const won = (await db.execute(sql`
    SELECT d.id, d.title, d.won_at, d.value_minor, d.currency, c.id AS contact_id
    FROM fennec_deals d LEFT JOIN contacts c ON c.fennec_contact_id = d.contact_fennec_ids[1]
    WHERE d.status = 'won' AND NOT d.is_test AND d.gone_at IS NULL AND d.won_at >= ${from.toISOString()}::timestamptz AND d.won_at <= ${now.toISOString()}::timestamptz ${changed}`)) as unknown as Array<{ id: string; title: string; won_at: string | Date; value_minor: number | null; currency: string; contact_id: string | null }>;
  const had = (await db.execute(sql`
    SELECT source_ref, kind, occurrence, happened_at, value_minor FROM ad_conversion_events
    WHERE conversion_id = ${row.id} ${since ? sql`AND source_ref IN (SELECT d.id FROM fennec_deals d WHERE true ${changed})` : sql``}`)) as unknown as Array<{ source_ref: string; kind: ConversionEventKind; occurrence: number; happened_at: string | Date; value_minor: number | null }>;
  const bySource = new Map<string, typeof had>();
  for (const h of had) bySource.set(h.source_ref, [...(bySource.get(h.source_ref) ?? []), h]);
  const latest = (ref: string, kind: ConversionEventKind) => (bySource.get(ref) ?? []).filter((h) => h.kind === kind).sort((x, y) => y.occurrence - x.occurrence)[0];
  const valueOf = (d: { value_minor: number | null; currency: string }) => (value?.rule === "deal" ? { valueMinor: d.value_minor, currency: d.currency } : value?.rule === "fixed" ? { valueMinor: value.minor, currency: value.currency } : { valueMinor: null, currency: null });
  const events: Array<typeof adConversionEvents.$inferInsert> = [];
  const wonIds = new Set<string>();
  for (const d of won) {
    wonIds.add(d.id);
    const at = new Date(d.won_at);
    const h = latest(d.id, "happened");
    const back = h ? latest(d.id, "taken_back") : undefined;
    const reopened = !!h && !!back && back.occurrence === h.occurrence;
    if (!h || (reopened && new Date(h.happened_at).getTime() !== at.getTime())) {
      events.push({ id: newId("aev"), conversionId: row.id, contactId: d.contact_id, sourceRef: d.id, kind: "happened", occurrence: (h?.occurrence ?? 0) + 1, happenedAt: at, ...valueOf(d), title: d.title });
      continue;
    }
    // The same win, its value changed since it was counted: restated (once per occurrence, the latest value).
    const lastValue = latest(d.id, "value_changed")?.occurrence === h.occurrence ? latest(d.id, "value_changed")!.value_minor : h.value_minor;
    if (!reopened && value?.rule === "deal" && d.value_minor !== lastValue) {
      await db.transaction(async (tx) => {
        const [made] = await tx
          .insert(adConversionEvents)
          .values({ id: newId("aev"), conversionId: row.id, contactId: d.contact_id, sourceRef: d.id, kind: "value_changed", occurrence: h.occurrence, happenedAt: now, valueMinor: d.value_minor, currency: d.currency, title: d.title })
          .onConflictDoUpdate({ target: [adConversionEvents.conversionId, adConversionEvents.sourceRef, adConversionEvents.kind, adConversionEvents.occurrence], set: { valueMinor: d.value_minor, currency: d.currency, happenedAt: now } })
          .returning({ id: adConversionEvents.id, contactId: adConversionEvents.contactId, kind: adConversionEvents.kind, happenedAt: adConversionEvents.happenedAt });
        // A second change restates again: its sends are decided anew.
        await tx.delete(adConversionSends).where(eq(adConversionSends.eventId, made!.id));
        await planNew(tx, row, [made!], now);
      });
    }
  }
  // A deal counted as won that is no longer won (reopened, lost, or gone): taken back, once per occurrence.
  for (const [ref] of bySource) {
    if (wonIds.has(ref)) continue;
    const h = latest(ref, "happened");
    const back = latest(ref, "taken_back");
    if (!h || (back && back.occurrence === h.occurrence)) continue;
    const [still] = (await db.execute(sql`SELECT status, gone_at FROM fennec_deals WHERE id = ${ref}`)) as unknown as Array<{ status: string; gone_at: string | null }>;
    if (still?.status === "won" && !still.gone_at) continue;
    const [first] = (await db.execute(sql`SELECT contact_id, title FROM ad_conversion_events WHERE conversion_id = ${row.id} AND source_ref = ${ref} AND kind = 'happened' AND occurrence = ${h.occurrence}`)) as unknown as Array<{ contact_id: string | null; title: string | null }>;
    events.push({ id: newId("aev"), conversionId: row.id, contactId: first?.contact_id ?? null, sourceRef: ref, kind: "taken_back", occurrence: h.occurrence, happenedAt: now, title: first?.title ?? null });
  }
  // The cursor moves on with the events it produced, in one transaction: a crash before it loses nothing.
  return keep(db, row, events, now, async (tx) => void (await tx.update(adConversions).set({ dealsReadAt: now }).where(eq(adConversions.id, row.id))));
}

export async function collectConversions(db: Db, now: Date = new Date()): Promise<{ events: number }> {
  const rows = await db.select().from(adConversions).where(inArray(adConversions.state, ["live", "paused"]));
  let events = 0;
  for (const row of rows) {
    if (!row.released || !row.startedFrom) continue;
    const from = new Date(row.startedFrom.getTime() - PAST_DAYS * DAY_MS);
    events += row.released.source === "signup" ? await signups(db, row, from, now) : row.released.source === "deal_won" ? await deals(db, row, from, now) : 0;
  }
  return { events };
}
