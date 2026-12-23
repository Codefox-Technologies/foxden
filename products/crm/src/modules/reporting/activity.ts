import { and, desc, eq, inArray, sql as dsql } from "drizzle-orm";
import { normalizeEmail } from "@/common/normalize";
import type { DbOrTx } from "@/db/client";
import { contacts, webhookDeliveries } from "@/db/schema";
import { optionList } from "@/modules/settings/option-lists";
import { normalizeArcticMeeting } from "@/modules/capture/arctic-webhook";
import { type RecallMeeting } from "@/modules/capture/validation";
import { arcticDisplayUrl } from "@/lib/arctic-display";
import { isCallLine, type CallLine } from "@/modules/calls/lines";
import { deriveCallProcessing, type CallProcessing } from "@/modules/calls/status";
import { isTestContact, touchesTestRecord } from "@/modules/test-records/service";
import { leadMeetings, leadsInPeriod } from "./overview-progress";
import { connectedCall, outboundCalls, type OutboundCalls } from "./outbound-calls";
import { outreachBookings } from "./outreach";


export interface CallActivity {
  /**
   * Every call the filters keep, in both directions unless `direction` names one: a dial only with direction
   * outbound.
   */
  totalDials: number;
  connected: number;
  /** connected / totalDials, 0..1 */
  connectionRate: number;
  /** On every call the filters keep. */
  totalTalkSecs: number;
  /** Mean per connected call, over the connected calls' talk time only. */
  avgTalkSecs: number;
  /**
   * By the day each was booked (`leadMeetings(...).bookedAll`), scoped by the lead's owner. A booking is not
   * a call, so no call filter narrows it, direction included.
   */
  meetingsBooked: number;
  /**
   * The window's outbound calls split by side (`outboundCalls`), scoped by owner and no other filter: the
   * Overview's Calls.
   */
  outreach: OutboundCalls;
  /** Whenever they sit (`outreachBookings`): the Overview's "Meetings booked (outreach)". */
  outreachBookings: number;
  /**
   * outreachBookings / outreach dials, 0..1, scoped by owner and no other filter. Not meetings /
   * `totalDials`; see {@link callActivity}.
   */
  dialToMeeting: number;
  /** outreachBookings / answered outreach dials, 0..1, on the same basis. */
  connectedToMeeting: number;
  /** every outcome on the list, zero-filled; NOT narrowed by the outcome filter */
  byOutcome: Array<{ outcome: string; count: number }>;
}

/**
 * Over [from, to). `ownerId` scopes to one rep; omit it for the team. `outcome` narrows the scalar tiles
 * but never the outcome breakdown. `query` is the same search {@link recentCalls} takes, so the tiles and
 * the list under them describe one set. The two meeting rates deliberately ignore the call filters: a
 * booking is scoped by window and owner only, so a call-filtered denominator would mix two populations.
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
    /** The same search {@link recentCalls} takes. */
    query?: string;
  },
): Promise<CallActivity> {
  const { from, to, ownerId, outcome, direction, campaign, query } = opts;
  // ISO strings with a cast, never a bound Date: the postgres-js driver serializes a string cleanly.
  const fromIso = from.toISOString();
  const toIso = to.toISOString();
  const ownerClause = ownerId ? dsql`c.owner_id = ${ownerId}` : dsql`TRUE`;
  const outcomeClause = outcome ? dsql`c.outcome = ${outcome}` : dsql`TRUE`;
  // direction and campaign narrow the scalars and the outcome breakdown; `outcome` narrows only the scalars.
  const directionClause = direction ? dsql`c.direction = ${direction}` : dsql`TRUE`;
  const campaignClause = campaign ? dsql`c.campaign = ${campaign}` : dsql`TRUE`;
  // Must be the exact predicate recentCalls builds, over the same two joins, so a tile and the row count
  // under it describe one set.
  const q = query?.trim() ? `%${query.trim()}%` : null;
  const queryClause = q
    ? dsql`(ct.first_name ILIKE ${q} OR ct.last_name ILIKE ${q} OR c.external_number ILIKE ${q}
            OR u.email ILIKE ${q} OR c.ai_notes ILIKE ${q} OR c.transcript ILIKE ${q})`
    : dsql`TRUE`;
  // Unconditional: both keys are primary keys and no column is read unless `q` is set, so Postgres drops the
  // joins from the plan.
  const searchJoins = dsql`
      LEFT JOIN contacts ct ON ct.id = c.contact_id
      LEFT JOIN users u ON u.id = c.owner_id`;
  // A call to a test record's person, or about a test deal, is left out of every count below.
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
    // The Overview's count: leads that reached Discovery booked in the window, once each, by the lead's owner.
    // No call filter narrows it.
    leadsInPeriod(db, { from, to, ownerId, mode: "cumulative" }).then((leads) => leadMeetings(leads).bookedAll),
    // The rates' basis: the window's outreach dials, scoped by owner, no other filter.
    outboundCalls(db, { from, to, ownerId }),
    outreachBookings(db, { from, to, ownerId }).then((rows) => rows.length),
    optionList(db, "call_outcome"),
  ]);

  const s = (scalarRows as unknown as Array<Record<string, unknown>>)[0] ?? {};
  const dials = Number(s.dials ?? 0);
  const connected = Number(s.connected ?? 0);
  const talkSecs = Number(s.talk_secs ?? 0);
  // Clamped to 100%: a rate is a share of its denominator.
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
    // Every outcome on the instance's list, in its order.
    byOutcome: outcomeItems.map((o) => ({ outcome: o.key, count: counts.get(o.key) ?? 0 })),
  };
}

