import { sql } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { datedMeetings } from "@/modules/funnel/service";
import { leadSourceKey } from "@/modules/leads/repository";
import { getSettings, type OutreachChannel } from "@/modules/settings/registry";
import { isTestDeal } from "@/modules/test-records/service";
import { countryOf } from "@/modules/data-model/geo";
import { outboundCallsIn } from "./outbound-calls";
import { meetingBookings, outboundTouches, peopleApproached, touchUnits, type Touch } from "./outreach";
import { linkedinSent, sentEmailsCte } from "./sent-emails";
import type { CurrencyTotal } from "./service";

/**
 * What the outreach led to (Bastian: "see calls made in the UK, filter
 * by a specific rep or lead source, compare connection and meeting conversion
 * rates, and then see how much pipeline that activity generated").
 *
 * The rule (Corwin): an opportunity counts as led to by outreach when it
 * is created within the team's credit window (`outreach_credit_days`, default
 * 30, set on the card's pencil) after an outreach touch (a call, an email
 * or a LinkedIn message, on a channel outreach_channels counts) by a rep on the
 * same contact or company, or on the lead it was converted from. Each
 * opportunity once, against the earliest such touch in the dates: that touch's
 * rep and lead source are the ones it counts for. So an opportunity opened in
 * the first days after the dates still counts for them.
 *
 * The dashboard's filters narrow every figure (Corwin): a few reps
 * together, a few lead sources, and the countries, each by Reports' rule
 * (`countryOf`): a touch is its person's, a meeting its lead's and an
 * opportunity its own. A dialer campaign does not: only calls have one.
 *
 * Touches, people reached, connected, meetings booked and held are the
 * Overview's own numbers (`outreachActivity`, `outboundCalls`,
 * `meetingBookings`' outreach side, `datedMeetings`' sat), read through the
 * same functions, so the two screens cannot disagree.
 */

/** A touch the attribution can credit: when, on whom, and who and which source it counts for. */
interface CreditTouch {
  key: string;
  at: Date;
  contactId: string | null;
  companyId: string | null;
}

interface OpportunityKeys {
  id: string;
  createdAt: Date;
  /** Its primary contact and the people of the leads converted into it. */
  contactIds: readonly string[];
  /** Its company, and its contact's and those leads' companies. */
  companyIds: readonly string[];
}

/**
 * Each opportunity's earliest touch that led to it: on one of its people or
 * companies, at or before it was created and no more than `days` before. An
 * opportunity no touch led to is left out. Pure, so the rule has its own test.
 */
export function attribute<T extends CreditTouch>(touches: readonly T[], opportunities: readonly OpportunityKeys[], days = 30): Map<string, T> {
  const window = days * 86_400_000;
  const ordered = [...touches].sort((a, b) => a.at.getTime() - b.at.getTime() || a.key.localeCompare(b.key));
  const credit = new Map<string, T>();
  for (const opp of opportunities) {
    const contacts = new Set(opp.contactIds), companies = new Set(opp.companyIds);
    const first = ordered.find((t) => {
      const gap = opp.createdAt.getTime() - t.at.getTime();
      return gap >= 0 && gap <= window
        && ((t.contactId !== null && contacts.has(t.contactId)) || (t.companyId !== null && companies.has(t.companyId)));
    });
    if (first) credit.set(opp.id, first);
  }
  return credit;
}

/** One line of the figures: the team, one rep or one lead source. */
export interface OutreachPipelineRow {
  /** A user id or a lead source key; null for the whole (or for no lead source in a by-source table). */
  key: string | null;
  label: string;
  touches: number;
  peopleReached: number;
  /** Outreach calls made, the Overview's "Outreach calls": what connected is a share of. */
  calls: number;
  connected: number;
  meetingsBooked: number;
  meetingsHeld: number;
  opportunities: number;
  /** What the opportunities are worth, one figure per currency, never added together. */
  pipeline: CurrencyTotal[];
  /** Of those opportunities, the ones won by now. */
  won: number;
  wonValue: CurrencyTotal[];
}

export interface FunnelStep {
  key: "touches" | "peopleReached" | "connected" | "meetingsBooked" | "meetingsHeld" | "opportunities" | "won";
  label: string;
  count: number;
  /** This step over the one before; null for the first step or after a zero. */
  rate: number | null;
}

