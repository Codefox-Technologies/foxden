import { sql, type SQL } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { businessDateString, datesIn, isWorkingDate } from "@/common/business-days";
import { weekStartOf } from "@/common/week-start";
import { businessWeek } from "@/config/env";
import { validAudit } from "@/modules/leads/progression-sql";
import { meetingKey } from "@/modules/meetings/rules";
import { getSettings, OUTREACH_CHANNELS, type OutreachChannel } from "@/modules/settings/registry";
import { isTestDeal, isTestLead, touchesTestRecord } from "@/modules/test-records/service";
import { isCallLine, type CallLine } from "@/modules/calls/lines";
import { connectedCall, outboundCallsIn, touchSide, type TouchSide } from "./outbound-calls";
import { emailSender, linkedinSent, outboundEmail, sentEmailsCte } from "./sent-emails";
import { touchCountry } from "@/modules/data-model/geo";
import { inCountries, leadInCountries, ownedBy, sourcedFrom, type Owners } from "./owners";
import { legacyDiscoverySql, stageSql } from "@/modules/leads/stage-sql";

/**
 * Outreach across channels (Bastian and Anselm: "Outreach = outbound.
 * Outbound by definition has to show new contacts and how we contacted them").
 * Every outbound call, sent email and logged LinkedIn message is split into
 * outreach, pipeline and unattributed by `touchSide`, the one rule the calls
 * already follow, and the outreach ones are what the outreach numbers count.
 */
export { OUTREACH_CHANNELS, type OutreachChannel };

export interface Touch {
  channel: OutreachChannel;
  /** The call, the email (the same id for each person it went to) or the logged message. */
  id: string;
  contactId: string | null;
  /** The person's latest lead, for a link. */
  leadId: string | null;
  name: string;
  at: Date;
  side: TouchSide;
  connected: boolean;
  talkSecs: number;
  /** A call's outcome, an email's subject, a message's title. */
  detail: string | null;
  /** Which of the person's numbers a call reached (`matchCallNumber`), when known. */
  via: CallLine | null;
  /** The person had an outbound touch on any channel, by anybody, before the period. */
  touchedBefore: boolean;
}

/** The dates, and the rep or reps and the countries (ISO codes, or unknown) when named. */
interface Window { from: Date; to: Date; ownerId?: Owners; country?: readonly string[] }

/**
 * Every outbound touch in [from, to): calls by their rep, emails by their
 * sender, LinkedIn messages by whoever logged them, none about a test record.
 * An email comes once per person it is filed against.
 */
