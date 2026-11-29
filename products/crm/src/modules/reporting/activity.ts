import { and, desc, eq, inArray, sql as dsql, type SQL } from "drizzle-orm";
import { normalizeEmail } from "@/common/normalize";
import type { DbOrTx } from "@/db/client";
import { contacts, webhookDeliveries } from "@/db/schema";
import { optionList } from "@/modules/settings/option-lists";
import { normalizeArcticMeeting } from "@/modules/capture/arctic-webhook";
import { type RecallMeeting } from "@/modules/capture/validation";
import { getSettings } from "@/modules/settings/registry";
import { arcticDisplayUrl } from "@/lib/arctic-display";
import { isCallLine, type CallLine } from "@/modules/calls/lines";
import { deriveCallProcessing, type CallProcessing } from "@/modules/calls/status";
import { isTestContact, touchesTestRecord } from "@/modules/test-records/service";
import { leadMeetings, leadsInPeriod } from "./overview-progress";
import { connectedCall, outboundCalls, type OutboundCalls } from "./outbound-calls";
import { outreachBookings } from "./outreach";


export interface CallActivity {
  /**
   * Every call the filters keep, in both directions unless `direction` names
   * one: a dial only with direction outbound, so the tile says calls otherwise.
   */
  totalDials: number;
  connected: number;
  /** connected / totalDials, 0..1 */
  connectionRate: number;
  /** Talk time on every call the filters keep. */
  totalTalkSecs: number;
  /** Mean talk time per CONNECTED call, over the connected calls' talk time only. */
  avgTalkSecs: number;
  /**
   * Every booking in the window, by the day it was booked: leads that reached
   * Discovery booked there, as Lead progress counts them
   * (`leadMeetings(...).bookedAll`, owner-scoped by the lead's owner). A booking
   * is not a call: no call filter, direction included, narrows it.
   */
  meetingsBooked: number;
  /**
   * The window's outbound calls split into outreach, pipeline and unattributed
   * (`outboundCalls`, owner-scoped, no other filter): the Overview's Calls.
   */
  outreach: OutboundCalls;
  /** Meetings booked from outreach in the window, whenever they sit (`outreachBookings`): the Overview's "Meetings booked (outreach)". */
  outreachBookings: number;
  /**
   * outreachBookings / outreach dials in the window, 0..1, owner-scoped and
   * narrowed by no other filter. So this is NOT meetings / `totalDials` — see
   * {@link callActivity}. The Overview's "Booked per dial".
   */
  dialToMeeting: number;
  /** outreachBookings / answered outreach dials, 0..1. Same basis as {@link dialToMeeting}. */
  connectedToMeeting: number;
  /** all 8 outcomes, zero-filled; NOT narrowed by the outcome filter */
  byOutcome: Array<{ outcome: string; count: number }>;
}

/**
 * Call-activity metrics for the Manager view (Bastian's spec), over [from, to).
 * `ownerId` scopes to one rep (a member sees only their own); omit it for the
 * whole team (an admin/manager). `outcome` narrows the scalar tiles but never
 * the outcome breakdown, so the full distribution stays visible while filtering.
 * Rates are computed in TS with divide-by-zero guards; the outcome breakdown is
 * gap-filled over all 8 dispositions so zero-count ones still render.
 *
 * `query` is the same free-text search {@link recentCalls} takes, and it is here
 * because the tiles sit above that list: without it a search narrowed the rows
 * to 3 while "Total dials" went on reporting 412 for the whole window, and the
 * outcome chips above an empty list still carried non-zero counts.
 *
 * The two meeting rates deliberately do NOT use the filtered call counts.
 * A booking is a lead-pipeline fact scoped by window + owner only, so dividing
 * it by a call-filtered denominator mixes two populations and prints
 * percentages above 100. The rates are the Overview's (Bastian):
 * bookings from outreach over the window's outreach dials and the answered
 * ones (`outreach`), owner-scoped and nothing else; they are also clamped, so
 * a future mismatch is a flat 100% rather than 400%.
 */
