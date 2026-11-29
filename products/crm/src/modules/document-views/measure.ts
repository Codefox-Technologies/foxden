import { and, eq, gte, inArray, isNotNull, lte, sql as dsql } from "drizzle-orm";
import { normalizePhone } from "@/common/normalize";
import type { DbOrTx } from "@/db/client";
import { activities, calls, contacts, dealPapers, webhookDeliveries } from "@/db/schema";
import { isTestDeal } from "@/modules/test-records/service";
import { listDocumentViews, VIEWS_CEILING, type DocumentView } from "./read";
import { allPaperKinds } from "@/modules/paper/kinds";
import { getSettings } from "@/modules/settings/registry";

/**
 * Play 15, V-8: whether ringing during the window changes anything.
 *
 * The last row of the PRD's table is the one worth the query: of the documents
 * somebody opened, were the ones we rang within half an hour signed within a
 * day more often than the ones we did not? It is the only direct evidence that
 * the call during the window works — and the answer that should decide whether
 * a shared quote link (V-6) is ever worth building.
 *
 * Everything is read from rows Fennec already keeps: the view's timeline line,
 * `calls`, and the three places a signature can land. Nothing new is recorded.
 *
 * Half an hour, a day and the 30 days are the team's (`document_view_windows`,
 * the configuration plan's Day 8): the field names keep the defaults' words so
 * a connected client reads the same keys.
 */

const MINUTE = 60_000;
const DAY_MS = 24 * 60 * MINUTE;

export interface ViewOutcome extends DocumentView {
  /** The first outbound call to them within the call window (30 minutes by default) of the open, if any. */
  calledAt: Date | null;
  /** When the document was signed, from whichever record saw it first. */
  signedAt: Date | null;
  /** Signed within the sign window (24 hours by default) of the open. Null while it is still running. */
  signedWithin24h: boolean | null;
}

export interface Split {
  views: number;
  /** Of those whose 24 hours have run out (or that signed inside them). */
  decided: number;
  signedWithin24h: number;
}

export interface ViewOutcomes {
  days: number;
  /** The windows these counts used (`document_view_windows`). */
  callWithinMinutes: number;
  signWithinHours: number;
  views: number;
  /** Views whose pop-up went out, live or in the morning summary. */
  pushed: number;
  calledWithin30m: number;
  called: Split;
  notCalled: Split;
  /** Median days from Send to signature, from Fennec's own paper, per paper kind (DEAL-01) with its word: V-8's first rows. */
  sentToSigned: Record<string, { label: string; signed: number; medianDays: number | null }>;
  /** True when the window held more views than one read returns; the counts cover the newest. */
  truncated: boolean;
  /** The newest views, each with what followed it. The counts above cover them all. */
  rows: ViewOutcome[];
}

/** How many rows the answer carries; the counts are over the whole window. */
const ROWS_RETURNED = 200;

export async function documentViewOutcomes(
  db: DbOrTx,
  opts: { days?: number; now?: Date } = {},
): Promise<ViewOutcomes> {
  const now = opts.now ?? new Date();
  const windows = (await getSettings(db)).documentViewWindows;
  const days = opts.days ?? windows.days;
  const callMs = windows.callMinutes * MINUTE;
  const signMs = windows.signHours * 60 * MINUTE;
  // Test records are left out of every number (Bastian's PRD, section 5 rule 7);
  // the list tool still shows their views.
  const views = await listDocumentViews(db, { days, limit: VIEWS_CEILING, now, withoutTest: true });

  const [calledAt, signedAt, sentToSigned] = await Promise.all([
    firstCalls(db, views, callMs),
    signatures(db, views.map((v) => v.corsacDocumentId)),
    paperSentToSigned(db, now, days),
  ]);

  const rows: ViewOutcome[] = views.map((v) => {
    const signed = signedAt.get(v.corsacDocumentId) ?? null;
    const inTime = signed !== null && signed.getTime() <= v.viewedAt.getTime() + signMs;
    const expired = now.getTime() >= v.viewedAt.getTime() + signMs;
    return {
      ...v,
      calledAt: calledAt.get(v.activityId) ?? null,
      signedAt: signed,
      signedWithin24h: inTime ? true : expired ? false : null,
    };
  });

  const split = (rs: ViewOutcome[]): Split => ({
    views: rs.length,
    decided: rs.filter((r) => r.signedWithin24h !== null).length,
    signedWithin24h: rs.filter((r) => r.signedWithin24h === true).length,
  });
  return {
    days,
    callWithinMinutes: windows.callMinutes,
    signWithinHours: windows.signHours,
    views: rows.length,
    pushed: rows.filter((r) => r.push === "sent" || r.push === "briefed").length,
    calledWithin30m: rows.filter((r) => r.calledAt).length,
    called: split(rows.filter((r) => r.calledAt)),
    notCalled: split(rows.filter((r) => !r.calledAt)),
    sentToSigned,
    truncated: views.length === VIEWS_CEILING,
    rows: rows.slice(0, ROWS_RETURNED),
  };
}

/**
 * The first outbound call to the person within the call window of each open.
 *
 * By contact, and ALSO by number: CloudTalk attributes a call by the mobile
 * alone, so a call to somebody's direct line or switchboard is stored against
 * nobody. Matching the dialled number against all three of theirs is what stops
 * a rep who rang the office from counting as not having rung.
 */