interface RecentCall {
  id: string;
  direction: string;
  externalNumber: string | null;
  /** null when the number matched no contact. */
  contactId: string | null;
  contactName: string | null;
  /** When it was linked by number. */
  via: CallLine | null;
  outcome: string | null;
  connected: boolean;
  talkTimeSec: number;
  startedAt: string;
  agentEmail: string | null;
  transcript: string | null;
  notes: string | null;
  recordingUrl: string | null;
  processing: CallProcessing;
}

/**
 * Newest first, with the same filters as {@link callActivity}. Calls with no contact are included; calls
 * to or about a test record are not, as in the tiles.
 */
export async function recentCalls(
  db: DbOrTx,
  opts: {
    from: Date;
    to: Date;
    ownerId?: string;
    outcome?: string;
    direction?: string;
    /** Over contact name, number, agent, AI notes and transcript. */
    query?: string;
    limit?: number;
    offset?: number;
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
  // The tiles above this list leave test records' calls out, so the rows must too.
  const realClause = dsql`NOT ${touchesTestRecord(dsql`c.contact_id`, dsql`c.deal_id`)}`;
  // Not the outcome: that column holds a key while the UI shows a label.
  const q = query?.trim() ? `%${query.trim()}%` : null;
  const queryClause = q
    ? dsql`(ct.first_name ILIKE ${q} OR ct.last_name ILIKE ${q} OR c.external_number ILIKE ${q}
            OR u.email ILIKE ${q} OR c.ai_notes ILIKE ${q} OR c.transcript ILIKE ${q})`
    : dsql`TRUE`;

  // The jobs' stable keys (`call-transcribe:<id>`, `call-signals:<id>`) tell "in flight" from "stuck".
  // `ai_signals` marks analysis as done: notes can be empty.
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

  // The same predicates, without the job joins, which only decorate status.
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
  attendees: string[];
  /** The ones matched to contacts. */
  externalCount: number;
  /** Empty means not linked. */
  matched: Array<{ contactId: string; contactName: string | null }>;
  summaryTldr: string | null;
  notes: string | null;
  transcript: string | null;
  arcticUrl: string | null;
}

/**
 * Every meeting Arctic sent in the window, matched to a contact or not, newest first. Read from
 * webhook_deliveries, because a meeting with unknown attendees is on no timeline.
 */
/**
 * Malformed payloads are dropped while parsing, so a SQL OFFSET or COUNT would disagree with what can be
 * shown: SQL narrows, then paging and `total` are in TS, within the scan cap. The window is the meeting's
 * own date, not `received_at`, or a replayed month would all be filed under today. `startedAt` is ISO-8601
 * UTC in both payload shapes, so comparing it as text is exact and, unlike `::timestamptz`, cannot throw
 * the report on one malformed delivery.
 */
const MEETING_SCAN_CAP = 500;

/**
 * Reads both payload shapes (`id`/`sourceUrl` and the older `meetingId`/`recallUrl`): `total` is recounted
 * from what parsed, so a dropped shape would go unnoticed. A payload that is neither is skipped, not a
 * 500.
 */
function parseMeetingDeliveries(payloads: unknown[]): RecallMeeting[] {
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
    /** The ones a lead can be made of. */
    external?: boolean;
    /** "zoom", "google_meet", "teams". */
    platform?: string;
  },
): Promise<{
  rows: RecentMeeting[];
  total: number;
  scanCapped: boolean;
}> {
  const { from, to, limit = 25, offset = 0 } = opts;
  const { query, linked, external, platform } = opts;
  const q = query?.trim() ? `%${query.trim()}%` : null;
  const startedAt = dsql`${webhookDeliveries.payload}->>'startedAt'`;
  const windowClause = and(
    eq(webhookDeliveries.source, "recall"),
    dsql`${startedAt} >= ${from.toISOString()}`,
    dsql`${startedAt} < ${to.toISOString()}`,
  );
  const rows = await db
      .select({ payload: webhookDeliveries.payload })
      .from(webhookDeliveries)
      .where(
        and(
          windowClause,
          ...(q ? [dsql`${webhookDeliveries.payload}::text ILIKE ${q}`] : []),
          // In SQL, so it narrows before the scan cap rather than after it.
          ...(platform ? [dsql`${webhookDeliveries.payload}->>'platform' = ${platform}`] : []),
        ),
      )
      // id last so the scan is a total order: each page is its own run of this query, and a tie could swap sides
      // of a page or of the cap.
      .orderBy(dsql`${startedAt} DESC`, desc(webhookDeliveries.id))
      .limit(MEETING_SCAN_CAP);

  const meetings = parseMeetingDeliveries(rows.map((r) => r.payload));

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
        // A test record's person is no match: a test contact with a colleague's address would make internal
        // meetings read as linked to a client.
        .where(and(inArray(contacts.normalizedEmail, externalEmails), dsql`NOT ${isTestContact(contacts.id)}`))
    : [];

  const assembled = assembleRecentMeetings(meetings, contactRows);
  // The contact match runs after the scan, so this filter cannot be in SQL; `total` is recomputed from the
  // narrowed list.
  const filtered = assembled.filter(
    (m) => (linked === undefined || (m.matched.length > 0) === linked) && (!external || m.externalCount > 0),
  );
  return {
    rows: filtered.slice(offset, offset + limit),
    total: filtered.length,
    // A full page means the window may be truncated, and the UI says so.
    scanCapped: rows.length >= MEETING_SCAN_CAP,
  };
}

type MeetingContactRow = {
  id: string;
  email: string | null;
  firstName: string;
  lastName: string;
};

/** Pure. Links each external attendee by normalized email and sorts newest first. */
function assembleRecentMeetings(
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