export async function callActivity(
  db: DbOrTx,
  opts: {
    from: Date;
    to: Date;
    ownerId?: string;
    outcome?: string;
    direction?: string;
    campaign?: string;
    /** Same free-text search {@link recentCalls} takes; narrows the tiles with the list. */
    query?: string;
  },
): Promise<CallActivity> {
  const { from, to, ownerId, outcome, direction, campaign, query } = opts;
  // Pass the window as ISO strings + cast — the postgres-js driver serializes a
  // string cleanly, matching the rest of this module (which never binds a Date).
  const fromIso = from.toISOString();
  const toIso = to.toISOString();
  const ownerClause = ownerId ? dsql`c.owner_id = ${ownerId}` : dsql`TRUE`;
  const outcomeClause = outcome ? dsql`c.outcome = ${outcome}` : dsql`TRUE`;
  // direction + campaign narrow the whole report (scalars AND the outcome
  // breakdown) — unlike `outcome`, which narrows only the scalar tiles.
  const directionClause = direction ? dsql`c.direction = ${direction}` : dsql`TRUE`;
  const campaignClause = campaign ? dsql`c.campaign = ${campaign}` : dsql`TRUE`;
  // Character-for-character the predicate recentCalls builds, over the same two
  // joins, so a tile and the row count under it can never describe different sets.
  const q = query?.trim() ? `%${query.trim()}%` : null;
  const queryClause = q
    ? dsql`(ct.first_name ILIKE ${q} OR ct.last_name ILIKE ${q} OR c.external_number ILIKE ${q}
            OR u.email ILIKE ${q} OR c.ai_notes ILIKE ${q} OR c.transcript ILIKE ${q})`
    : dsql`TRUE`;
  // The joins are unconditional: both keys are primary keys and no column is
  // read unless `q` is set, so Postgres eliminates them from the plan when the
  // search is empty. One statement each beats two spellings of each statement.
  const searchJoins = dsql`
      LEFT JOIN contacts ct ON ct.id = c.contact_id
      LEFT JOIN users u ON u.id = c.owner_id`;
  // A call to a test record's person, or about a test deal, is no dial: every
  // count below, the outcome split and the unfiltered pair alike, leaves it out.
  const windowClause = dsql`c.started_at >= ${fromIso}::timestamptz AND c.started_at < ${toIso}::timestamptz
    AND NOT ${touchesTestRecord(dsql`c.contact_id`, dsql`c.deal_id`)}`;
  const [scalarRows, outcomeRows, meetings, outreach, outreachBooked, outcomeItems] = await Promise.all([
    db.execute(dsql`
      SELECT
        COUNT(*)::int AS dials,
        COUNT(*) FILTER (WHERE ${connectedCall()})::int AS connected,
        -- Talk is on answered calls, as on the Overview: a no-answer's seconds are ringing or voicemail.
        COALESCE(SUM(c.talk_time_sec) FILTER (WHERE ${connectedCall()}), 0)::int AS talk_secs,
        COALESCE(SUM(c.talk_time_sec) FILTER (WHERE ${connectedCall()}), 0)::int AS connected_talk_secs
      FROM calls c${searchJoins}
      WHERE ${windowClause}
        AND ${ownerClause}
        AND ${outcomeClause}
        AND ${directionClause}
        AND ${campaignClause}
        AND ${queryClause}
    `),
    db.execute(dsql`
      SELECT c.outcome, COUNT(*)::int AS count
      FROM calls c${searchJoins}
      WHERE ${windowClause}
        AND ${ownerClause}
        AND ${directionClause}
        AND ${campaignClause}
        AND ${queryClause}
      GROUP BY c.outcome
    `),
    // "Meetings booked" is the Overview's count (Bastian): leads that
    // reached Discovery booked in the window, once each, a booking a later stage
    // implies included, by the lead's owner. A booking is not a call, so no call
    // filter narrows it, direction included.
    leadsInPeriod(db, { from, to, ownerId, mode: "cumulative" }).then((leads) => leadMeetings(leads).bookedAll),
    // The rates' basis: the window's outreach dials, owner-scoped, no other filter.
    outboundCalls(db, { from, to, ownerId }),
    outreachBookings(db, { from, to, ownerId }).then((rows) => rows.length),
    optionList(db, "call_outcome"),
  ]);

  const s = (scalarRows as unknown as Array<Record<string, unknown>>)[0] ?? {};
  const dials = Number(s.dials ?? 0);
  const connected = Number(s.connected ?? 0);
  const talkSecs = Number(s.talk_secs ?? 0);
  // Clamped: a rate is a share of its denominator, and a tile reading 400% is
  // a bug report nobody files. 100% is the honest ceiling for both of these.
  const rate = (num: number, den: number) => (den > 0 ? Math.min(1, num / den) : 0);

  const counts = new Map<string, number>();
  for (const r of outcomeRows as unknown as Array<Record<string, unknown>>) {
    if (r.outcome != null) counts.set(String(r.outcome), Number(r.count));
  }

  return {
    totalDials: dials,
    connected,
    connectionRate: rate(connected, dials),
    totalTalkSecs: talkSecs,
    avgTalkSecs: connected > 0 ? Math.round(Number(s.connected_talk_secs ?? 0) / connected) : 0,
    meetingsBooked: meetings,
    outreach,
    outreachBookings: outreachBooked,
    dialToMeeting: rate(outreachBooked, outreach.made),
    connectedToMeeting: rate(outreachBooked, outreach.connected),
    // Every outcome on the instance's list, in its order (Decision 5): one an admin added counts too.
    byOutcome: outcomeItems.map((o) => ({ outcome: o.key, count: counts.get(o.key) ?? 0 })),
  };
}