export interface AttributedOpportunity {
  dealId: string;
  title: string;
  createdAt: string;
  currency: string;
  valueCentimes: string;
  status: string;
  /** The touch it counts against. */
  touch: { channel: OutreachChannel; at: string; repId: string | null; leadSource: string | null };
}

export type OutreachGroupBy = "rep" | "leadSource";

export interface OutreachPipeline {
  period: { from: string; to: string };
  /** Opportunities are counted when created up to here: `attributionDays` after the dates, or now. */
  opportunitiesUntil: string;
  attributionDays: number;
  /** The channels outreach_channels counts, which touches and the attribution read. */
  counted: OutreachChannel[];
  /** The reps, lead source keys and countries it is narrowed to; empty is everyone. */
  ownerIds: string[];
  leadSources: string[];
  country: string[];
  total: OutreachPipelineRow;
  funnel: FunnelStep[];
  opportunityList: AttributedOpportunity[];
  groupBy?: OutreachGroupBy;
  groups?: OutreachPipelineRow[];
}

const STEPS: Array<[FunnelStep["key"], string]> = [
  ["touches", "Touches"],
  ["peopleReached", "People reached"],
  ["connected", "Connected"],
  ["meetingsBooked", "Meetings booked"],
  ["meetingsHeld", "Meetings held"],
  ["opportunities", "Opportunities created"],
  ["won", "Won"],
];

/** The figures as a funnel from first touch to won, each step against the one before. */
export function funnelOf(row: OutreachPipelineRow): FunnelStep[] {
  return STEPS.map(([key, label], i) => {
    const before = i === 0 ? null : row[STEPS[i - 1]![0]];
    return { key, label, count: row[key], rate: before ? row[key] / before : null };
  });
}

type Tagged = Touch & { rep: string | null; companyId: string | null; source: string | null; sourceLabel: string | null; country: string | null };

/**
 * The period's touches, as the Overview reads them (`outboundTouches`), each
 * with who made it (the column the Overview's owner filter reads: a call's rep,
 * an email's sender, a message's logger), the person's company, their
 * latest lead's source and, when asked, their country.
 */
async function taggedTouches(db: DbOrTx, from: Date, to: Date, withCountry: boolean): Promise<Tagged[]> {
  const fromIso = from.toISOString(), toIso = to.toISOString();
  const [touches, rows] = await Promise.all([
    outboundTouches(db, { from, to }),
    db.execute<Record<string, unknown>>(sql`
      ${sentEmailsCte(fromIso, toIso)}, tag AS (
        SELECT 'emails' AS channel, s.id, s.contact_id, s.sender AS rep FROM sent s
        UNION ALL
        SELECT 'calls', c.id, c.contact_id, c.owner_id FROM calls c WHERE ${outboundCallsIn({ from, to })}
        UNION ALL
        SELECT 'linkedin', a.id, a.contact_id, a.actor_user_id FROM activities a
        WHERE a.occurred_at >= ${fromIso}::timestamptz AND a.occurred_at < ${toIso}::timestamptz AND ${linkedinSent("a")}
      )
      SELECT t.channel, t.id, t.contact_id, t.rep, ct.company_id, src.raw, ${leadSourceKey(sql`src.raw`)} AS source,
        ${withCountry ? countryOf("contact", "ct") : sql`NULL`} AS country
      FROM tag t LEFT JOIN contacts ct ON ct.id = t.contact_id
      LEFT JOIN LATERAL (SELECT nullif(btrim(l.lead_source), '') AS raw FROM leads l WHERE l.contact_id = t.contact_id
        ORDER BY l.created_at DESC, l.id DESC LIMIT 1) src ON TRUE`),
  ]);
  const tags = new Map(rows.map((r) => [`${String(r.channel)}:${String(r.id)}:${String(r.contact_id)}`, r]));
  return touches.map((t) => {
    const r = tags.get(`${t.channel}:${t.id}:${String(t.contactId)}`);
    return {
      ...t,
      rep: (r?.rep as string | null) ?? null,
      companyId: (r?.company_id as string | null) ?? null,
      source: (r?.source as string | null) ?? null,
      sourceLabel: (r?.raw as string | null) ?? null,
      country: (r?.country as string | null) ?? null,
    };
  });
}