export async function outboundTouches(db: DbOrTx, { from, to, ownerId, country }: Window): Promise<Touch[]> {
  const fromIso = from.toISOString(), toIso = to.toISOString();
  const owner = (column: SQL) => ownedBy(column, ownerId);
  const rows = await db.execute<Record<string, unknown>>(sql`
    ${sentEmailsCte(fromIso, toIso)}, touch AS (
      SELECT 'calls' AS channel, c.id, c.contact_id, c.deal_id, c.started_at AS at, ${connectedCall()} AS connected, c.talk_time_sec AS talk_secs,
        c.outcome::text AS detail, c.external_number AS label,
        (SELECT ca.payload->>'via' FROM activities ca WHERE ca.id = c.activity_id) AS via
      FROM calls c WHERE ${outboundCallsIn({ from, to, ownerId })}
      UNION ALL
      SELECT 'emails', s.id, s.contact_id, s.deal_id, s.at, false, 0, s.title, NULL, NULL FROM sent s WHERE ${owner(sql`s.sender`)}
      UNION ALL
      SELECT 'linkedin', a.id, a.contact_id, a.deal_id, a.occurred_at, false, 0, a.title, NULL, NULL FROM activities a
      WHERE a.occurred_at >= ${fromIso}::timestamptz AND a.occurred_at < ${toIso}::timestamptz AND ${linkedinSent("a")}
        AND NOT ${touchesTestRecord(sql`a.contact_id`, sql`a.deal_id`)} AND ${owner(sql`a.actor_user_id`)}
    )
    SELECT t.channel, t.id, t.contact_id, t.at, t.connected, t.talk_secs, t.detail, t.via,
      ${touchSide(sql`t.contact_id`, sql`t.deal_id`, sql`t.at`)} AS side,
      COALESCE(nullif(trim(concat_ws(' ', ct.first_name, ct.last_name)), ''), t.label, 'Nobody matched') AS name,
      (SELECT l.id FROM leads l WHERE l.contact_id = t.contact_id ORDER BY l.created_at DESC, l.id DESC LIMIT 1) AS lead_id,
      (t.contact_id IS NOT NULL AND (
        EXISTS (SELECT 1 FROM calls pc WHERE pc.contact_id = t.contact_id AND pc.direction = 'outbound' AND pc.started_at < ${fromIso}::timestamptz)
        OR EXISTS (SELECT 1 FROM activities pa WHERE pa.contact_id = t.contact_id AND pa.occurred_at < ${fromIso}::timestamptz
          AND (${outboundEmail("pa")} OR ${linkedinSent("pa")})))) AS touched_before
    FROM touch t LEFT JOIN contacts ct ON ct.id = t.contact_id
    -- A call's label is the number dialled, which places a call to nobody known.
    WHERE ${inCountries(() => touchCountry("t.contact_id", "t.label", "t.deal_id"), country)}`);
  return rows.map((r) => ({
    channel: r.channel as OutreachChannel,
    id: String(r.id),
    contactId: (r.contact_id as string | null) ?? null,
    leadId: (r.lead_id as string | null) ?? null,
    name: String(r.name),
    at: new Date(r.at as string),
    side: r.side as TouchSide,
    connected: Boolean(r.connected),
    talkSecs: Number(r.talk_secs ?? 0),
    detail: (r.detail as string | null) ?? null,
    via: isCallLine(r.via) ? r.via : null,
    touchedBefore: Boolean(r.touched_before),
  }));
}

const RANK: Record<TouchSide, number> = { unattributed: 0, outreach: 1, pipeline: 2 };

/**
 * One per call, email or message. An email to several people is the
 * pipeline's when any of them is, else outreach when any of them is.
 */
export function touchUnits(touches: readonly Touch[]): Touch[] {
  const units = new Map<string, Touch>();
  for (const t of touches) {
    const key = `${t.channel}:${t.id}`, prior = units.get(key);
    if (!prior || RANK[t.side] > RANK[prior.side]) units.set(key, t);
  }
  return [...units.values()];
}

interface PersonApproached {
  contactId: string;
  leadId: string | null;
  name: string;
  /** Their latest outreach or pipeline touch in the period. */
  at: Date;
  /** The side of that touch: where the person stood when they were last touched in the period. */
  side: Exclude<TouchSide, "unattributed">;
  /** Their first outbound touch ever is in the period; else it is a follow-up. */
  firstContact: boolean;
  channels: OutreachChannel[];
}

/**
 * The people touched in the period on one of `channels`, each once (Bastian,
 * "split this between outreach and pipeline with the same concept as
 * we used in the phone calls"): on the side of their latest touch there
 * (`touchSide`, at the time of the touch), so outreach and pipeline add up to
 * the total. A touch on nobody known, or on a person with no lead yet
 * (unattributed), does not count.
 */
export function peopleApproached(touches: readonly Touch[], channels: readonly OutreachChannel[]): PersonApproached[] {
  const people = new Map<string, PersonApproached>();
  for (const t of touches) {
    if (t.side === "unattributed" || !t.contactId || !channels.includes(t.channel)) continue;
    const p = people.get(t.contactId) ?? { contactId: t.contactId, leadId: t.leadId, name: t.name, at: t.at, side: t.side, firstContact: !t.touchedBefore, channels: [] };
    // The latest touch decides; at the same instant, the pipeline's.
    if (t.at > p.at || (t.at.getTime() === p.at.getTime() && RANK[t.side] > RANK[p.side])) Object.assign(p, { at: t.at, side: t.side });
    if (!p.channels.includes(t.channel)) p.channels.push(t.channel);
    people.set(t.contactId, p);
  }
  return [...people.values()];
}