interface RecentCall {
  id: string;
  direction: string;
  externalNumber: string | null;
  /** null when the number didn't match a known contact ("not in contacts"). */
  contactId: string | null;
  contactName: string | null;
  /** Which of the person's numbers the call reached, when it was linked by number. */
  via: CallLine | null;
  outcome: string | null;
  connected: boolean;
  talkTimeSec: number;
  startedAt: string;
  agentEmail: string | null;
  transcript: string | null;
  notes: string | null;
  recordingUrl: string | null;
  /** Transcription/analysis pipeline status for the list's progress indicator. */
  processing: CallProcessing;
}

/**
 * The individual calls behind the Call Activity tiles, newest first. Same
 * window/scope/outcome filters as {@link callActivity}. Unmatched calls (no
 * contact) are included — the UI tags them "not in contacts" — so every logged
 * dial is visible, not just the ones that matched a contact, except calls to or
 * about a test record, which the tiles above leave out too.
 */
export async function recentCalls(
  db: DbOrTx,
  opts: {
    from: Date;
    to: Date;
    ownerId?: string;
    outcome?: string;
    direction?: string;
    /** Free-text search across contact name, number, agent, AI notes and transcript. */
    query?: string;
    limit?: number;
    offset?: number;
    /** Whether the AI notes/signals stage runs — drives "analyzing" vs "ready". */
    signalExtractionOn?: boolean;
  },
): Promise<{ rows: RecentCall[]; total: number }> {
  const {
    from, to, ownerId, outcome, direction, query,
    limit = 25, offset = 0, signalExtractionOn = false,
  } = opts;
  const fromIso = from.toISOString();
  const toIso = to.toISOString();
  const ownerClause = ownerId ? dsql`c.owner_id = ${ownerId}` : dsql`TRUE`;
  const outcomeClause = outcome ? dsql`c.outcome = ${outcome}` : dsql`TRUE`;
  const directionClause = direction ? dsql`c.direction = ${direction}` : dsql`TRUE`;
  // The tiles above this list leave test records' calls out (callActivity), so
  // the rows under them do too: a tile and its rows describe one set.
  const realClause = dsql`NOT ${touchesTestRecord(dsql`c.contact_id`, dsql`c.deal_id`)}`;
  // Search what a rep would actually type: who, the number, the agent, and what was
  // said. Not the outcome — that column holds the enum while the UI shows a
  // translated label, and the outcome chips already filter it.
  const q = query?.trim() ? `%${query.trim()}%` : null;
  const queryClause = q
    ? dsql`(ct.first_name ILIKE ${q} OR ct.last_name ILIKE ${q} OR c.external_number ILIKE ${q}
            OR u.email ILIKE ${q} OR c.ai_notes ILIKE ${q} OR c.transcript ILIKE ${q})`
    : dsql`TRUE`;

  // LATERAL-join the call's transcribe AND signal-extraction jobs (stable keys
  // `call-transcribe:<id>` / `call-signals:<id>`) so the derived status can tell
  // "in flight" from "stuck/dead", know when analysis has settled, and estimate
  // an ETA. `ai_signals` is the analysis done-marker (notes can be empty).
  const rows = await db.execute(dsql`
    SELECT c.id, c.direction, c.external_number, c.contact_id,
           NULLIF(TRIM(ct.first_name || ' ' || ct.last_name), '') AS contact_name,
           (SELECT a.payload->>'via' FROM activities a WHERE a.id = c.activity_id) AS via,
           c.outcome, c.connected AS picked_up, ${connectedCall()} AS connected, c.talk_time_sec, c.started_at, c.ended_at, c.provider, u.email AS agent_email,
           c.transcript, c.ai_notes, c.recording_url, (c.ai_signals IS NOT NULL) AS has_signals,
           j.status AS job_status, j.attempts AS job_attempts, j.max_attempts AS job_max,
           j.run_at AS job_run_at, j.created_at AS job_created,
           s.status AS sig_status, s.attempts AS sig_attempts, s.max_attempts AS sig_max,
           s.run_at AS sig_run_at, s.created_at AS sig_created
    FROM calls c
    LEFT JOIN contacts ct ON ct.id = c.contact_id
    LEFT JOIN users u ON u.id = c.owner_id
    LEFT JOIN LATERAL (
      SELECT status, attempts, max_attempts, run_at, created_at
      FROM job_outbox
      WHERE idempotency_key = 'call-transcribe:' || c.id
      ORDER BY created_at DESC
      LIMIT 1
    ) j ON TRUE
    LEFT JOIN LATERAL (
      SELECT status, attempts, max_attempts, run_at, created_at
      FROM job_outbox
      WHERE idempotency_key = 'call-signals:' || c.id
      ORDER BY created_at DESC
      LIMIT 1
    ) s ON TRUE
    WHERE c.started_at >= ${fromIso}::timestamptz AND c.started_at < ${toIso}::timestamptz
      AND ${ownerClause}
      AND ${outcomeClause}
      AND ${directionClause}
      AND ${queryClause}
      AND ${realClause}
    -- id last so the page order is total: started_at comes from CloudTalk's
    -- second-granularity string, so two dials in the same second tie, and OFFSET
    -- over a partial order can serve one call on two pages and another on none.
    ORDER BY c.started_at DESC, c.id DESC
    LIMIT ${limit} OFFSET ${offset}
  `);

  // Same predicate set, without the LATERAL job joins — they only decorate status.
  const countRows = await db.execute<{ total: number }>(dsql`
    SELECT count(*)::int AS total
    FROM calls c
    LEFT JOIN contacts ct ON ct.id = c.contact_id
    LEFT JOIN users u ON u.id = c.owner_id
    WHERE c.started_at >= ${fromIso}::timestamptz AND c.started_at < ${toIso}::timestamptz
      AND ${ownerClause}
      AND ${outcomeClause}
      AND ${directionClause}
      AND ${queryClause}
      AND ${realClause}
  `);
  const total = Number(countRows[0]?.total ?? 0);

  const now = Date.now();
  const ms = (v: unknown): number | null =>
    v instanceof Date ? v.getTime() : v != null ? Date.parse(String(v)) : null;
  const jobFrom = (
    status: unknown,
    attempts: unknown,
    max: unknown,
    runAt: unknown,
    createdAt: unknown,
  ) =>
    status != null
      ? {
          status: String(status),
          attempts: Number(attempts ?? 0),
          maxAttempts: Number(max ?? 0),
          runAt: ms(runAt),
          createdAt: ms(createdAt),
        }
      : null;

  const mapped = (rows as unknown as Array<Record<string, unknown>>).map((r) => {
    const transcript = r.transcript != null ? String(r.transcript) : null;
    const notes = r.ai_notes != null ? String(r.ai_notes) : null;
    // Transcription follows a pickup; `connected` below is a conversation, as the tiles count.
    const processing = deriveCallProcessing({
      connected: Boolean(r.picked_up),
      hasRecording: r.recording_url != null,
      hasTranscript: transcript != null,
      hasSignals: Boolean(r.has_signals),
      signalExtractionOn,
      talkTimeSec: Number(r.talk_time_sec ?? 0),
      now,
      transcribedBySender: r.provider === "cape",
      endedAt: ms(r.ended_at),
      transcribeJob: jobFrom(r.job_status, r.job_attempts, r.job_max, r.job_run_at, r.job_created),
      signalsJob: jobFrom(r.sig_status, r.sig_attempts, r.sig_max, r.sig_run_at, r.sig_created),
    });
    return {
      id: String(r.id),
      direction: String(r.direction),
      externalNumber: r.external_number != null ? String(r.external_number) : null,
      contactId: r.contact_id != null ? String(r.contact_id) : null,
      contactName: r.contact_name != null ? String(r.contact_name) : null,
      via: isCallLine(r.via) ? r.via : null,
      outcome: r.outcome != null ? String(r.outcome) : null,
      connected: Boolean(r.connected),
      talkTimeSec: Number(r.talk_time_sec ?? 0),
      startedAt:
        r.started_at instanceof Date ? r.started_at.toISOString() : String(r.started_at),
      agentEmail: r.agent_email != null ? String(r.agent_email) : null,
      transcript,
      notes,
      recordingUrl: r.recording_url != null ? String(r.recording_url) : null,
      processing,
    };
  });
  return { rows: mapped, total };
}