interface Opportunity extends OpportunityKeys {
  title: string;
  currency: string;
  valueCentimes: string;
  status: string;
  country: string | null;
}

/** Opportunities created in [from, until), none a test, with the people and companies a touch can lead to them by. */
async function opportunitiesCreated(db: DbOrTx, from: Date, until: Date, withCountry: boolean): Promise<Opportunity[]> {
  const rows = await db.execute<Record<string, unknown>>(sql`
    SELECT d.id, d.title, d.created_at, d.currency, d.value_centimes::text AS value, d.status,
      ${withCountry ? countryOf("deal", "d") : sql`NULL`} AS country,
      array_remove(ARRAY[d.contact_id] || ARRAY(SELECT l.contact_id FROM leads l WHERE l.qualified_deal_id = d.id), NULL) AS contacts,
      array_remove(ARRAY[d.company_id, (SELECT ct.company_id FROM contacts ct WHERE ct.id = d.contact_id)]
        || ARRAY(SELECT COALESCE(l.company_id, lc.company_id) FROM leads l LEFT JOIN contacts lc ON lc.id = l.contact_id
          WHERE l.qualified_deal_id = d.id), NULL) AS companies
    FROM deals d
    WHERE d.created_at >= ${from.toISOString()}::timestamptz AND d.created_at < ${until.toISOString()}::timestamptz
      AND NOT ${isTestDeal(sql`d.id`)}
    ORDER BY d.created_at, d.id`);
  return rows.map((r) => ({
    id: String(r.id),
    title: String(r.title),
    createdAt: new Date(r.created_at as string),
    currency: String(r.currency),
    valueCentimes: String(r.value ?? "0"),
    status: String(r.status),
    country: (r.country as string | null) ?? null,
    contactIds: (r.contacts as string[] | null) ?? [],
    companyIds: (r.companies as string[] | null) ?? [],
  }));
}

/** Amounts per currency, largest first; never one currency added to another. */
function perCurrency(opps: readonly Opportunity[]): CurrencyTotal[] {
  const sums = new Map<string, bigint>();
  for (const o of opps) sums.set(o.currency, (sums.get(o.currency) ?? 0n) + BigInt(o.valueCentimes));
  return [...sums]
    .sort((a, b) => (a[1] === b[1] ? a[0].localeCompare(b[0]) : a[1] > b[1] ? -1 : 1))
    .map(([currency, total]) => ({ currency, valueCentimes: total.toString() }));
}

type OutreachReads = Awaited<ReturnType<typeof outreachReads>>;

/**
 * What every rep, source and grouping of the dates is folded from: one read of
 * the touches and the opportunities. Their countries only when a country
 * filter asks (the rule is a long expression per row).
 */
export async function outreachReads(db: DbOrTx, { from, to }: { from: Date; to: Date }, now = new Date(), withCountry = false) {
  const settings = await getSettings(db);
  const days = settings.outreachCreditDays;
  const until = new Date(Math.min(to.getTime() + days * 86_400_000, Math.max(now.getTime(), from.getTime())));
  const [touches, opportunities] = await Promise.all([
    taggedTouches(db, from, to, withCountry),
    opportunitiesCreated(db, from, until, withCountry),
  ]);
  return { touches, opportunities, counted: settings.outreachChannels, until, days };
}

/** Whose figures: no reps is the team; no lead sources is every source, null those with none. */
interface Scope { ownerIds: readonly string[]; leadSources?: readonly string[] | null }

/** Touches, people and connected calls for one scope: the Overview's folding of the touches it would read. */
function touchFigures(touches: readonly Tagged[], counted: readonly OutreachChannel[]) {
  const units = touchUnits(touches);
  return {
    touches: units.filter((u) => u.side === "outreach" && counted.includes(u.channel)).length,
    peopleReached: peopleApproached(touches, counted).filter((p) => p.side === "outreach").length,
    calls: units.filter((u) => u.channel === "calls" && u.side === "outreach").length,
    connected: units.filter((u) => u.channel === "calls" && u.side === "outreach" && u.connected).length,
  };
}