interface Split {
  total: number;
  outreach: number;
  toPipeline: number;
  unattributed: number;
}

type PerChannel<T> = Record<OutreachChannel, T>;

interface OutreachActivity {
  /** Which channels outreach attempts, people approached and the per-day picture count (the outreach_channels setting). */
  counted: OutreachChannel[];
  /** Outreach touches on those channels. In sales_overview; off the Overview by default (Bastian). */
  attempts: number;
  /** Every channel split by side, whatever `counted` says. */
  channels: PerChannel<Split>;
  /** People touched on the counted channels, each once: by side (outreach + pipeline = approached), and by first contact or follow-up. */
  people: { approached: number; outreach: number; pipeline: number; firstContact: number; followUp: number };
  /**
   * Outreach touches per working day in the period up to today (days off the
   * working week and public holidays left out, Bastian: "there is no outreach
   * being done on Sat/Sun", unless something was sent on one), and per week from
   * the team's first day (`business_week_start`), every touch of the week counted.
   */
  days: Array<{ date: string } & PerChannel<number>>;
  weeks: Array<{ week: string } & PerChannel<number>>;
  /** Working days (of `business_week`, not a holiday) in the period up to today, and outreach per one and per a week's worth of them. */
  workingDays: number;
  perDay: PerChannel<number | null>;
  perWeek: PerChannel<number | null>;
  /** Meetings booked from outreach in the period, by the day each was booked, whenever it sits: `bookings.outreach`, what the booking rates count. */
  booked: number;
  /** Every meeting booked in the period, by the day each was booked, split by side as the calls are (`meetingBookings`, Bastian). */
  bookings: Split;
  /** Net-new leads processed: leads first touched in the period, on the outreach side (`netNewLeads`, Bastian). */
  netNewLeads: number;
}

const perChannel = <T>(value: (channel: OutreachChannel) => T) =>
  Object.fromEntries(OUTREACH_CHANNELS.map((channel) => [channel, value(channel)])) as PerChannel<T>;

/** Fold the period's touches into the outreach numbers. */
export function outreachOf(
  touches: readonly Touch[],
  { counted, dates, bookings, netNewLeads }: { counted: readonly OutreachChannel[]; dates: readonly string[]; bookings: Split; netNewLeads: number },
): OutreachActivity {
  const channels = perChannel<Split>(() => ({ total: 0, outreach: 0, toPipeline: 0, unattributed: 0 }));
  const days = new Map(dates.map((date) => [date, { date, ...perChannel(() => 0) }]));
  for (const unit of touchUnits(touches)) {
    const split = channels[unit.channel];
    split.total += 1;
    if (unit.side === "pipeline") split.toPipeline += 1;
    else if (unit.side === "unattributed") split.unattributed += 1;
    else {
      split.outreach += 1;
      // A day the dates do not list (a Saturday) appears once something was sent on it, so the days add up.
      const date = businessDateString(unit.at);
      const day = days.get(date) ?? { date, ...perChannel(() => 0) };
      day[unit.channel] += 1;
      days.set(date, day);
    }
  }
  const sorted = [...days.values()].sort((a, b) => a.date.localeCompare(b.date));
  const weeks = new Map<string, { week: string } & PerChannel<number>>();
  for (const day of sorted) {
    const week = weekStartOf(day.date);
    const row = weeks.get(week) ?? { week, ...perChannel(() => 0) };
    for (const channel of OUTREACH_CHANNELS) row[channel] += day[channel];
    weeks.set(week, row);
  }
  const workingDays = dates.filter((date) => isWorkingDate(date)).length;
  const people = peopleApproached(touches, counted);
  const firstContact = people.filter((p) => p.firstContact).length, outreach = people.filter((p) => p.side === "outreach").length;
  return {
    counted: [...counted],
    attempts: counted.reduce((n, channel) => n + channels[channel].outreach, 0),
    channels,
    people: { approached: people.length, outreach, pipeline: people.length - outreach, firstContact, followUp: people.length - firstContact },
    days: sorted,
    weeks: [...weeks.values()],
    workingDays,
    perDay: perChannel((channel) => (workingDays ? channels[channel].outreach / workingDays : null)),
    // A week is as many days as the business works (Corwin).
    perWeek: perChannel((channel) => (workingDays ? (channels[channel].outreach * businessWeek().length) / workingDays : null)),
    booked: bookings.outreach,
    bookings,
    netNewLeads,
  };
}

