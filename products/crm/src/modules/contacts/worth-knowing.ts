import { and, asc, desc, eq, inArray, isNotNull, isNull, lte, ne, or, sql } from "drizzle-orm";
import { displayDateFormat, formatDateAs } from "@/common/date-format";
import { formatCentimes } from "@/common/money";
import { businessTimeZone } from "@/config/env";
import type { DbOrTx } from "@/db/client";
import { activities, contacts, dealPapers, proposals, tasks } from "@/db/schema";
import { MAIL_SOURCES, PLANNED_MEETING_SOURCES, sqlList } from "@/modules/activities/sources";
import { meetingsAgreed } from "@/modules/meetings/agreed";
import { paperKindLabel } from "@/modules/paper/kinds";
import { mayReadByEmail } from "@/modules/suite-read/person";
import { standingOf } from "./standing";

/**
 * At most one line each of what they have not answered, what is still to do for them, and what was last
 * said. Cape shows it while the phone rings and Arctic on a meeting still to come. Worked out at each ask
 * and kept by nobody.
 */
const LINE_MAX = 300;
const TOLD_MAX = 200;

export function firstSentence(text: string | null | undefined): string | null {
  const line = text?.split("\n").map((l) => l.trim()).find(Boolean);
  if (!line) return null;
  const sentence = /^.{15,}?[.!?](?=\s|$)/.exec(line)?.[0] ?? line;
  return sentence.length > TOLD_MAX ? `${sentence.slice(0, TOLD_MAX - 1).trimEnd()}…` : sentence;
}

const day = (at: Date | string) => formatDateAs(at, displayDateFormat(), typeof at === "string" ? undefined : businessTimeZone());
const plain = (text: string) => text.trim().replace(/[\s.!?;:,]+$/, "");

/** As `reader` may read them. Nobody Fennec knows, or nothing to say: absent. */
export async function worthKnowingFor(
  db: DbOrTx,
  reader: string,
  contactIds: readonly string[],
  opts: { fetchImpl?: typeof fetch; now?: Date } = {},
): Promise<Array<{ contactIds: string[]; lines: string[] }>> {
  if (!(await mayReadByEmail(db, reader))) return [];
  const live = await db
    .select({ id: contacts.id })
    .from(contacts)
    .where(and(inArray(contacts.id, [...new Set(contactIds)]), isNull(contacts.archivedAt)));
  // Two people on one opportunity are one conversation: told once.
  const records = new Map<string, { dealId: string | null; contactIds: string[] }>();
  for (const { id } of live) {
    const standing = await standingOf(db, id);
    const key = standing.kind === "deal" ? standing.id : id;
    const record = records.get(key) ?? { dealId: standing.kind === "deal" ? standing.id : null, contactIds: [] };
    record.contactIds.push(id);
    records.set(key, record);
  }
  const told = await Promise.all([...records.values()].map(async (r) => ({ contactIds: r.contactIds, lines: await linesOf(db, r, opts) })));
  return told.filter((r) => r.lines.length > 0);
}

async function linesOf(
  db: DbOrTx,
  of: { dealId: string | null; contactIds: string[] },
  opts: { fetchImpl?: typeof fetch; now?: Date },
): Promise<string[]> {
  const now = opts.now ?? new Date();
  const [unanswered, toDo, said] = await Promise.all([
    of.dealId ? unansweredOn(db, of.dealId) : null,
    toDoFor(db, of, opts.fetchImpl),
    lastSaid(db, of, now),
  ]);
  return [unanswered, toDo, said].filter((line): line is string => line !== null).map((line) => line.slice(0, LINE_MAX));
}

/** The document waiting for their signature, else the newest quote sent and not answered. */
async function unansweredOn(db: DbOrTx, dealId: string): Promise<string | null> {
  const [paper] = await db
    .select({ kind: dealPapers.kind, sentAt: dealPapers.sentAt })
    .from(dealPapers)
    .where(and(eq(dealPapers.dealId, dealId), eq(dealPapers.status, "sent"), ne(dealPapers.kind, "quote")))
    .orderBy(desc(dealPapers.sentAt))
    .limit(1);
  if (paper) return `Waiting for their signature: ${await paperKindLabel(db, paper.kind, dealId)}${paper.sentAt ? `, sent ${day(paper.sentAt)}` : ""}`;
  const [quote] = await db
    .select({ no: proposals.quoteNo, prefix: proposals.quotePrefix, value: proposals.valueCentimes, currency: proposals.currency, status: proposals.status })
    .from(proposals)
    .where(and(eq(proposals.dealId, dealId), isNotNull(proposals.quoteNo), sql`lower(trim(coalesce(${proposals.status}, ''))) <> 'draft'`))
    .orderBy(desc(proposals.quoteNo))
    .limit(1);
  if (!quote || quote.status?.trim().toLowerCase() !== "sent") return null;
  return `Waiting for their answer: quote ${quote.prefix}${quote.no}${quote.value !== null ? `, ${formatCentimes(quote.value, quote.currency)}` : ""}`;
}