interface RecentMeeting {
  meetingId: string;
  title: string;
  platform: string | null;
  startedAt: string;
  durationMinutes: number;
  /** Display names (or emails) of every attendee. */
  attendees: string[];
  /** How many attendees were external (the ones we try to match to contacts). */
  externalCount: number;
  /** External attendees that matched a CRM contact — empty means "not linked". */
  matched: Array<{ contactId: string; contactName: string | null }>;
  summaryTldr: string | null;
  /** The meeting's AI notes for display: TL;DR + decisions + action items + topics. */
  notes: string | null;
  transcript: string | null;
  arcticUrl: string | null;
}

/**
 * Every Arctic meeting the CRM received in the window, newest meeting first —
 * matched to a contact or not. A meeting only lands on a contact's timeline when
 * an external attendee already exists as a contact (see processRecallMeeting);
 * meetings with unknown attendees would otherwise be invisible, so this reads the
 * ingest log directly and is the one place they all surface (the calls-report
 * sibling to {@link recentCalls}). ponytail: reads webhook_deliveries rather than
 * a dedicated meetings table — low volume; add a table only if we need to join
 * meetings to deals or paginate past this window.
 */
/**
 * Meetings within a window, searchable and paged.
 *
 * These still come from `webhook_deliveries` rather than a meetings table (see the
 * note above). That shapes how paging works: malformed payloads are dropped during
 * parsing, so a SQL OFFSET/COUNT would disagree with what's actually displayable.
 * Instead we narrow in SQL (window + a `payload::text` match for search — cheap and
 * index-free but it only has to survive Arctic volumes), then assemble and page in
 * TS, so `total` always equals the number of meetings a user can really page through.
 * `SCAN_CAP` bounds the worst case; if meetings ever outgrow it, that's the trigger
 * for the dedicated table the note anticipates.
 *
 * The window is the MEETING's own date, not the delivery's `received_at`. The list
 * is labelled, sorted and read as "meetings in this period", so selecting by arrival
 * time meant a backfill — Arctic replaying a month of meetings today — filed every
 * one of them under today's heading, and a meeting held in the period but delivered
 * after it was simply missing. `startedAt` is ISO-8601 UTC in both payload shapes
 * (the contract's `z.string().datetime()` admits no offset), so comparing it as text
 * against ISO bounds is exact, needs no cast — and, unlike `::timestamptz`, cannot
 * throw the whole report on one malformed delivery.
 */