/** A net-new lead processed: the lead, and the first touch that processed it. */
interface NetNewLead { leadId: string; name: string; at: Date; channel: OutreachChannel }

/**
 * Net-new leads processed in [from, to) (Bastian: "how many net-new
 * leads were processed that day (first touch). This is the number Anselm wants
 * to see every day"): the people whose first outbound touch since they became
 * a lead falls in the dates and was outreach (`touchSide`). A touch is one on a
 * channel outreach_channels counts (default calls and emails), by anybody: an
 * outbound call, an email sent from Fennec or synced from Gmail as sent, or a
 * logged LinkedIn message. So, while LinkedIn is not counted, a person sent a
 * LinkedIn invite last week is net-new when first called today (Bastian:
 * a lead invited, "contacted for the first time today"),
 * and a person first dialled yesterday is not, whatever the call's outcome
 * ("net new regardless of outcome"). A touch before they had
 * a lead (on a contact with no lead yet, unattributed) is not lead processing;
 * a person first touched in the pipeline (booked before anybody reached out)
 * is never net-new. Each person once, as the lead they had at that touch; with
 * `ownerId`, the ones whose first touch was that rep's (a call's rep, an
 * email's sender, a message's logger). Test records are left out.
 *
 * ponytail: reads every outbound touch up to `to` to find each person's first;
 * thousands of rows today, a first-touch column on the lead if it grows.
 */
