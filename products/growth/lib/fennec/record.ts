import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lte, sql, type SQL } from "drizzle-orm";
import { FENNEC_RECORD_MAX as MAX, type FennecRecordRequest, type FennecRecordResponse, type GrowthRecordTouch } from "@codefox/shared/contracts/growth-fennec.ts";
import type { Db } from "@/lib/db/client";
import { contacts, enrolments, fennecCompanies, fennecDeals, sequences, touches } from "@/lib/db/schema";
import { classify, loadChannels } from "@/lib/revenue/channels";
import { objectNameSql } from "@/lib/revenue/people";
import { thingHref } from "@/lib/revenue/revenue";
import { getRevenueSettings } from "@/lib/revenue/rules";
import { touchWords } from "@/lib/revenue/touch-words";
import { enrolmentWords, growthUrl } from "./person";

/**
 * It says no amount of money. A deal's touches are the ones credit counts: from the lookback before it was opened up
 * to the moment it was won or lost. What brought it is its first touch when that came before it was opened.
 */
const NAME = 300;
const DAY_MS = 86_400_000;
const LIVE = ["waiting", "active", "paused"] as const;
const PERSON = sql<string>`coalesce(nullif(trim(concat_ws(' ', ${contacts.firstName}, ${contacts.lastName})), ''), ${contacts.email})`;

const TOUCH = {
  at: touches.at,
  contactId: touches.contactId,
  kind: touches.kind,
  source: touches.source,
  medium: touches.medium,
  campaign: touches.campaign,
  referrerHost: touches.referrerHost,
  clickKind: touches.clickKind,
  objectKind: touches.objectKind,
  objectId: touches.objectId,
  objectName: sql<string | null>`${objectNameSql(sql`${touches.objectKind}`, sql`${touches.objectId}`)}`,
  detail: touches.detail,
  person: PERSON,
};

interface Subject {
  people: SQL;
  window: SQL | undefined;
  openedAt: Date | null;
}

async function subjectOf(db: Db, body: FennecRecordRequest): Promise<Subject | null> {
  if (body.kind === "company") {
    const [company] = await db.select({ id: fennecCompanies.id }).from(fennecCompanies).where(and(eq(fennecCompanies.id, body.id), isNull(fennecCompanies.goneAt))).limit(1);
    return company ? { people: eq(contacts.fennecCompanyId, company.id), window: undefined, openedAt: null } : null;
  }
  const [deal] = await db.select().from(fennecDeals).where(and(eq(fennecDeals.id, body.id), isNull(fennecDeals.goneAt))).limit(1);
  if (!deal) return null;
  const from = new Date(deal.openedAt.getTime() - (await getRevenueSettings(db)).lookbackDays * DAY_MS);
  return {
    people: deal.contactFennecIds.length ? inArray(contacts.fennecContactId, deal.contactFennecIds) : sql`false`,
    window: and(gte(touches.at, from), lte(touches.at, deal.wonAt ?? deal.lostAt ?? new Date())),
    openedAt: deal.openedAt,
  };
}

export async function recordForFennec(db: Db, body: FennecRecordRequest): Promise<FennecRecordResponse> {
  const subject = await subjectOf(db, body);
  if (!subject) return { known: false };
  const people = and(subject.people, isNull(contacts.archivedAt));
  const theirs = () => db.select(TOUCH).from(touches).innerJoin(contacts, eq(contacts.id, touches.contactId)).where(and(people, subject.window));
  const [channels, first, latest, counted, outreach] = await Promise.all([
    loadChannels(db),
    theirs().orderBy(asc(touches.at), asc(touches.id)).limit(1),
    theirs().orderBy(desc(touches.at), desc(touches.id)).limit(MAX.touches),
    db.select({ n: sql<number>`count(*)::int` }).from(touches).innerJoin(contacts, eq(contacts.id, touches.contactId)).where(and(people, subject.window)),
    db
      .select({ sequenceId: sequences.id, name: sequences.name, state: enrolments.state, heldBy: enrolments.heldBy, stopReason: enrolments.stopReason, createdAt: enrolments.createdAt, stoppedAt: enrolments.stoppedAt, contactId: contacts.fennecContactId, person: PERSON })
      .from(enrolments)
      .innerJoin(sequences, eq(sequences.id, enrolments.sequenceId))
      .innerJoin(contacts, eq(contacts.id, enrolments.contactId))
      .where(and(people, isNotNull(contacts.fennecContactId)))
      .orderBy(sql`${enrolments.state} IN ('waiting', 'active', 'paused') DESC`, desc(enrolments.createdAt), desc(enrolments.id))
      .limit(MAX.outreach),
  ]);
  const line = (t: (typeof latest)[number]): GrowthRecordTouch => {
    const thing = t.objectKind && t.objectId ? thingHref(t.objectKind, t.objectId) : null;
    return {
      name: touchWords(t).slice(0, NAME),
      url: growthUrl(thing ?? `/contacts/${encodeURIComponent(t.contactId)}`),
      words: classify(channels, { source: t.source, medium: t.medium, campaign: t.campaign, referrer: t.referrerHost, click: t.clickKind, kind: t.kind === "email_click" ? "email_click" : t.kind === "referral" ? "referral" : null }).name,
      at: t.at.toISOString(),
      person: t.person.slice(0, NAME),
    };
  };
  const brought = first[0] && (!subject.openedAt || first[0].at.getTime() < subject.openedAt.getTime()) ? first[0] : null;
  return {
    known: true,
    // Neither a deal nor a company has a page here.
    url: null,
    source: brought ? line(brought) : null,
    touches: latest.map(line),
    touchCount: counted[0]?.n ?? 0,
    outreach: outreach.map((e) => ({
      name: e.name.slice(0, NAME),
      url: growthUrl(`/outreach/${e.sequenceId}`),
      words: enrolmentWords(e),
      at: (e.stoppedAt ?? e.createdAt).toISOString(),
      contactId: e.contactId!,
      person: e.person.slice(0, NAME),
      live: (LIVE as readonly string[]).includes(e.state),
    })),
  };
}