/** Open tasks, and what our side took on in a meeting and nobody ticked in Arctic. */
async function toDoFor(db: DbOrTx, of: { dealId: string | null; contactIds: string[] }, fetchImpl?: typeof fetch): Promise<string | null> {
  const theirs = inArray(tasks.contactId, of.contactIds);
  const [open, meetings] = await Promise.all([
    db
      .select({ title: tasks.title, dueAt: tasks.dueAt })
      .from(tasks)
      // Only what somebody set down to do: a reply deadline or a kickoff says nothing to the person on the
      // phone.
      .where(and(isNull(tasks.completedAt), isNull(tasks.dismissedAt), isNull(tasks.slaKind), of.dealId ? or(eq(tasks.dealId, of.dealId), and(isNull(tasks.dealId), theirs)) : theirs))
      .orderBy(sql`${tasks.dueAt} ASC NULLS LAST`, asc(tasks.createdAt))
      .limit(50),
    of.dealId ? meetingsAgreed(db, { dealId: of.dealId }, { fetchImpl }) : [],
  ]);
  // Only as Arctic has them now: a stored copy carries no ticks, and "still to do" of something done is
  // worse than silence.
  const agreed = meetings
    .filter((m) => m.source === "arctic")
    .flatMap((m) => m.items)
    .filter((i) => !i.theirs && i.done === false && !i.task && !i.taskedOnArrival)
    .map((i) => ({ title: i.text, due: i.due ? day(i.due) : null }));
  const all = [...open.map((t) => ({ title: t.title, due: t.dueAt ? day(t.dueAt) : null })), ...agreed];
  const [first] = all;
  if (!first) return null;
  const more = all.length - 1;
  return `Still to do: ${plain(firstSentence(first.title)!)}${first.due ? `, due ${first.due}` : ""}${more ? `, and ${more} more` : ""}`;
}

async function lastSaid(db: DbOrTx, of: { dealId: string | null; contactIds: string[] }, now: Date): Promise<string | null> {
  const theirs = inArray(activities.contactId, of.contactIds);
  const source = sql`coalesce(${activities.payload}->>'source', '')`;
  const about = and(of.dealId ? or(eq(activities.dealId, of.dealId), theirs) : theirs, lte(activities.occurredAt, now));
  const words = { kind: activities.kind, at: activities.occurredAt, summary: activities.outcomeSummary, body: activities.body };
  const [spoke] = await db
    .select(words)
    .from(activities)
    .where(and(about, inArray(activities.kind, ["call", "meeting", "note"]), sql`${source} NOT IN (${sql.raw(sqlList([...MAIL_SOURCES, ...PLANNED_MEETING_SOURCES]))})`,
      sql`NOT (coalesce(${activities.payload}, '{}'::jsonb) ? 'leadId')`,
      sql`coalesce(nullif(trim(${activities.outcomeSummary}), ''), nullif(trim(${activities.body}), '')) IS NOT NULL`))
    .orderBy(desc(activities.occurredAt))
    .limit(1);
  const said = spoke && firstSentence(spoke.summary?.trim() || spoke.body);
  if (spoke && said) return `${{ call: "Last call", meeting: "Last meeting" }[spoke.kind as string] ?? "Last note"}, ${day(spoke.at)}: ${said}`;
  const [wrote] = await db
    .select(words)
    .from(activities)
    .where(and(about, inArray(activities.kind, ["system", "note"]), sql`coalesce(${activities.payload}, '{}'::jsonb) ? 'leadId' AND ${activities.payload} ? 'source'`, sql`nullif(trim(${activities.body}), '') IS NOT NULL`))
    .orderBy(desc(activities.occurredAt))
    .limit(1);
  const theirWords = wrote && firstSentence(wrote.body);
  return wrote && theirWords ? `They wrote, ${day(wrote.at)}: ${theirWords}` : null;
}