export async function netNewLeads(db: DbOrTx, { from, to, ownerId, country }: Window): Promise<NetNewLead[]> {
  const toIso = to.toISOString();
  const { outreachChannels } = await getSettings(db);
  const counted = (channel: OutreachChannel) => (outreachChannels.includes(channel) ? sql`TRUE` : sql`FALSE`);
  const rows = await db.execute<Record<string, unknown>>(sql`
    WITH lead_from AS MATERIALIZED (
      -- When each person first became a lead.
      SELECT fl.contact_id, min(fl.created_at) AS since FROM leads fl
      WHERE fl.contact_id IS NOT NULL AND NOT ${isTestLead(sql`fl.id`)} GROUP BY fl.contact_id
    ), touch AS MATERIALIZED (
      -- Touches on the channels outreach_channels counts only.
      SELECT 'calls' AS channel, c.id, c.contact_id, c.deal_id, c.started_at AS at FROM calls c
      WHERE ${counted("calls")} AND c.direction = 'outbound' AND c.started_at < ${toIso}::timestamptz
      UNION ALL
      SELECT CASE WHEN ${linkedinSent("a")} THEN 'linkedin' ELSE 'emails' END, a.id, a.contact_id, a.deal_id, a.occurred_at FROM activities a
      WHERE a.occurred_at < ${toIso}::timestamptz
        AND ((${counted("emails")} AND ${outboundEmail("a")}) OR (${counted("linkedin")} AND ${linkedinSent("a")}))
    ), first AS (
      -- Each person's first touch once they were a lead, none about a test record (asked here, of the
      -- few rows left, rather than of every activity ever, which made the plan dear enough to compile).
      SELECT DISTINCT ON (t.contact_id) t.* FROM touch t JOIN lead_from lf ON lf.contact_id = t.contact_id AND t.at >= lf.since
      WHERE NOT ${touchesTestRecord(sql`t.contact_id`, sql`t.deal_id`)}
      ORDER BY t.contact_id, t.at, t.channel, t.id
    ), inside AS (
      -- Who made it: a call's rep, an email's sender (as sentEmailsCte reads it), a message's logger.
      SELECT f.*, CASE f.channel WHEN 'calls' THEN (SELECT oc.owner_id FROM calls oc WHERE oc.id = f.id)
        WHEN 'emails' THEN ${emailSender("oa")} ELSE oa.actor_user_id END AS by
      FROM first f LEFT JOIN activities oa ON oa.id = f.id AND f.channel <> 'calls'
      WHERE f.at >= ${from.toISOString()}::timestamptz OFFSET 0
    )
    SELECT i.channel, i.at, l.id AS lead_id, COALESCE(nullif(trim(concat_ws(' ', ct.first_name, ct.last_name)), ''), co.name, l.id) AS name
    FROM inside i
    CROSS JOIN LATERAL (SELECT ${touchSide(sql`i.contact_id`, sql`i.deal_id`, sql`i.at`)} AS side OFFSET 0) s
    JOIN LATERAL (SELECT ol.id, ol.company_id, ol.contact_id, ol.location FROM leads ol WHERE ol.contact_id = i.contact_id AND ol.created_at <= i.at AND NOT ${isTestLead(sql`ol.id`)}
      ORDER BY ol.created_at DESC, ol.id DESC LIMIT 1) l ON TRUE
    LEFT JOIN contacts ct ON ct.id = i.contact_id
    LEFT JOIN companies co ON co.id = COALESCE(l.company_id, ct.company_id)
    WHERE s.side = 'outreach' AND ${ownedBy(sql`i.by`, ownerId)} AND ${leadInCountries("l", country)}
    ORDER BY i.at, l.id`);
  return rows.map((r) => ({ leadId: String(r.lead_id), name: String(r.name), at: new Date(r.at as string), channel: r.channel as OutreachChannel }));
}

/** One meeting booked: its first lead, every person in it, when it was booked, when it sits (null: no meeting added), and its side. */
interface MeetingBooking { leadId: string; name: string; at: Date; sitsAt: Date | null; side: TouchSide }
/**
 * The side of a meeting booked at `at` for the person of lead `l` (Bastian and
 * Corwin). Unattributed: they had no lead yet (an inbound booking, as a
 * call to them then would be). Pipeline: they were on an open opportunity or
 * had a lead converted (the Orchid Brokers case), or had another meeting
 * in the Meetings box still due then: booked before it, starting after it,
 * and not decided by then. Otherwise outreach, so a lead whose stage still
 * says Discovery booked from a booking that fell through, with nothing still
 * due, books from outreach again (the example: booked in August,
 * declined in September, never moved back). Read from what was live when the
 * meeting was booked, never from the stage, which calls still go by
 * (`touchSide`).
 */
function bookingSide(meetingId: SQL, at: SQL): SQL {
  return sql`CASE
    WHEN NOT EXISTS (SELECT 1 FROM leads own WHERE own.contact_id = l.contact_id AND own.created_at < ${at} AND NOT ${isTestLead(sql`own.id`)}) THEN 'unattributed'
    WHEN EXISTS (
      SELECT 1 FROM deals od
      WHERE od.created_at <= ${at} AND (od.status = 'open' OR COALESCE(od.won_at, od.lost_at) > ${at}) AND NOT ${isTestDeal(sql`od.id`)}
        AND (od.contact_id = l.contact_id
          OR EXISTS (SELECT 1 FROM deal_contacts odc WHERE odc.deal_id = od.id AND odc.contact_id = l.contact_id AND odc.created_at <= ${at})
          OR EXISTS (SELECT 1 FROM leads oql WHERE oql.qualified_deal_id = od.id AND oql.contact_id = l.contact_id
            AND COALESCE(oql.qualified_at, od.created_at) <= ${at})))
      OR EXISTS (
        SELECT 1 FROM leads cl WHERE cl.contact_id = l.contact_id AND cl.status = ${stageSql("converted")} AND cl.qualified_at <= ${at} AND NOT ${isTestLead(sql`cl.id`)})
      OR EXISTS (
        SELECT 1 FROM discovery_meetings due
        WHERE due.id <> ${meetingId} AND (due.contact_id = l.contact_id OR due.lead_id = l.id)
          AND due.booked_at < ${at} AND due.scheduled_at > ${at} AND (due.decided_at IS NULL OR due.decided_at > ${at}))
    THEN 'pipeline'
    ELSE 'outreach' END`;
}