const MEETING_SCAN_CAP = 500;

/**
 * Parse stored Arctic deliveries into meetings, skipping the unparseable.
 *
 * Both payload shapes, not one: Arctic's contract sender emits `id`/`sourceUrl`
 * while the older stored shape has `meetingId`/`recallUrl`. Reading only the
 * older one dropped every contract-shaped meeting out of this report — and
 * silently, because `total` is recounted from the survivors, so the badge, the
 * pager and the cap all agreed with each other. The ingest worker has always
 * gone through the normalizer, which is why those meetings reached a contact's
 * timeline and never the report that claims to list them all.
 *
 * The normalizer throws on a payload that is neither shape; that is the "skip
 * malformed" case (a failed delivery), so it stays a skip rather than a 500.
 * Split out from the DB read so both shapes can be pinned by a unit test.
 */
export function parseMeetingDeliveries(payloads: unknown[]): RecallMeeting[] {
  return payloads.flatMap((payload) => {
    try {
      return [normalizeArcticMeeting(payload)];
    } catch {
      return [];
    }
  });
}

export async function recentMeetings(
  db: DbOrTx,
  opts: {
    from: Date;
    to: Date;
    limit?: number;
    offset?: number;
    query?: string;
    /** true = only meetings matched to a contact; false = only the unmatched. */
    linked?: boolean;
    /** Arctic's platform string, e.g. "zoom" / "google_meet" / "teams". */
    platform?: string;
    /** The organizer's email. A meeting has no owner column; this is the nearest. */
    organizer?: string;
    /** What the meeting produced: "actions" = decisions or action items, "none" = neither. */
    outcome?: "actions" | "none";
    /** Length bucket: short, medium or long, by `meeting_length_minutes`. */
    length?: "short" | "medium" | "long";
  },
): Promise<{
  rows: RecentMeeting[];
  total: number;
  scanCapped: boolean;
  /** Every platform in the window, whatever the current filters — the chip row. */
  platforms: string[];
  /** Every organizer in the window, whatever the current filters — the picker. */
  organizers: string[];
  /** Meetings per platform over the window, unfiltered — the breakdown chart. */
  byPlatform: Array<{ platform: string; count: number }>;
  /**
   * The contact-match split, over everything these filters match EXCEPT
   * `linked` itself. A split drawn over its own filter is a bar that reads
   * 100% whichever half you picked, which is the same trap the platform chips
   * fell into; so the two always add up to the set you would see with the
   * match filter cleared.
   */
  linkedCount: number;
  unlinkedCount: number;
  /** Minutes across the meetings `total` counts. */
  totalMinutes: number;
}> {
  const { from, to, limit = 25, offset = 0 } = opts;
  const { query, linked, platform, organizer, outcome, length } = opts;
  const { meetingLengthMinutes } = await getSettings(db);
  const q = query?.trim() ? `%${query.trim()}%` : null;
  const startedAt = dsql`${webhookDeliveries.payload}->>'startedAt'`;
  const windowClause = and(
    eq(webhookDeliveries.source, "recall"),
    dsql`${startedAt} >= ${from.toISOString()}`,
    dsql`${startedAt} < ${to.toISOString()}`,
  );
  const [rows, platformRows] = await Promise.all([
    db
      .select({ payload: webhookDeliveries.payload })
      .from(webhookDeliveries)
      .where(
        and(
          windowClause,
          ...(q ? [dsql`${webhookDeliveries.payload}::text ILIKE ${q}`] : []),
          // Platform is a scalar in the payload, so it narrows in SQL — before
          // the scan cap rather than after it, which is the difference between a
          // filter and a filter over a truncated window.
          ...(platform ? [dsql`${webhookDeliveries.payload}->>'platform' = ${platform}`] : []),
          // Same reasoning for the organizer: a scalar, so it narrows before the
          // cap rather than after it.
          ...(organizer
            ? [dsql`${webhookDeliveries.payload}->>'organizerEmail' = ${organizer}`]
            : []),
        ),
      )
      // id last so the scan is a total order. Paging happens in JS below, but each
      // page is its own request and so its own execution of this query: without a
      // tiebreaker a delivery tied on started_at can fall inside the cap on one
      // page and outside it on the next, or simply swap sides of a slice boundary.
      .orderBy(dsql`${startedAt} DESC`, desc(webhookDeliveries.id))
      .limit(MEETING_SCAN_CAP),
    // The pickers describe the PERIOD, so this deliberately drops every filter —
    // including the platform and organizer ones. Built from the returned rows
    // instead, choosing "teams" narrowed the list to Teams and then offered
    // "All | teams", which made every other platform reachable only by going
    // back through All. Grouped rather than DISTINCT because the counts draw
    // the breakdown chart, and one grouped read costs what the distinct did.
    // It also sees past the scan cap, which slicing the rows cannot.
    db
      .select({
        platform: dsql<string | null>`${webhookDeliveries.payload}->>'platform'`,
        organizer: dsql<string | null>`${webhookDeliveries.payload}->>'organizerEmail'`,
        count: dsql<number>`count(*)::int`,
      })
      .from(webhookDeliveries)
      .where(windowClause)
      .groupBy(
        dsql`${webhookDeliveries.payload}->>'platform'`,
        dsql`${webhookDeliveries.payload}->>'organizerEmail'`,
      ),
  ]);

  // One pass over the grouped rows for both pickers and the chart. The counts
  // are deliveries, not parsed meetings, so a payload this report cannot read
  // still shows in the breakdown — a gap between the chart and the list beats a
  // platform that is missing from the picker because one delivery was bad.
  const platformTotals = new Map<string, number>();
  const organizerNames = new Set<string>();
  for (const row of platformRows) {
    if (row.platform) {
      platformTotals.set(row.platform, (platformTotals.get(row.platform) ?? 0) + row.count);
    }
    if (row.organizer) organizerNames.add(row.organizer);
  }

  // What a meeting produced and how long it ran are both in the payload, and
  // both stay out of SQL: `->>` hands back text, so a comparison needs a cast,
  // and a cast throws the whole report on one malformed delivery — the reason
  // the window compares ISO strings rather than timestamps. Parsing has already
  // dropped those payloads, so filtering here is the cheap, safe side of the
  // line. Like `linked` below, this narrows the whole scanned window rather
  // than a page, so `total` still counts what a reader can page through.
  const meetings = parseMeetingDeliveries(rows.map((r) => r.payload)).filter(
    (m) =>
      (outcome === undefined || meetingProduced(m) === (outcome === "actions")) &&
      meetingLengthMatches(m.durationSec, length, meetingLengthMinutes),
  );

  // One batched contact lookup for all external attendees across all meetings.
  const externalEmails = [
    ...new Set(
      meetings.flatMap((m) =>
        m.attendees
          .filter((a) => a.external)
          .map((a) => normalizeEmail(a.email))
          .filter((e): e is string => Boolean(e)),
      ),
    ),
  ];
  const contactRows = externalEmails.length
    ? await db
        .select({
          id: contacts.id,
          email: contacts.normalizedEmail,
          firstName: contacts.firstName,
          lastName: contacts.lastName,
        })
        .from(contacts)
        // A test record's person is no match: a test contact that carries a
        // colleague's own address made the team's internal meetings read as
        // linked to a client.
        .where(and(inArray(contacts.normalizedEmail, externalEmails), dsql`NOT ${isTestContact(contacts.id)}`))
    : [];

  const assembled = assembleRecentMeetings(meetings, contactRows);
  // `linked` is the one filter that cannot be pushed into SQL: the contact match
  // is resolved by the query above, which runs AFTER the scan. So it narrows the
  // assembled list, and `total` is recomputed from the narrowed one — the pager
  // stays honest even though the SQL count would not.
  const linkedCount = assembled.filter((m) => m.matched.length > 0).length;
  const filtered =
    linked === undefined ? assembled : assembled.filter((m) => (m.matched.length > 0) === linked);
  return {
    rows: filtered.slice(offset, offset + limit),
    total: filtered.length,
    // The scan is capped and ordered by meeting date, so a full page means the
    // window may be truncated. The UI says so rather than implying the list is
    // the whole estate.
    scanCapped: rows.length >= MEETING_SCAN_CAP,
    platforms: [...platformTotals.keys()].sort(),
    organizers: [...organizerNames].sort(),
    byPlatform: [...platformTotals].map(([name, count]) => ({ platform: name, count })),
    linkedCount,
    unlinkedCount: assembled.length - linkedCount,
    totalMinutes: filtered.reduce((sum, m) => sum + m.durationMinutes, 0),
  };
}