/**
 * The outreach in the dates and what it led to, for the team or a few reps,
 * all lead sources or a few, every country or a few, and with `groupBy` the
 * same figures per rep or per lead
 * source (each row as the dashboard filtered to that rep or source would show
 * it; an opportunity counts for the rep and source of the touch it is credited
 * to). Test records are left out throughout.
 *
 * ponytail: two meeting reads per row of a table (a handful of reps, a dozen
 * sources); one grouped read if a team ever has hundreds.
 */
export async function outreachToPipeline(
  db: DbOrTx,
  input: {
    from: Date;
    to: Date;
    ownerIds?: readonly string[];
    leadSources?: readonly string[];
    country?: readonly string[];
    groupBy?: OutreachGroupBy;
  },
  now = new Date(),
  /** The dates' reads, when a page already holds them for another widget (`outreachReads`). */
  reads?: Promise<OutreachReads>,
): Promise<OutreachPipeline> {
  const { from, to } = input;
  const countries = input.country?.length ? [...input.country] : null;
  const all = await (reads ?? outreachReads(db, { from, to }, now, countries !== null));
  // A country narrows the touches and the opportunities before anything is credited.
  const inCountry = (r: { country: string | null }) => countries === null || countries.includes(r.country ?? "unknown");
  const touches = all.touches.filter(inCountry), opportunities = all.opportunities.filter(inCountry);
  const { counted, until, days } = all;
  // The keys a filter compares, as the meeting reads compare them (`leadSourceKey`).
  const sourceKeys = input.leadSources?.length
    ? (
        await db.execute<Record<string, unknown>>(
          sql`SELECT DISTINCT ${leadSourceKey(sql`v`)} AS key FROM (VALUES ${sql.join(input.leadSources.map((v) => sql`(${v})`), sql`, `)}) t(v)`,
        )
      ).map((r) => String(r.key ?? ""))
    : null;
  const candidates = touches.filter((t) => t.side === "outreach" && counted.includes(t.channel) && t.contactId);
  const credit = attribute(
    candidates.map((t) => ({ ...t, key: `${t.channel}:${t.id}:${t.contactId}` })),
    opportunities,
    days,
  );
  const credited = opportunities.filter((o) => credit.has(o.id));

  const inScope = (scope: Scope) => (t: { rep: string | null; source: string | null }) =>
    (scope.ownerIds.length === 0 || (t.rep !== null && scope.ownerIds.includes(t.rep))) &&
    (scope.leadSources === undefined || (scope.leadSources === null ? t.source === null : t.source !== null && scope.leadSources.includes(t.source)));
  const row = async (key: string | null, label: string, scope: Scope): Promise<OutreachPipelineRow> => {
    const matches = inScope(scope);
    const opps = credited.filter((o) => matches(credit.get(o.id)!));
    const won = opps.filter((o) => o.status === "won");
    // A null source ("no lead source") has no meeting filter: the caller fills those in.
    const meetingScope = { from, to, ownerId: scope.ownerIds, leadSource: scope.leadSources ?? undefined, country: countries ?? undefined };
    const [booked, dated] = scope.leadSources === null
      ? [[], null]
      : await Promise.all([meetingBookings(db, meetingScope), datedMeetings(db, meetingScope, now)]);
    return {
      key,
      label,
      ...touchFigures(touches.filter(matches), counted),
      meetingsBooked: booked.filter((b) => b.side === "outreach").length,
      meetingsHeld: dated?.counts.sat ?? 0,
      opportunities: opps.length,
      pipeline: perCurrency(opps),
      won: won.length,
      wonValue: perCurrency(won),
    };
  };

  const base: Scope = { ownerIds: input.ownerIds ?? [], ...(sourceKeys !== null ? { leadSources: sourceKeys } : {}) };
  const total = await row(null, "Total", base);
  let groups: OutreachPipelineRow[] | undefined;
  // The rows a table can have: whoever made a touch, credited or not, and the
  // owners and sources of the leads with a meeting or a stage move in the dates
  // (a superset of the meeting reads'), so a team of hundreds reads a handful.
  const inDates = (col: string) => sql`${sql.raw(col)} >= ${from.toISOString()}::timestamptz AND ${sql.raw(col)} < ${to.toISOString()}::timestamptz`;
  const meetingLeads = () => db.execute<Record<string, unknown>>(sql`
    SELECT DISTINCT l.owner_id, ${leadSourceKey(sql`l.lead_source`)} AS key, btrim(l.lead_source) AS label FROM leads l
    WHERE ${inDates("l.discovery_completed_at")}
      OR EXISTS (SELECT 1 FROM discovery_meetings dm WHERE dm.lead_id = l.id AND (${inDates("dm.booked_at")} OR ${inDates("dm.scheduled_at")}))
      OR EXISTS (SELECT 1 FROM audit_events a WHERE a.entity_type = 'lead' AND a.entity_id = l.id AND a.action = 'lead.stage_changed' AND ${inDates("a.created_at")})`);
  if (input.groupBy === "rep") {
    const ids = new Set([...touches.map((t) => t.rep), ...(await meetingLeads()).map((r) => r.owner_id as string | null)]);
    ids.delete(null);
    if (base.ownerIds.length > 0) for (const id of ids) if (!base.ownerIds.includes(id as string)) ids.delete(id);
    const users = ids.size
      ? await db.execute<Record<string, unknown>>(sql`SELECT id, COALESCE(nullif(btrim(name), ''), email) AS name FROM users
          WHERE id IN (${sql.join([...ids].map((id) => sql`${id}`), sql`, `)}) ORDER BY 2, 1`)
      : [];
    groups = await Promise.all(users.map((u) => row(String(u.id), String(u.name), { ...base, ownerIds: [String(u.id)] })));
  } else if (input.groupBy === "leadSource") {
    const labels = new Map<string, string>();
    for (const r of [...touches.map((t) => ({ key: t.source, label: t.sourceLabel })), ...((await meetingLeads()) as unknown as Array<{ key: string | null; label: string | null }>)]) {
      if (r.key && (sourceKeys === null || sourceKeys.includes(r.key)) && !labels.has(r.key)) labels.set(r.key, r.label ?? r.key);
    }
    const sources = [...labels].sort((a, b) => a[1].localeCompare(b[1])).map(([key, label]) => ({ key, label }));
    const named = await Promise.all(
      sources
        .filter((s) => sourceKeys === null || sourceKeys.includes(s.key))
        .map((s) => row(String(s.key), String(s.label), { ...base, leadSources: [String(s.key)] })),
    );
    groups = named;
    if (sourceKeys === null) {
      // No lead source: its touches and opportunities are its own; its meetings
      // are what no named source took. ponytail: off by one where a meeting's
      // people come from two sources, rare enough to read past.
      const none = await row("-", "No lead source", { ...base, leadSources: null });
      const rest = (key: "meetingsBooked" | "meetingsHeld") => Math.max(0, total[key] - named.reduce((n, r) => n + r[key], 0));
      groups.push({ ...none, meetingsBooked: rest("meetingsBooked"), meetingsHeld: rest("meetingsHeld") });
    }
  }
  const empty = (r: OutreachPipelineRow) =>
    !r.touches && !r.peopleReached && !r.connected && !r.meetingsBooked && !r.meetingsHeld && !r.opportunities;

  const matches = inScope(base);
  return {
    period: { from: from.toISOString(), to: to.toISOString() },
    opportunitiesUntil: until.toISOString(),
    attributionDays: days,
    counted: [...counted],
    ownerIds: [...base.ownerIds],
    leadSources: sourceKeys ?? [],
    country: countries ?? [],
    total,
    funnel: funnelOf(total),
    opportunityList: credited
      .filter((o) => matches(credit.get(o.id)!))
      .map((o) => {
        const t = credit.get(o.id)!;
        return {
          dealId: o.id,
          title: o.title,
          createdAt: o.createdAt.toISOString(),
          currency: o.currency,
          valueCentimes: o.valueCentimes,
          status: o.status,
          touch: { channel: t.channel, at: t.at.toISOString(), repId: t.rep, leadSource: t.sourceLabel },
        };
      }),
    ...(groups ? { groupBy: input.groupBy, groups: groups.filter((g) => !empty(g)) } : {}),
  };
}