/**
 * Meetings booked in [from, to), each on its side (Bastian:
 * "meetings booked in the period regardless of the date they sit ... split
 * these into outreach and pipeline too"): every meeting booked then, sided by
 * `bookingSide`, and leads moved into Discovery booked (or straight to
 * Discovery sat) then from a working stage with no meeting, sided by
 * `touchSide` just before (the Orchid Brokers case, on an opportunity, is the
 * pipeline's). Each booking counts, so a rebook after a meeting fell through
 * is a booking of its own; a reschedule is the meeting it moved, never a new
 * booking; a meeting known only from having happened (booked when it started:
 * a recording, or a person saying it happened) has no booking day and is
 * none; and a move counts only for a lead with no meeting booked in the dates
 * and none booked by then still to come (the move that records a meeting is
 * that meeting's booking). By the lead's
 * owner. A meeting counts once however many of its people were booked
 * (`meetingKey`, Bastian), at its first booking, naming them all, and
 * is the pipeline's when any of them was, as an email to several people is; a
 * lead booked with no meeting added is a meeting of its own. Dated the day it
 * was booked, never the day it sits (Bastian): booked today for three
 * months ahead counts today, and in the Meetings section only once its own
 * date comes (`datedMeetings`).
 */
export async function meetingBookings(
  db: DbOrTx,
  { from, to, ownerId, leadSource, country }: Window & { leadSource?: string | readonly string[] | null; country?: readonly string[] },
): Promise<MeetingBooking[]> {
  const inside = (column: SQL) => sql`${column} >= ${from.toISOString()}::timestamptz AND ${column} < ${to.toISOString()}::timestamptz`;
  const rows = await db.execute<Record<string, unknown>>(sql`
    WITH booked AS (
      -- A reschedule is the meeting it moved, never a new booking.
      SELECT dm.* FROM discovery_meetings dm
      WHERE dm.lead_id IS NOT NULL AND ${inside(sql`dm.booked_at`)} AND dm.booked_at <> dm.scheduled_at
        AND NOT EXISTS (SELECT 1 FROM discovery_meetings moved WHERE moved.rescheduled_to_id = dm.id)
    ), booking AS (
      SELECT bm.lead_id, bm.booked_at AS at, bm.id AS meeting_id, bm.google_event_id, bm.company_id, bm.scheduled_at FROM booked bm
      UNION ALL
      -- A move into Discovery booked (or straight to Discovery sat, as Lead progress reads it) from a working
      -- stage is a booking of its own only when no meeting of the lead's was booked in the dates (those are its
      -- bookings) and none booked by then was still to come (the move records that meeting's booking).
      SELECT a.entity_id, a.created_at, NULL, NULL, NULL, NULL FROM audit_events a
      WHERE a.entity_type = 'lead' AND a.action = 'lead.stage_changed' AND a.after->>'status' IN (${stageSql("meeting_booked")}, ${stageSql("meeting_held")})
        AND COALESCE(a.before->>'status', ${stageSql("start")}) NOT IN (${legacyDiscoverySql}, ${stageSql("meeting_booked")}, ${stageSql("meeting_held")}, ${stageSql("converted")})
        AND a.after->>'earlierMoveMistake' IS DISTINCT FROM 'true' AND ${validAudit("a")} AND ${inside(sql`a.created_at`)}
        AND NOT EXISTS (SELECT 1 FROM booked bm WHERE bm.lead_id = a.entity_id)
        AND NOT EXISTS (SELECT 1 FROM discovery_meetings rec WHERE rec.lead_id = a.entity_id AND rec.booked_at <= a.created_at AND rec.scheduled_at > a.created_at)
    )
    SELECT l.id, b.at, b.meeting_id, b.google_event_id, b.company_id, b.scheduled_at,
      COALESCE(nullif(trim(concat_ws(' ', ct.first_name, ct.last_name)), ''), co.name, l.id) AS name,
      CASE WHEN b.meeting_id IS NULL THEN ${touchSide(sql`l.contact_id`, sql`NULL`, sql`(b.at - interval '1 millisecond')`)}
        ELSE ${bookingSide(sql`b.meeting_id`, sql`b.at`)} END AS side
    FROM booking b JOIN leads l ON l.id = b.lead_id
    LEFT JOIN contacts ct ON ct.id = l.contact_id
    LEFT JOIN companies co ON co.id = COALESCE(l.company_id, ct.company_id)
    WHERE NOT ${isTestLead(sql`l.id`)} AND ${ownedBy(sql`l.owner_id`, ownerId)}
      AND ${sourcedFrom(sql`l.lead_source`, leadSource)} AND ${leadInCountries("l", country)}
    ORDER BY b.at, l.id`);
  const meetings = new Map<string, MeetingBooking & { leads: Set<string> }>();
  for (const r of rows) {
    const at = new Date(r.at as string), name = String(r.name), lead = String(r.id), side = r.side as TouchSide;
    // Each meeting once however many of its people were booked; a lead's first move with no meeting, once.
    const key = r.meeting_id
      ? meetingKey({ id: String(r.meeting_id), googleEventId: (r.google_event_id as string | null) ?? null, companyId: (r.company_id as string | null) ?? null, scheduledAt: new Date(r.scheduled_at as string) })
      : `lead:${lead}`;
    const prior = meetings.get(key);
    if (!prior) meetings.set(key, { leadId: lead, name, at, sitsAt: r.scheduled_at ? new Date(r.scheduled_at as string) : null, side, leads: new Set([lead]) });
    else if (r.meeting_id && !prior.leads.has(lead)) {
      prior.leads.add(lead);
      prior.name = `${prior.name}, ${name}`;
      if (RANK[side] > RANK[prior.side]) prior.side = side;
    }
  }
  return [...meetings.values()].map(({ leads: _leads, ...booking }) => booking);
}

/** The meetings booked from outreach in the dates (`meetingBookings`): what the booking rates count. */
export async function outreachBookings(db: DbOrTx, window: Window): Promise<MeetingBooking[]> {
  return (await meetingBookings(db, window)).filter((b) => b.side === "outreach");
}

/** Meetings booked in the dates by side: `total` = outreach + toPipeline + unattributed, as the calls split. */
export function bookingSplit(bookings: readonly MeetingBooking[]): Split {
  const count = (side: TouchSide) => bookings.filter((b) => b.side === side).length;
  return { total: bookings.length, outreach: count("outreach"), toPipeline: count("pipeline"), unattributed: count("unattributed") };
}

/** The outreach numbers for the period, for the team or one rep. */
export async function outreachActivity(db: DbOrTx, input: Window, now = new Date()): Promise<OutreachActivity> {
  const [touches, bookings, settings, netNew] = await Promise.all([outboundTouches(db, input), meetingBookings(db, input), getSettings(db), netNewLeads(db, input)]);
  return outreachOf(touches, { counted: settings.outreachChannels, dates: datesIn(input, now).filter((date) => isWorkingDate(date)), bookings: bookingSplit(bookings), netNewLeads: netNew.length });
}