/**
 * Did the meeting leave anything behind — a decision or an action item?
 *
 * Exported for the same reason {@link assembleRecentMeetings} is: the two
 * payload-side filters are the half of {@link recentMeetings} a test can reach
 * without a database.
 */
export function meetingProduced(m: RecallMeeting): boolean {
  return Boolean(m.summary?.decisions?.length || m.summary?.actionItems?.length);
}

/** Under `short` minutes / up to `long` / from `long` (`meeting_length_minutes`, default 15 and 45). No bucket means every length. */
export function meetingLengthMatches(seconds: number, length?: "short" | "medium" | "long", minutes = { short: 15, long: 45 }): boolean {
  if (!length) return true;
  if (length === "short") return seconds < minutes.short * 60;
  if (length === "medium") return seconds >= minutes.short * 60 && seconds < minutes.long * 60;
  return seconds >= minutes.long * 60;
}

export type MeetingContactRow = {
  id: string;
  email: string | null;
  firstName: string;
  lastName: string;
};

/**
 * Pure half of {@link recentMeetings}: map parsed meetings to the view shape,
 * link each external attendee to its contact (by normalized email), and sort
 * newest-meeting first. Split out from the DB reads so the match + sort logic is
 * unit-testable without a database.
 */
export function assembleRecentMeetings(
  meetings: RecallMeeting[],
  contactRows: MeetingContactRow[],
): RecentMeeting[] {
  const byEmail = new Map(contactRows.map((c) => [c.email, c]));
  return meetings
    .map((m) => {
      const externals = m.attendees.filter((a) => a.external);
      const matched = externals
        .map((a) => byEmail.get(normalizeEmail(a.email) ?? ""))
        .filter((c): c is MeetingContactRow => Boolean(c))
        .map((c) => ({
          contactId: c.id,
          contactName: [c.firstName, c.lastName].filter(Boolean).join(" ") || null,
        }));
      // Compose the meeting's AI notes for display (Arctic's summary is the AI
      // output): TL;DR, then decisions, action items, and topics when present.
      const s = m.summary;
      const noteParts: string[] = [];
      if (s?.tldr?.trim()) noteParts.push(s.tldr.trim());
      if (s?.decisions?.length) noteParts.push("Decisions: " + s.decisions.join("; "));
      if (s?.actionItems?.length) {
        noteParts.push(
          "Action items: " +
            s.actionItems.map((a) => (a.owner ? `${a.text} (${a.owner})` : a.text)).join("; "),
        );
      }
      if (s?.topics?.length) noteParts.push("Topics: " + s.topics.join(", "));
      return {
        meetingId: m.meetingId,
        title: m.title,
        platform: m.platform ?? null,
        startedAt: m.startedAt,
        durationMinutes: Math.max(1, Math.round(m.durationSec / 60)),
        attendees: m.attendees.map((a) => a.name || a.email),
        externalCount: externals.length,
        matched,
        summaryTldr: m.summary?.tldr?.slice(0, 500) || null,
        notes: noteParts.length ? noteParts.join("\n").slice(0, 4000) : null,
        transcript: m.transcript ?? null,
        arcticUrl: m.recallUrl ? arcticDisplayUrl(m.recallUrl) : null,
      };
    })
    .sort((a, b) => (a.startedAt < b.startedAt ? 1 : -1));
} 