async function firstCalls(db: DbOrTx, views: DocumentView[], callMs: number): Promise<Map<string, Date>> {
  const found = new Map<string, Date>();
  const people = [...new Set(views.map((v) => v.contactId).filter((id): id is string => Boolean(id)))];
  if (people.length === 0) return found;

  const numbers = new Map<string, string[]>();
  for (const c of await db
    .select({ id: contacts.id, phone: contacts.phone, directPhone: contacts.directPhone, hqPhone: contacts.hqPhone })
    .from(contacts)
    .where(inArray(contacts.id, people))) {
    numbers.set(
      c.id,
      [c.phone, c.directPhone, c.hqPhone].map((n) => normalizePhone(n)).filter((n): n is string => Boolean(n)),
    );
  }
  const times = views.map((v) => v.viewedAt.getTime());
  // ponytail: every outbound call in the window, matched here — `calls` keeps
  // the number as CloudTalk sent it, so it cannot be compared normalised in SQL.
  // Three narrow columns over at most the report's window; a team dialling
  // enough to make that heavy wants a normalised column on `calls`.
  const outbound = await db
    .select({ contactId: calls.contactId, externalNumber: calls.externalNumber, startedAt: calls.startedAt })
    .from(calls)
    .where(
      and(
        eq(calls.direction, "outbound"),
        gte(calls.startedAt, new Date(Math.min(...times))),
        lte(calls.startedAt, new Date(Math.max(...times) + callMs)),
      ),
    );

  for (const v of views) {
    if (!v.contactId) continue;
    const theirs = new Set(numbers.get(v.contactId) ?? []);
    const from = v.viewedAt.getTime();
    const first = outbound
      .filter(
        (c) =>
          (c.contactId === v.contactId || theirs.has(normalizePhone(c.externalNumber) ?? "")) &&
          c.startedAt.getTime() >= from &&
          c.startedAt.getTime() <= from + callMs,
      )
      .sort((a, b) => a.startedAt.getTime() - b.startedAt.getTime())[0];
    if (first) found.set(v.activityId, first.startedAt);
  }
  return found;
}

/**
 * When each document was signed — the earliest of the three records that can
 * say so: Fennec's paper row, the "Signed —" line the suite rail writes, and a
 * `document.completed` on Corsac's public webhook if it is subscribed.
 */
async function signatures(db: DbOrTx, documentIds: string[]): Promise<Map<string, Date>> {
  const earliest = new Map<string, Date>();
  const docs = [...new Set(documentIds.filter(Boolean))];
  if (docs.length === 0) return earliest;
  const note = (doc: string | null, at: Date | null) => {
    if (!doc || !at) return;
    const seen = earliest.get(doc);
    if (!seen || at < seen) earliest.set(doc, at);
  };

  const [papers, lines, webhooks] = await Promise.all([
    db
      .select({ doc: dealPapers.corsacDocumentId, at: dealPapers.completedAt })
      .from(dealPapers)
      .where(and(inArray(dealPapers.corsacDocumentId, docs), isNotNull(dealPapers.completedAt))),
    db
      .select({ doc: dsql<string>`${activities.payload}->>'corsacDocumentId'`, at: activities.occurredAt })
      .from(activities)
      .where(
        and(
          dsql`${activities.payload}->>'source' = 'corsac'`,
          dsql`${activities.title} LIKE 'Signed — %'`,
          inArray(dsql`${activities.payload}->>'corsacDocumentId'`, docs),
        ),
      ),
    db
      // Corsac's own clock from the signed body, not when Fennec received it: a
      // retried delivery arrives hours late and must not make a signature look late.
      .select({
        key: webhookDeliveries.idempotencyKey,
        at: dsql<Date>`coalesce((${webhookDeliveries.payload}->>'timestamp')::timestamptz, ${webhookDeliveries.receivedAt})`.mapWith(
          (v: string | Date) => new Date(v),
        ),
      })
      .from(webhookDeliveries)
      .where(
        and(
          eq(webhookDeliveries.source, "corsac_activity"),
          inArray(
            webhookDeliveries.idempotencyKey,
            docs.map((d) => `corsac-document.completed:${d}:document`),
          ),
        ),
      ),
  ]);
  for (const p of papers) note(p.doc, p.at);
  for (const l of lines) note(l.doc, l.at);
  for (const w of webhooks) note(w.key.split(":")[1] ?? null, w.at);
  return earliest;
}

/** V-8's first rows: median days from Send to signature, each paper kind the pipelines list, over the window. */
async function paperSentToSigned(db: DbOrTx, now: Date, days: number): Promise<ViewOutcomes["sentToSigned"]> {
  const rows = await db
    .select({ kind: dealPapers.kind, sentAt: dealPapers.sentAt, completedAt: dealPapers.completedAt })
    .from(dealPapers)
    .where(
      and(
        isNotNull(dealPapers.sentAt),
        isNotNull(dealPapers.completedAt),
        gte(dealPapers.completedAt, new Date(now.getTime() - days * DAY_MS)),
        // The window ends at `now`, as it does for the views above: a paper
        // signed after the moment asked about is not in it.
        lte(dealPapers.completedAt, now),
        dsql`NOT ${isTestDeal(dealPapers.dealId)}`,
      ),
    );
  const measure = (kind: string) => {
    const spans = rows
      .filter((r) => r.kind === kind)
      .map((r) => (r.completedAt!.getTime() - r.sentAt!.getTime()) / DAY_MS)
      .sort((a, b) => a - b);
    if (spans.length === 0) return { signed: 0, medianDays: null };
    const mid = Math.floor(spans.length / 2);
    const median = spans.length % 2 ? spans[mid]! : (spans[mid - 1]! + spans[mid]!) / 2;
    return { signed: spans.length, medianDays: Math.round(median * 10) / 10 };
  };
  return Object.fromEntries((await allPaperKinds(db)).map((k) => [k.key, { label: k.label, ...measure(k.key) }]));
}
