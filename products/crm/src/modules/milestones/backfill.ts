import { and, eq, inArray, isNotNull, isNull, or, sql, type SQL } from "drizzle-orm";
import { z } from "zod/v3";
import { businessDayBounds, businessDaysAgo, businessIsoString, parseBusinessInstant } from "@/common/business-days";
import { newId } from "@/common/ids";
import type { Db, DbOrTx } from "@/db/client";
import { discoveryMeetings, pipelineMilestones } from "@/db/schema";
import { writeAudit } from "@/modules/activities/service";
import { isDiscoveryMeeting } from "@/modules/leads/calendar-status";
import { isAttemptOutcome, isConnectedCall, isConnectionFinal } from "@/modules/leads/call-outcomes";
import { callOutcomeRoles } from "@/modules/settings/option-lists";
import { LEAD_WORKING_STAGES } from "@/modules/leads/service";
import { meetingTimings } from "@/modules/meetings/rules";
import { recordDiscoveryBooking } from "@/modules/meetings/service";
import { dealStageRank } from "@/modules/pipelines/stage-moves";
import { getSettings } from "@/modules/settings/registry";
import { isTestCompany, isTestDeal, isTestLead, setTestRecord } from "@/modules/test-records/service";
import {
  listMilestones,
  moveLeadRows,
  record,
  recordMoveBack,
  renumberLive,
  reworkMeetingSat,
  voidMeetingRows,
  voidMove,
  voidOpening,
} from "./service";
import { dealMoveStep, leadMoveStep, paperSteps, stepLines, type MilestoneStep } from "./steps";
import { dealSteps } from "./pipeline-steps";
import { LEGACY_DISCOVERY_KEY, STAGE_KEY } from "@/modules/leads/stage-roles";

/**
 * Building the milestone log from what Fennec already holds (Bastian's PRD of
 * 5 October, section 5, "Building the log from existing data"). The log's
 * writers only see what happens after it shipped; this replays what came
 * before, in the order it happened, through the same milestones service, so
 * the fill-ins, the cycles and "never sat from a conversion" are the log's own.
 *
 * What it reads, and what each proves:
 *  - audit entries (they survive deletes): a lead's stage moves and the
 *    "Was the earlier move a mistake?" answers on them, conversions (including
 *    a person attached to an opportunity), an opportunity's stage moves;
 *  - the opening stage of an opportunity, and opportunities made by hand;
 *  - calls (outbound and not wrong_number: outreach attempted; connected, as
 *    `isConnectedCall` defines it: contacted) and emails sent from Fennec
 *    (analytics_events): outreach attempted;
 *  - paper (deal_papers): its kind's sent and signed steps, where its
 *    pipeline lists them (`paperSteps`);
 *  - the calendar's discovery meetings and Arctic's recordings, which seed the
 *    Meetings box through `recordDiscoveryBooking`. A recording proves Sat only
 *    when the lead's own person is heard on it: Arctic files a recording on
 *    every invited person's timeline, joined or not. A past meeting with no
 *    such recording is Not recorded, one still to come is Upcoming;
 *  - a sat click (a move into Discovery sat by a person) or, for a lead with
 *    no such move, its discovery_completed_at stamp: never Sat by itself (rule
 *    4), it marks the lead's last past meeting before it Sat (else one of
 *    another lead of the same person), or a new meeting at that moment when
 *    there is none.
 * qualified_at, won_at and lost_at date the same moments as the audit entries
 * above, and sow_signed_at and disqualified_at prove no step, so none of them
 * writes a row of its own. A lead deleted since still counts for the company
 * of the person the delete's audit row names (rule 2: its rows outlive it with
 * the link emptied): its moves are written there, and a sat click of it goes to
 * the person's lead that is left. One whose company is gone, or whose sat has
 * no lead left to hold its meeting, one flagged a test (rule 7: deleting it
 * voided its rows), and an opportunity deleted since, are listed with the
 * furthest stage they reached, for a person to decide.
 *
 * Every row is written as of the moment it happened (`asOf`), so its cycle
 * comes from what was known then and not from today's statuses, and with the
 * owner of its lead or opportunity then, read off the assignments' audit rows.
 * The rows written live since the log shipped, in the companies the build
 * writes to, are worked out again the same way (`renumberLive`) and listed
 * where their cycle moved.
 *
 * Every row carries its real proof (the audit id, the call, the meeting, the
 * paper), so a later "Yes, it was a mistake", a meeting's outcome changed in
 * the Meetings box or an admin's void work on these rows as on live ones, and
 * a second run writes nothing twice. One `milestone.backfilled` audit row per
 * run names every row and meeting it wrote: that is what `--replace-backfill`
 * reads. A void a person approved (`Corrections`) is applied right after the
 * move it names, so what follows is replayed as a live "Yes" would have left
 * the log.
 */

/** A refusal written for whoever runs the build; the script prints it as it is. */
class BackfillError extends Error {}

/** Why a row stopped counting when an approved correction voided the move that proved it. */
export const CORRECTED = "An approved correction to the backfill: the move was a mistake.";
/** Why a row an earlier backfill run wrote stopped counting under --replace-backfill. */
export const REPLACED = "Replaced by a later backfill run.";

const when = z.string().refine((s) => parseBusinessInstant(s, "start") !== undefined, {
  message: "must be a date (2026-05-12) or a time (2026-05-12T10:00 on the business clock, or with its offset)",
});
// A move is matched to the second, and a time with no offset would be read on
// the business clock to the minute only.
const moveAt = when.refine((s) => /(z|[+-]\d{2}:?\d{2})$/i.test(s.trim()), {
  message: "needs its offset, as the stage history gives it (for example 2026-05-12T10:41:22+04:00)",
});
const move = { from: z.string().min(1), to: z.string().min(1), at: moveAt };
const correctionsShape = z
  .object({
    meetings: z
      .array(
        z
          .object({ lead: z.string().min(1), outcome: z.enum(["sat", "no_show", "cancelled"]), at: when.optional() })
          .strict()
          .refine((m) => m.outcome !== "sat" || m.at !== undefined, { message: "needs the date it sat in `at`" }),
      )
      .default([]),
    voids: z
      .array(
        z.union([
          z.object({ audit: z.string().min(1) }).strict(),
          z.object({ lead: z.string().min(1), ...move }).strict(),
          z.object({ deal: z.string().min(1), ...move }).strict(),
        ]),
      )
      .default([]),
    test: z
      .array(
        z.union([
          z.object({ company: z.string().min(1) }).strict(),
          z.object({ lead: z.string().min(1) }).strict(),
          z.object({ deal: z.string().min(1) }).strict(),
        ]),
      )
      .default([]),
    questions: z.array(z.string()).default([]),
  })
  .strict();

/** The corrections file, as `scripts/build-milestone-log.ts` documents it. */
type Corrections = z.infer<typeof correctionsShape>;

/** Read a corrections file's JSON, or refuse it saying what is wrong where. */
export function parseCorrections(raw: unknown): Corrections {
  const parsed = correctionsShape.safeParse(raw ?? {});
  if (!parsed.success) {
    const where = parsed.error.issues.map((i) => `${i.path.join(".") || "the file"}: ${i.message}`);
    throw new BackfillError(`The corrections file is not in the documented shape. ${where.join("; ")}.`);
  }
  const leads = parsed.data.meetings.map((m) => m.lead);
  const twice = leads.find((lead, i) => leads.indexOf(lead) !== i);
  if (twice) throw new BackfillError(`The corrections give ${twice} two meeting outcomes: keep one.`);
  return parsed.data;
}

/**
 * Whether the person is heard on a recording: a speaker of its transcript
 * ("Name: what they said", one line each, as Arctic sends it) carries their
 * first and last name, or is their first name alone.
 * ponytail: names, not identities. A client who shares a rep's first name and
 * is labelled by it alone reads as heard; the recording is then listed with
 * the rest of the lead's meetings for a person to correct.
 */
export function heardOn(transcript: string | null, person: { firstName: string | null; lastName: string | null }): boolean {
  // Accents folded: "José" in Fennec is "Jose" on the call, in either Unicode form.
  const words = (s: string | null) =>
    (s ?? "").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().split(/[^\p{L}\p{N}']+/u).filter(Boolean);
  const first = words(person.firstName);
  const last = words(person.lastName);
  if (!transcript || first.length + last.length === 0) return false;
  return transcript.split("\n").some((line) => {
    const colon = line.indexOf(":");
    const speaker = colon > 0 ? words(line.slice(0, colon)) : [];
    if (speaker.length === 0) return false;
    if (speaker.length === 1 && first.length === 1) return speaker[0] === first[0];
    return [...first, ...last].every((w) => speaker.includes(w));
  });
}

interface BackfillMeeting {
  leadId: string;
  meetingId: string;
  scheduledAt: Date;
  outcome: string;
  /** What the meeting came from. */
  from: "calendar" | "recording" | "meetings box" | "sat click" | "correction";
  recordingId: string | null;
  created: boolean;
}

interface BackfillReport {
  runId: string;
  /** Every company the run wrote to, with its log as it then stands. */
  companies: Array<{
    key: string;
    name: string;
    refused: boolean;
    lines: Array<{ step: string; cycle: number; at: Date; proof: string; proofRef: string | null; more: number; new: boolean; voidReason: string | null }>;
    meetings: BackfillMeeting[];
  }>;
  corrections: {
    voids: Array<{ entry: string; auditId: string; voided: number }>;
    meetings: Array<{ leadId: string; outcome: string; at: string | null }>;
    test: Array<{ kind: "company" | "lead" | "deal"; id: string; changed: boolean }>;
    questions: string[];
  };
  recordingsWithoutClient: Array<{ leadId: string; recordingId: string; at: Date; title: string | null }>;
  duplicateCompanies: Array<{ a: { id: string; name: string }; b: { id: string; name: string } }>;
  /** One person with several leads, or same-named people at one company (PRD section 8 item 4). */
  duplicatePeople: Array<{ why: "one person" | "same name"; name: string; contactIds: string[]; emails: string[]; leadIds: string[] }>;
  /** Companies that already had rows where this run writes: an --apply refuses them without --replace-backfill. */
  refused: string[];
  /** Rows written live (by no run) in the companies this run writes to whose cycle the history moved. */
  renumbered: Array<{ key: string; id: string; step: string; at: Date; from: number; to: number }>;
  replaced: number;
  /** Meetings earlier runs made that nothing derives any more (under --replace-backfill): removed. */
  removedMeetings: string[];
  /**
   * Leads and opportunities deleted since, whose moves the log cannot hold: a
   * lead whose company is gone or whose sat click has no lead left to hold its
   * meeting, a lead flagged a test (`test`, never counted), and any opportunity.
   */
  skipped: Array<{
    kind: "lead" | "deal";
    id: string;
    contactId: string | null;
    contact: string | null;
    companyId: string | null;
    company: string | null;
    furthest: string;
    test: boolean;
  }>;
  summary: { from: Date; to: Date; booked: number; sat: number; opportunities: number; withoutDiscovery: number };
}

interface BackfillInput {
  corrections: Corrections;
  /** Void the rows earlier runs wrote, and write them again, over companies already in the log. */
  replace?: boolean;
  /** Only these companies (ids, or a lead's id while it has no company). Everything when empty. */
  companies?: readonly string[];
}

const list = (ids: readonly string[]): SQL => (ids.length ? sql.join(ids.map((id) => sql`${id}`), sql`, `) : sql`NULL`);
const date = (v: Date | string | null | undefined): Date | null => (v == null ? null : new Date(v));
const ids = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
/** A move into the pre-split Discovery stage (earlier) was a booking. */
const leadStage = (s: string | null) => (s === LEGACY_DISCOVERY_KEY ? STAGE_KEY.meeting_booked : (s ?? ""));
const leadRank = (s: string) => (LEAD_WORKING_STAGES as readonly string[]).indexOf(s);
/** The prefix both the calendar sync and the Arctic webhook put on a meeting's title. */
const meetingTitle = (t: string | null) => t?.replace(/^Meeting \u2014 /, "") ?? null;

/** The leads and opportunities whose rows count for these companies. */
async function scopeOf(tx: DbOrTx, keys: readonly string[]) {
  const leadRows = await tx.execute<{ id: string }>(sql`
    SELECT l.id FROM leads l LEFT JOIN contacts c ON c.id = l.contact_id
    WHERE COALESCE(l.company_id, c.company_id, l.id) IN (${list(keys)})`);
  const leadIds = leadRows.map((r) => r.id);
  const dealRows = await tx.execute<{ id: string }>(sql`
    SELECT d.id FROM deals d LEFT JOIN contacts c ON c.id = d.contact_id
    WHERE COALESCE(d.company_id, c.company_id, d.id) IN (${list(keys)})
       OR d.id IN (SELECT qualified_deal_id FROM leads WHERE id IN (${list(leadIds)}))`);
  return { keys: [...keys], leads: new Set(leadIds), deals: new Set(dealRows.map((r) => r.id)) };
}

/** Each void in the corrections, as the audit row of the move it names. Refuses one that names none, or several. */
async function resolveVoids(tx: DbOrTx, voids: Corrections["voids"]) {
  const out: Array<{ entry: string; auditId: string }> = [];
  for (const v of voids) {
    const entry = JSON.stringify(v);
    let rows: Array<{ id: string }>;
    if ("audit" in v) {
      rows = [...(await tx.execute<{ id: string }>(sql`SELECT id FROM audit_events WHERE id = ${v.audit}`))];
    } else {
      // To the second: the times a person reads off the stage history are the
      // timeline's, a few milliseconds from the audit row's own.
      const at = parseBusinessInstant(v.at, "start")!.toISOString();
      const near = sql`abs(extract(epoch FROM a.created_at - ${at}::timestamptz)) < 1`;
      rows = [
        ...("lead" in v
          ? await tx.execute<{ id: string }>(sql`
              SELECT a.id FROM audit_events a
              WHERE a.action = 'lead.stage_changed' AND a.entity_id = ${v.lead}
                AND a.before->>'status' = ${v.from} AND a.after->>'status' = ${v.to} AND ${near}`)
          : await tx.execute<{ id: string }>(sql`
              SELECT a.id FROM audit_events a
              LEFT JOIN pipeline_stages f ON f.id = a.before->>'stageId'
              LEFT JOIN pipeline_stages t ON t.id = a.after->>'stageId'
              WHERE a.action = 'deal.stage_changed' AND a.entity_id = ${v.deal}
                AND lower(${v.from}) IN (lower(a.before->>'stageId'), lower(f.name), lower(f.slug))
                AND lower(${v.to}) IN (lower(a.after->>'stageId'), lower(t.name), lower(t.slug)) AND ${near}`)),
      ];
    }
    if (rows.length !== 1) {
      throw new BackfillError(
        rows.length === 0
          ? `No move matches the void ${entry}. Check the id, the two stages (as Fennec stores them) and the time, with its offset.`
          : `The void ${entry} matches ${rows.length} moves: name the one you mean by its audit id.`,
      );
    }
    out.push({ entry, auditId: rows[0]!.id });
  }
  return out;
}

/**
 * The person and company a deleted lead's audit row names, where they still
 * exist, and whether the lead was flagged a test (an opportunity's: none).
 */
function goneFacts(tx: DbOrTx, goneIds: readonly string[]) {
  return tx.execute<{
    id: string;
    contact_id: string | null;
    contact: string | null;
    company_id: string | null;
    company: string | null;
    is_test: boolean;
  }>(sql`
    SELECT g.id, d.contact_id, nullif(trim(concat_ws(' ', c.first_name, c.last_name)), '') AS contact,
           co.id AS company_id, co.name AS company, COALESCE(d.is_test, false) AS is_test
    FROM unnest(ARRAY[${list(goneIds)}]::text[]) AS g(id)
    LEFT JOIN LATERAL (
      SELECT a.before->>'contactId' AS contact_id, (a.before->>'isTest') = 'true' AS is_test FROM audit_events a
      WHERE a.action = 'lead.deleted' AND a.entity_id = g.id ORDER BY a.created_at DESC LIMIT 1) d ON true
    LEFT JOIN contacts c ON c.id = d.contact_id
    LEFT JOIN companies co ON co.id = c.company_id
    WHERE g.id IS NOT NULL`);
}

interface Candidate {
  contactId: string;
  start: Date;
  bookedAt: Date;
  eventId: string | null;
  title: string | null;
  recording: { id: string; at: Date; heard: boolean } | null;
  from: BackfillMeeting["from"];
  outcome: string;
  satAt: Date;
  /** A row already in the Meetings box that nothing above explains, and its outcome then. */
  existing?: { id: string; outcome: string };
  meetingId?: string;
  created?: boolean;
}

/**
 * Build the log, seed the Meetings box and apply the corrections inside `tx`,
 * and report what the log then holds. Writes; `runBackfill` decides whether
 * that is kept.
 */
async function buildMilestoneLog(tx: DbOrTx, input: BackfillInput, now = new Date()): Promise<BackfillReport> {
  const runId = newId("bkf");
  const fix = input.corrections;
  const settings = await getSettings(tx);
  const { discoveryMeetingTitle, companyMatchThreshold, connectedCallSeconds } = settings;
  const scope = input.companies?.length ? await scopeOf(tx, input.companies) : null;
  const inLead = (id: string | null) => !scope || (id !== null && scope.leads.has(id));
  const inDeal = (id: string | null) => !scope || (id !== null && scope.deals.has(id));

  const keysBefore = new Set(
    (await tx.selectDistinct({ key: pipelineMilestones.companyKey }).from(pipelineMilestones).where(isNull(pipelineMilestones.voidedAt))).map(
      (r) => r.key,
    ),
  );

  // Test flags first, so the summary already leaves them out.
  const test: BackfillReport["corrections"]["test"] = [];
  for (const t of fix.test) {
    const kind = "company" in t ? "company" : "lead" in t ? "lead" : "deal";
    const id = "company" in t ? t.company : "lead" in t ? t.lead : t.deal;
    const { changed } = await setTestRecord(tx, { kind, id, isTest: true }, null);
    test.push({ kind, id, changed });
  }

  // --replace-backfill: what earlier runs wrote stops counting, and its proof
  // reference is marked, so the same proof can be written again below. A row
  // with a filled-in row a person voided since is kept as it is, with what it
  // filled in, so the same proof finds it and the void stands. The meetings
  // they made, unless a person has decided one since, are decided again from
  // the sources and corrections as they are now.
  let replaced = 0;
  const earlierMeetings = new Set<string>();
  if (input.replace) {
    const made = await tx.execute<{ id: string }>(sql`
      SELECT jsonb_array_elements_text(after->'meetings') AS id FROM audit_events WHERE action = 'milestone.backfilled'`);
    for (const m of made) earlierMeetings.add(m.id);
    const earlier = await tx.execute<{ id: string }>(sql`
      SELECT jsonb_array_elements_text(after->'rows') AS id FROM audit_events WHERE action = 'milestone.backfilled'`);
    if (earlier.length > 0) {
      const done = await tx
        .update(pipelineMilestones)
        .set({
          voidedAt: now,
          voidReason: REPLACED,
          proofRef: sql`${pipelineMilestones.proofRef} || ${` (replaced by ${runId})`}`,
        })
        .where(
          and(
            inArray(pipelineMilestones.id, earlier.map((r) => r.id)),
            isNull(pipelineMilestones.voidedAt),
            sql`NOT EXISTS (
              SELECT 1 FROM pipeline_milestones f
              WHERE f.caused_by_id = COALESCE(pipeline_milestones.caused_by_id, pipeline_milestones.id) AND f.voided_by IS NOT NULL
                AND f.void_reason NOT IN (${REPLACED}, ${CORRECTED}))`,
            scope
              ? or(
                  inArray(pipelineMilestones.companyKey, scope.keys),
                  inArray(pipelineMilestones.leadId, [...scope.leads, ""]),
                  inArray(pipelineMilestones.dealId, [...scope.deals, ""]),
                )
              : undefined,
          ),
        )
        .returning({ id: pipelineMilestones.id });
      replaced = done.length;
    }
  }

  const voids = await resolveVoids(tx, fix.voids);
  // How many rows each approved void took back. It is applied right after the
  // move it names, so the moves after it see the log as a live "Yes, it was a
  // mistake" would have left it: a correct move back finds nothing counting.
  const corrected = new Map(voids.map((v) => [v.auditId, 0]));
  const correct = async (auditId: string) => {
    const n = corrected.get(auditId);
    if (n !== undefined) corrected.set(auditId, n + (await voidMove(tx, { auditId, by: null, reason: CORRECTED }, now)).length);
  };

  // Who owned each lead and opportunity when: its owner now, and each change
  // its audit rows record (`assignLead`, an opportunity's edit).
  const owners = new Map<string, string | null>();
  for (const o of await tx.execute<{ id: string; owner_id: string | null }>(sql`
    SELECT id, owner_id FROM leads UNION ALL SELECT id, owner_id FROM deals`)) {
    owners.set(o.id, o.owner_id);
  }
  const handovers = new Map<string, Array<{ at: Date; before: string | null; after: string | null }>>();
  for (const h of await tx.execute<{ id: string; at: Date; before: string | null; after: string | null }>(sql`
    SELECT entity_id AS id, created_at AS at, before->>'ownerId' AS before, after->>'ownerId' AS after
    FROM audit_events
    WHERE action = 'lead.assigned' OR (action = 'deal.updated' AND after->'ownerId' IS NOT NULL)
    ORDER BY created_at, id`)) {
    const list = handovers.get(h.id) ?? [];
    list.push({ at: new Date(h.at), before: h.before, after: h.after });
    handovers.set(h.id, list);
  }
  /** The owner at `at`: after the last change by then, else before the first one after, else today's. */
  const ownerAt = (id: string, at: Date): string | null => {
    const list = handovers.get(id) ?? [];
    const last = [...list].reverse().find((h) => h.at <= at);
    return last ? last.after : list.length > 0 ? list[0]!.before : (owners.get(id) ?? null);
  };

  const people = await tx.execute<{
    id: string;
    contact_id: string;
    created_at: Date;
    ended_at: Date | null;
    stamp: Date | null;
    deal_id: string | null;
  }>(sql`
    SELECT id, contact_id, created_at, COALESCE(qualified_at, disqualified_at) AS ended_at,
           discovery_completed_at AS stamp, qualified_deal_id AS deal_id
    FROM leads ORDER BY created_at`);
  const leadsOf = new Map<string, Array<(typeof people)[number]>>();
  for (const l of people) leadsOf.set(l.contact_id, [...(leadsOf.get(l.contact_id) ?? []), l]);
  const leadById = new Map(people.map((l) => [l.id, l]));
  /** The lead a person had at `at`, else their first. */
  const leadOf = (contactId: string, at: Date) => {
    const theirs = leadsOf.get(contactId) ?? [];
    return [...theirs].reverse().find((l) => new Date(l.created_at) <= at) ?? theirs[0];
  };

  const steps: Array<{ at: Date; order: number; run: () => Promise<unknown> }> = [];
  const push = (at: Date, run: () => Promise<unknown>) => steps.push({ at, order: steps.length, run });
  // A deleted lead's or opportunity's furthest stage, by the rank given.
  const gone = new Map<string, { kind: "lead" | "deal"; stage: string; rank: number }>();
  const goneTo = (kind: "lead" | "deal", id: string, stage: string, rank: number) => {
    const was = gone.get(id);
    if (!was || rank > was.rank) gone.set(id, { kind, stage, rank });
  };

  // A lead's stage moves, as `advanceLeadStatus` writes them.
  const leadMoves = await tx.execute<{
    id: string;
    lead_id: string;
    actor: string | null;
    at: Date;
    from_status: string | null;
    to_status: string | null;
    mistake: boolean | null;
    undoes: unknown;
    undoes_back: unknown;
    source: string | null;
    present: boolean;
  }>(sql`
    SELECT a.id, a.entity_id AS lead_id, a.actor_user_id AS actor, a.created_at AS at,
           a.before->>'status' AS from_status, a.after->>'status' AS to_status,
           (a.after->>'earlierMoveMistake') = 'true' AS mistake,
           a.after->'undoes' AS undoes, a.after->'undoesMovesBack' AS undoes_back, a.after->>'source' AS source,
           EXISTS (SELECT 1 FROM leads l WHERE l.id = a.entity_id) AS present
    FROM audit_events a WHERE a.action = 'lead.stage_changed' AND a.entity_type = 'lead'
    ORDER BY a.created_at, a.id`);
  // A lead deleted since: the person and company its delete's audit row names.
  const goneLeads = new Map(
    (await goneFacts(tx, [...new Set(leadMoves.filter((m) => !m.present).map((m) => m.lead_id))])).map((f) => [f.id, f]),
  );
  // What a "Yes, it was a mistake" took back, or a correction voids: no sat click.
  const undone = new Set(corrected.keys());
  for (const m of leadMoves) if (m.mistake) for (const id of [...ids(m.undoes), ...ids(m.undoes_back)]) undone.add(id);
  const claims = new Map<string, Date>();
  const clicked = new Set<string>();
  for (const m of leadMoves) {
    const from = leadStage(m.from_status);
    const to = leadStage(m.to_status);
    // A lead deleted since counts for its person's company, its rows with no lead
    // (rule 2), unless it was a test: deleting one voids its rows (rule 7).
    const deleted = m.present ? undefined : goneLeads.get(m.lead_id);
    const companyKey = deleted?.company_id ?? undefined;
    if (!m.present && (!companyKey || deleted?.is_test)) {
      goneTo("lead", m.lead_id, to, leadRank(to));
      continue;
    }
    if (m.present ? !inLead(m.lead_id) : scope && !scope.keys.includes(companyKey!)) continue;
    const at = new Date(m.at);
    const ownerId = ownerAt(m.lead_id, at);
    const subject = m.present ? { leadId: m.lead_id } : { companyKey };
    push(at, async () => {
      if (m.mistake) {
        for (const auditId of [...ids(m.undoes), ...ids(m.undoes_back)]) await voidMove(tx, { auditId, by: m.actor }, at);
      }
      const step = leadMoveStep(to);
      // ponytail: a deleted lead's move back is not replayed: its forward moves filled that stage in.
      if (step && m.present && leadRank(to) < leadRank(from)) {
        await recordMoveBack(tx, { step, auditId: m.id, at, leadId: m.lead_id, asOf: at, ownerId });
      }
      if (step && leadRank(to) > leadRank(from)) {
        await record(tx, { step, happenedAt: at, proof: "stage_move", proofRef: m.id, ...subject, asOf: at, ownerId });
      }
      await correct(m.id);
    });
    // A person's click into Discovery sat. A move Arctic made is its recording,
    // which is judged on its own below. A deleted lead's click goes to the lead
    // its person has left, which holds the meeting.
    if (to === STAGE_KEY.meeting_held && leadRank(to) > leadRank(from)) {
      if (m.present) clicked.add(m.lead_id);
      if (m.source !== "arctic" && !undone.has(m.id)) {
        const holder = deleted ? leadOf(deleted.contact_id!, at)?.id : m.lead_id;
        if (!holder) goneTo("lead", m.lead_id, to, leadRank(to));
        else if (!claims.has(holder)) claims.set(holder, at);
      }
    }
  }

  // Conversions, as `qualifyLead` and `addDealContact` write them, with the
  // stage the opportunity was opened in when that is itself a step.
  const conversions = await tx.execute<{
    id: string;
    lead_id: string;
    deal_id: string | null;
    at: Date;
    company_id: string | null;
    slug: string | null;
    role: string | null;
    is_won: boolean | null;
    is_lost: boolean | null;
  }>(sql`
    WITH c AS (
      (SELECT a.id, a.entity_id AS lead_id, a.after->>'dealId' AS deal_id, a.created_at AS at
       FROM audit_events a WHERE a.action = 'lead.converted' AND a.entity_type = 'lead')
      UNION ALL
      -- A person attached to an opportunity converts their lead: the attach that holds today.
      (SELECT DISTINCT ON (l.id) a.id, l.id, a.entity_id, a.created_at
       FROM audit_events a JOIN leads l ON l.id = a.after->>'leadId' AND l.qualified_deal_id = a.entity_id
       WHERE a.action = 'deal.contact_added'
         AND NOT EXISTS (SELECT 1 FROM audit_events x WHERE x.action = 'lead.converted' AND x.entity_id = l.id)
       ORDER BY l.id, a.created_at DESC)
    )
    SELECT c.id, c.lead_id, d.id AS deal_id, c.at, d.company_id, s.slug, s.role, s.is_won, s.is_lost
    FROM c JOIN leads l ON l.id = c.lead_id
    LEFT JOIN deals d ON d.id = c.deal_id
    LEFT JOIN pipeline_stages s ON s.id = COALESCE(
      (SELECT x.before->>'stageId' FROM audit_events x
       WHERE x.action = 'deal.stage_changed' AND x.entity_id = d.id ORDER BY x.created_at, x.id LIMIT 1),
      d.stage_id)`);
  for (const c of conversions) {
    if (!inLead(c.lead_id) && !inDeal(c.deal_id)) continue;
    const at = new Date(c.at);
    const ownerId = ownerAt(c.deal_id ?? c.lead_id, at);
    push(at, async () => {
      // The opportunity's company is the one the lead's rows count for.
      if (c.company_id) await moveLeadRows(tx, c.lead_id, c.company_id, at);
      const base = { happenedAt: at, proof: "stage_move", proofRef: c.id, leadId: c.lead_id, dealId: c.deal_id, asOf: at, ownerId } as const;
      await record(tx, { ...base, step: "opportunity" });
      const opened = c.slug ? dealMoveStep({ role: c.role, isWon: !!c.is_won, isLost: !!c.is_lost }) : null;
      if (opened && c.deal_id) await record(tx, { ...base, step: opened });
      await correct(c.id);
    });
  }

  // Opportunities made without a lead (by hand, a partner, acquisition), as
  // `createDeal` writes them, unless the log already has one for the deal.
  const opened = await tx.execute<{ id: string; at: Date; slug: string | null; role: string | null; is_won: boolean | null; is_lost: boolean | null }>(sql`
    SELECT d.id, d.created_at AS at, s.slug, s.role, s.is_won, s.is_lost
    FROM deals d
    LEFT JOIN pipeline_stages s ON s.id = COALESCE(
      (SELECT x.before->>'stageId' FROM audit_events x
       WHERE x.action = 'deal.stage_changed' AND x.entity_id = d.id ORDER BY x.created_at, x.id LIMIT 1),
      d.stage_id)
    WHERE NOT EXISTS (SELECT 1 FROM leads l WHERE l.qualified_deal_id = d.id)
      AND NOT EXISTS (SELECT 1 FROM audit_events a WHERE a.action = 'lead.converted' AND a.after->>'dealId' = d.id)
      AND NOT EXISTS (
        SELECT 1 FROM pipeline_milestones m WHERE m.deal_id = d.id AND m.step = 'opportunity'
          AND m.void_reason IS DISTINCT FROM ${REPLACED})`);
  for (const d of opened) {
    if (!inDeal(d.id)) continue;
    const at = new Date(d.at);
    const ownerId = ownerAt(d.id, at);
    push(at, async () => {
      await record(tx, { step: "opportunity", happenedAt: at, proof: "manual", dealId: d.id, asOf: at, ownerId });
      const step = d.slug ? dealMoveStep({ role: d.role, isWon: !!d.is_won, isLost: !!d.is_lost }) : null;
      if (step) await record(tx, { step, happenedAt: at, proof: "manual", dealId: d.id, asOf: at, ownerId });
    });
  }

  // An opportunity's stage moves, as `moveDealStage` writes them.
  const dealMoves = await tx.execute<{
    id: string;
    deal_id: string;
    actor: string | null;
    at: Date;
    mistake: boolean | null;
    undoes: unknown;
    undoes_back: unknown;
    undoes_opening: boolean | null;
    present: boolean;
    f_slug: string | null;
    f_position: number | null;
    f_won: boolean | null;
    f_lost: boolean | null;
    t_slug: string | null;
    t_position: number | null;
    t_won: boolean | null;
    t_lost: boolean | null;
    t_role: string | null;
  }>(sql`
    SELECT a.id, a.entity_id AS deal_id, a.actor_user_id AS actor, a.created_at AS at,
           (a.after->>'earlierMoveMistake') = 'true' AS mistake, a.after->'undoes' AS undoes,
           a.after->'undoesMovesBack' AS undoes_back, (a.after->>'undoesOpening') = 'true' AS undoes_opening,
           EXISTS (SELECT 1 FROM deals d WHERE d.id = a.entity_id) AS present,
           f.slug AS f_slug, f.position AS f_position, f.is_won AS f_won, f.is_lost AS f_lost,
           t.slug AS t_slug, t.position AS t_position, t.is_won AS t_won, t.is_lost AS t_lost, t.role AS t_role
    FROM audit_events a
    LEFT JOIN pipeline_stages f ON f.id = a.before->>'stageId'
    LEFT JOIN pipeline_stages t ON t.id = a.after->>'stageId'
    WHERE a.action = 'deal.stage_changed' AND a.entity_type = 'deal'
    ORDER BY a.created_at, a.id`);
  for (const m of dealMoves) {
    const stage = (slug: string | null, position: number | null, won: boolean | null, lost: boolean | null, role: string | null = null) =>
      slug === null ? null : { slug, position: Number(position), isWon: !!won, isLost: !!lost, role };
    const from = stage(m.f_slug, m.f_position, m.f_won, m.f_lost);
    const to = stage(m.t_slug, m.t_position, m.t_won, m.t_lost, m.t_role);
    const rank = (s: typeof from) => (s ? dealStageRank(s) : -1);
    if (!m.present) {
      if (to) goneTo("deal", m.deal_id, to.slug, rank(to));
      continue;
    }
    if (!inDeal(m.deal_id)) continue;
    const at = new Date(m.at);
    const ownerId = ownerAt(m.deal_id, at);
    push(at, async () => {
      if (m.mistake) {
        for (const auditId of [...ids(m.undoes), ...ids(m.undoes_back)]) await voidMove(tx, { auditId, by: m.actor }, at);
        if (m.undoes_opening) await voidOpening(tx, { dealId: m.deal_id, by: m.actor }, at);
      }
      const step = to ? dealMoveStep(to) : null;
      if (step && rank(to) < rank(from)) await recordMoveBack(tx, { step, auditId: m.id, at, dealId: m.deal_id, asOf: at, ownerId });
      if (step && rank(to) > rank(from)) {
        await record(tx, { step, happenedAt: at, proof: "stage_move", proofRef: m.id, dealId: m.deal_id, asOf: at, ownerId });
      }
      await correct(m.id);
    });
  }

  // Calls and emails sent, for the lead the person had when it happened.
  const leadAt = (contact: SQL, at: SQL) => sql`(
    SELECT l.id FROM leads l WHERE l.contact_id = ${contact} AND l.created_at <= ${at} ORDER BY l.created_at DESC LIMIT 1)`;
  const calls = await tx.execute<{
    id: string;
    direction: string;
    outcome: string | null;
    talk_time_sec: number;
    transcript: string | null;
    started_at: Date;
    ended_at: Date | null;
    outcome_by_hand: boolean;
    lead_id: string | null;
  }>(sql`
    SELECT c.id, c.direction, c.outcome, c.talk_time_sec, c.transcript, c.started_at, c.ended_at, c.outcome_by_hand,
           COALESCE(
             (SELECT l.id FROM leads l WHERE c.provider = 'manual' AND l.id = c.payload->>'leadId'),
             ${leadAt(sql`c.contact_id`, sql`c.created_at`)}
           ) AS lead_id
    FROM calls c WHERE c.contact_id IS NOT NULL`);
  const roles = await callOutcomeRoles(tx);
  for (const c of calls) {
    if (!c.lead_id || !inLead(c.lead_id)) continue;
    const call = {
      outcome: c.outcome,
      talkTimeSec: Number(c.talk_time_sec),
      // So a pickup left at call_connected is judged by its talk time, as live.
      outcomeByHand: c.outcome_by_hand,
      transcript: c.transcript,
      startedAt: new Date(c.started_at),
      endedAt: date(c.ended_at),
    };
    const step: MilestoneStep | null =
      isConnectedCall(call, connectedCallSeconds, roles) && isConnectionFinal(call, now)
        ? "contacted"
        : c.direction === "outbound" && isAttemptOutcome(c.outcome, roles)
          ? "outreach_attempted"
          : null;
    const leadId = c.lead_id;
    if (step) {
      const ownerId = ownerAt(leadId, call.startedAt);
      push(call.startedAt, () =>
        record(tx, { step, happenedAt: call.startedAt, proof: "call", proofRef: c.id, leadId, asOf: call.startedAt, ownerId }),
      );
    }
  }
  const emails = await tx.execute<{ id: string; at: Date; lead_id: string | null }>(sql`
    SELECT e.id, e.occurred_at AS at, ${leadAt(sql`e.contact_id`, sql`e.occurred_at`)} AS lead_id
    FROM analytics_events e WHERE e.event_type = 'email_sent' AND e.contact_id IS NOT NULL`);
  for (const e of emails) {
    if (!e.lead_id || !inLead(e.lead_id)) continue;
    const at = new Date(e.at);
    const leadId = e.lead_id;
    const ownerId = ownerAt(leadId, at);
    push(at, () => record(tx, { step: "outreach_attempted", happenedAt: at, proof: "email", proofRef: e.id, leadId, asOf: at, ownerId }));
  }

  // Paper drawn through Fennec and Corsac, where its deal's pipeline lists its kind's steps.
  const papers = await tx.execute<{ id: string; deal_id: string; kind: string; sent_at: Date | null; completed_at: Date | null }>(sql`
    SELECT id, deal_id, kind, sent_at, completed_at FROM deal_papers
    WHERE sent_at IS NOT NULL OR completed_at IS NOT NULL`);
  for (const p of papers) {
    if (!inDeal(p.deal_id)) continue;
    const listed = new Set((await dealSteps(tx, p.deal_id)).map((s) => s.key));
    // As `recordPaper` writes them (signed fills in sent), with the owner then.
    const paper = (step: string, at: Date) => () =>
      record(tx, { step, happenedAt: at, proof: "nda_paper", proofRef: p.id, dealId: p.deal_id, ownerId: ownerAt(p.deal_id, at) });
    const steps = paperSteps(p.kind);
    const sentAt = date(p.sent_at);
    const completedAt = date(p.completed_at);
    if (sentAt && listed.has(steps.sent)) push(sentAt, paper(steps.sent, sentAt));
    if (completedAt && listed.has(steps.signed)) push(completedAt, paper(steps.signed, completedAt));
  }

  // The Meetings box: the calendar's discovery meetings and Arctic's recordings.
  const calendar = await tx.execute<{
    event_id: string;
    contact_id: string;
    start: Date | null;
    fingerprint: string | null;
    title: string | null;
    seen_at: Date;
    stub_at: Date | null;
  }>(sql`
    SELECT g.external_id AS event_id, g.contact_id, a.occurred_at AS start, g.fingerprint, a.title,
           g.created_at AS seen_at, a.created_at AS stub_at
    FROM google_synced_items g LEFT JOIN activities a ON a.id = g.activity_id
    WHERE g.item_kind = 'event'`);
  const recordings = await tx.execute<{
    recording_id: string;
    contact_id: string;
    at: Date;
    title: string | null;
    transcript: string | null;
    first_name: string | null;
    last_name: string | null;
  }>(sql`
    SELECT DISTINCT ON (a.contact_id, a.payload->>'recallMeetingId')
           a.payload->>'recallMeetingId' AS recording_id, a.contact_id, a.occurred_at AS at, a.title, a.transcript,
           c.first_name, c.last_name
    FROM activities a JOIN contacts c ON c.id = a.contact_id
    WHERE a.kind = 'meeting' AND a.payload->>'source' = 'recall'
    ORDER BY a.contact_id, a.payload->>'recallMeetingId', a.occurred_at`);
  const byContact = new Map<string, Candidate[]>();
  const candidate = (c: Omit<Candidate, "outcome" | "satAt">): Candidate => ({ ...c, outcome: "upcoming", satAt: c.start });
  for (const g of calendar) {
    const start = date(g.start) ?? date(g.fingerprint);
    if (!start || Number.isNaN(start.getTime())) continue;
    const seen = Math.min(new Date(g.seen_at).getTime(), date(g.stub_at)?.getTime() ?? Infinity, start.getTime());
    const own = byContact.get(g.contact_id) ?? [];
    own.push(candidate({ contactId: g.contact_id, start, bookedAt: new Date(seen), eventId: g.event_id, title: g.title, recording: null, from: "calendar" }));
    byContact.set(g.contact_id, own);
  }
  for (const r of recordings) {
    const at = new Date(r.at);
    const recording = { id: r.recording_id, at, heard: heardOn(r.transcript, { firstName: r.first_name, lastName: r.last_name }) };
    const own = byContact.get(r.contact_id) ?? [];
    // The calendar's own heuristic: a recording within half an hour of an invite is that meeting.
    const invite = own.find((c) => !c.recording && Math.abs(c.start.getTime() - at.getTime()) < 30 * 60_000);
    if (invite) {
      invite.recording = recording;
      invite.title ??= r.title;
    } else {
      own.push(candidate({ contactId: r.contact_id, start: at, bookedAt: at, eventId: null, title: r.title, recording, from: "recording" }));
    }
    byContact.set(r.contact_id, own);
  }
  // Each lead's moves into a discovery stage, not taken back: which of a
  // person's leads a meeting was for.
  const intoDiscovery = new Map<string, number[]>();
  for (const m of leadMoves) {
    const to = leadStage(m.to_status);
    if (!m.present || undone.has(m.id) || (to !== STAGE_KEY.meeting_booked && to !== STAGE_KEY.meeting_held)) continue;
    intoDiscovery.set(m.lead_id, [...(intoDiscovery.get(m.lead_id) ?? []), new Date(m.at).getTime()]);
  }
  const plans = new Map<string, Candidate[]>();
  for (const [contactId, own] of byContact) {
    const theirs = leadsOf.get(contactId) ?? [];
    for (const c of own) {
      // Of the leads the person had open at the meeting (one converted or
      // dropped before it is done with discovery), the one whose last move into
      // discovery came by the meeting (an idle duplicate made since is not it),
      // else the newest. With no lead yet, their first (one made from the meeting).
      const had = theirs.filter((l) => new Date(l.created_at) <= c.start);
      const open = had.filter((l) => !l.ended_at || new Date(l.ended_at) >= c.start);
      let lead = had.length ? open.at(-1) : theirs[0];
      let moved = -Infinity;
      for (const l of open) {
        const last = Math.max(-Infinity, ...(intoDiscovery.get(l.id) ?? []).filter((t) => t <= c.start.getTime()));
        if (last > moved) [lead, moved] = [l, last];
      }
      if (!lead || !inLead(lead.id)) continue;
      if (!isDiscoveryMeeting(meetingTitle(c.title), discoveryMeetingTitle)) continue;
      plans.set(lead.id, [...(plans.get(lead.id) ?? []), c]);
    }
  }
  // Meetings already in the box (a person's, the calendar's since the deploy,
  // an earlier run's) that no invite or recording above explains keep their
  // outcome, so a sat click never adds a second Sat meeting. Under
  // --replace-backfill an earlier run's meeting no person has decided is not
  // kept: what derives it now finds it again, and nothing deriving it removes it.
  const boxed = await tx.select().from(discoveryMeetings).where(isNotNull(discoveryMeetings.leadId));
  const redecided = new Set<string>();
  for (const m of boxed) {
    if (!inLead(m.leadId)) continue;
    if (earlierMeetings.has(m.id) && !m.decidedAt) {
      redecided.add(m.id);
      continue;
    }
    const own = plans.get(m.leadId!) ?? [];
    const known = own.some(
      (c) =>
        (m.googleEventId !== null && c.eventId === m.googleEventId) ||
        (m.recallMeetingId !== null && c.recording?.id === m.recallMeetingId) ||
        c.start.getTime() === m.scheduledAt.getTime(),
    );
    if (known) continue;
    const start = m.scheduledAt;
    own.push({
      ...candidate({ contactId: m.contactId ?? "", start, bookedAt: m.bookedAt, eventId: null, title: null, recording: null, from: "meetings box" }),
      existing: { id: m.id, outcome: m.outcome },
    });
    plans.set(m.leadId!, own);
  }
  // A stamp with no click behind it is the only record of a sat click.
  for (const l of people) {
    if (l.stamp && !clicked.has(l.id) && inLead(l.id) && !claims.has(l.id)) claims.set(l.id, new Date(l.stamp));
  }
  const meetingFixes = new Map(fix.meetings.map((m) => [m.lead, m]));
  for (const leadId of [...claims.keys(), ...meetingFixes.keys()]) {
    if (!leadById.has(leadId)) throw new BackfillError(`No lead has the id ${leadId}, which the corrections name.`);
    if (inLead(leadId) && !plans.has(leadId)) plans.set(leadId, []);
  }

  const recordingsWithoutClient: BackfillReport["recordingsWithoutClient"] = [];
  const seeded: Array<{ leadId: string; c: Candidate }> = [];
  const { notRecordedAfterMs } = meetingTimings(settings);
  const past = (at: Date) => at.getTime() + notRecordedAfterMs <= now.getTime();
  // Every meeting's outcome from its sources first, so a sat click can find
  // its meeting on another lead of the same person.
  for (const own of plans.values()) {
    own.sort((a, b) => a.start.getTime() - b.start.getTime());
    for (const c of own) {
      c.outcome = c.existing?.outcome ?? (!past(c.start) ? "upcoming" : c.recording?.heard ? "sat" : "not_recorded");
      c.satAt = c.recording?.at ?? c.start;
    }
  }
  const newMeeting = (leadId: string, at: Date, from: Candidate["from"]) => {
    const made = candidate({ contactId: leadById.get(leadId)!.contact_id, start: at, bookedAt: at, eventId: null, title: null, recording: null, from });
    plans.get(leadId)!.push(made);
    return made;
  };
  // Then the sat clicks. A meeting of a lead with a correction is Bastian's to
  // decide: a click of the person's other lead that finds it leaves it as it is.
  const correctedMeetings = new Set([...meetingFixes.keys()].flatMap((id) => plans.get(id) ?? []));
  for (const [leadId, own] of plans) {
    const lead = leadById.get(leadId)!;
    const claim = claims.get(leadId);
    if (meetingFixes.has(leadId) || !claim || own.some((c) => c.outcome === "sat")) continue;
    // The lead's last past meeting before the click, else one the person's
    // other leads hold from while this lead existed, else a new one.
    const before = (cs: Candidate[]) => cs.filter((c) => c.start <= claim && past(c.start)).at(-1);
    const others = (leadsOf.get(lead.contact_id) ?? [])
      .filter((l) => l.id !== leadId)
      .flatMap((l) => plans.get(l.id) ?? [])
      .filter((c) => c.start >= new Date(lead.created_at))
      .sort((a, b) => a.start.getTime() - b.start.getTime());
    const target = before(own) ?? before(others) ?? newMeeting(leadId, claim, "sat click");
    if (!correctedMeetings.has(target)) target.outcome = "sat";
  }
  // Then the corrections, last, so Bastian's word wins over every stamp,
  // recording and click on this lead's meetings.
  for (const [leadId, correction] of meetingFixes) {
    const own = plans.get(leadId);
    if (!own) continue;
    const at = correction.at ? parseBusinessInstant(correction.at, "start")! : null;
    if (correction.outcome !== "sat") for (const c of own) if (c.outcome === "sat") c.outcome = "not_recorded";
    const day = at ? businessDayBounds(at) : null;
    const target =
      (day ? own.find((c) => c.start >= day.start && c.start < day.end) : [...own].reverse().find((c) => past(c.start))) ??
      (at ? newMeeting(leadId, at, "correction") : undefined);
    if (target) {
      target.outcome = correction.outcome;
      // A date alone says the day: the meeting's own start says the time.
      target.satAt = at && !/^\d{4}-\d{2}-\d{2}$/.test(correction.at!.trim()) ? at : target.start;
    }
  }
  // Then each meeting, booked and decided in the order it happened.
  for (const [leadId, own] of plans) {
    const lead = leadById.get(leadId)!;
    const ownerAtLead = (at: Date) => ownerAt(leadId, at);
    for (const c of own) {
      seeded.push({ leadId, c });
      if (c.recording && !c.recording.heard && c.outcome !== "sat") {
        recordingsWithoutClient.push({ leadId, recordingId: c.recording.id, at: c.recording.at, title: meetingTitle(c.title) });
      }
      push(c.bookedAt, async () => {
        let id = c.existing?.id;
        if (!id && !c.eventId) {
          // No invite to find it by: the recording, else the same start.
          const [found] = await tx
            .select({ id: discoveryMeetings.id })
            .from(discoveryMeetings)
            .where(
              and(
                eq(discoveryMeetings.leadId, leadId),
                or(
                  c.recording ? eq(discoveryMeetings.recallMeetingId, c.recording.id) : undefined,
                  eq(discoveryMeetings.scheduledAt, c.start),
                ),
              ),
            )
            .limit(1);
          id = found?.id;
        }
        if (!id) {
          const booked = await recordDiscoveryBooking(
            tx,
            {
              leadId,
              scheduledAt: c.start,
              bookedAt: c.bookedAt,
              googleEventId: c.eventId,
              actorUserId: null,
              asOf: c.bookedAt,
              ownerId: ownerAtLead(c.bookedAt),
            },
            now,
          );
          id = booked.id;
          c.created = booked.created;
        }
        // Written by the booking when it made the row; written again here after a replace.
        await record(tx, {
          step: "discovery_booked",
          happenedAt: c.bookedAt,
          proof: "meeting",
          proofRef: id,
          leadId,
          asOf: c.bookedAt,
          ownerId: ownerAtLead(c.bookedAt),
        });
        c.meetingId = id;
      });
      // Once booked, whatever the date a correction gives.
      const decided = new Date(Math.max((c.outcome === "sat" ? c.satAt : c.start).getTime(), c.bookedAt.getTime()));
      push(decided, async () => {
        const [m] = await tx
          .select({ outcome: discoveryMeetings.outcome, decidedAt: discoveryMeetings.decidedAt, recall: discoveryMeetings.recallMeetingId })
          .from(discoveryMeetings)
          .where(eq(discoveryMeetings.id, c.meetingId!))
          .limit(1);
        // A person's word on a meeting stands.
        if (m?.decidedAt) {
          c.outcome = m.outcome;
          return;
        }
        await tx
          .update(discoveryMeetings)
          .set({ outcome: c.outcome, recallMeetingId: c.recording?.id ?? m?.recall ?? null, updatedAt: now })
          .where(eq(discoveryMeetings.id, c.meetingId!));
        const satAt = c.outcome === "sat" ? c.satAt : null;
        await reworkMeetingSat(
          tx,
          { meetingId: c.meetingId!, leadId, dealId: lead.deal_id, satAt, by: null, asOf: decided, ownerId: ownerAtLead(c.satAt) },
          now,
        );
      });
    }
  }

  // Everything, in the order it happened.
  steps.sort((a, b) => a.at.getTime() - b.at.getTime() || a.order - b.order);
  for (const s of steps) await s.run();

  // An earlier run's meeting that nothing derives any more (its sat click was
  // voided since, its correction taken out): gone, with any row it still proves.
  const derived = new Set(seeded.map(({ c }) => c.meetingId));
  const removedMeetings = [...redecided].filter((id) => !derived.has(id));
  for (const meetingId of removedMeetings) {
    await voidMeetingRows(tx, { meetingId, by: null, reason: REPLACED }, now);
    await tx.delete(discoveryMeetings).where(eq(discoveryMeetings.id, meetingId));
  }

  const voided = voids.map((v) => ({ ...v, voided: corrected.get(v.auditId)! }));
  const meetings: BackfillMeeting[] = seeded.map(({ leadId, c }) => ({
    leadId,
    meetingId: c.meetingId!,
    scheduledAt: c.start,
    outcome: c.outcome,
    from: c.from,
    recordingId: c.recording?.id ?? null,
    created: !!c.created,
  }));

  // The rows this run wrote: created_at defaults to now(), its transaction's
  // start, so a row a live writer commits meanwhile is never taken for one.
  const written = await tx.execute<{ id: string; key: string }>(sql`
    SELECT id, company_key AS key FROM pipeline_milestones WHERE created_at = now()`);
  const writtenKeys = [...new Set(written.map((r) => r.key))];
  const refused = input.replace ? [] : writtenKeys.filter((k) => keysBefore.has(k));
  // The rows written live (by no run) where this run wrote took their cycles
  // from a log with no history: each is worked out again as of when it
  // happened, as if it had been replayed with the rest.
  const live = await tx.execute<{ id: string }>(sql`
    SELECT m.id FROM pipeline_milestones m
    WHERE m.company_key IN (${list(writtenKeys)}) AND m.proof <> 'filled_in' AND m.voided_at IS NULL AND m.created_at <> now()
      AND NOT EXISTS (
        SELECT 1 FROM audit_events a WHERE a.action = 'milestone.backfilled' AND a.after->'rows' @> jsonb_build_array(m.id))`);
  const renumbered = (await renumberLive(tx, live.map((r) => r.id), now)).map((r) => ({
    key: r.companyKey,
    id: r.id,
    step: r.step,
    at: r.happenedAt,
    from: r.from,
    to: r.to,
  }));
  const voidedKeys = voids.length
    ? (
        await tx
          .selectDistinct({ key: pipelineMilestones.companyKey })
          .from(pipelineMilestones)
          .where(and(eq(pipelineMilestones.voidReason, CORRECTED), eq(pipelineMilestones.voidedAt, now)))
      ).map((r) => r.key)
    : [];
  // What the runs made, so a later --replace-backfill decides them again.
  const madeMeetings = [...new Set(meetings.filter((m) => m.created || redecided.has(m.meetingId)).map((m) => m.meetingId))];
  await writeAudit(tx, {
    actorUserId: null,
    action: "milestone.backfilled",
    entityType: "milestone",
    entityId: runId,
    after: {
      rows: written.map((r) => r.id),
      meetings: madeMeetings,
      removedMeetings,
      replaced,
      corrections: { voids: voided, meetings: fix.meetings, test },
      companies: scope?.keys ?? null,
    },
  });

  const newIds = new Set(written.map((r) => r.id));
  const keyOf = async (leadId: string) =>
    (
      await tx.execute<{ key: string }>(sql`
        SELECT COALESCE(l.company_id, c.company_id, l.id) AS key FROM leads l LEFT JOIN contacts c ON c.id = l.contact_id
        WHERE l.id = ${leadId}`)
    )[0]?.key;
  const meetingsOf = new Map<string, BackfillMeeting[]>();
  for (const m of meetings) {
    const key = (await keyOf(m.leadId)) ?? m.leadId;
    meetingsOf.set(key, [...(meetingsOf.get(key) ?? []), m]);
  }
  const companies: BackfillReport["companies"] = [];
  for (const key of [...new Set([...writtenKeys, ...voidedKeys, ...meetingsOf.keys()])]) {
    const [named] = await tx.execute<{ name: string }>(sql`
      SELECT COALESCE(
        (SELECT name FROM companies WHERE id = ${key}),
        (SELECT trim(concat_ws(' ', c.first_name, c.last_name)) FROM leads l JOIN contacts c ON c.id = l.contact_id WHERE l.id = ${key}),
        ${key}) AS name`);
    const rows = await listMilestones(tx, { companyId: key });
    companies.push({
      key,
      name: named?.name ?? key,
      refused: refused.includes(key),
      lines: stepLines(rows).map(({ row, more }) => ({
        step: row.step,
        cycle: row.cycle,
        at: row.happenedAt,
        proof: row.proof,
        proofRef: row.proofRef,
        more,
        new: newIds.has(row.id),
        voidReason: row.voidReason,
      })),
      meetings: (meetingsOf.get(key) ?? []).sort((a, b) => a.scheduledAt.getTime() - b.scheduledAt.getTime()),
    });
  }
  companies.sort((a, b) => a.name.localeCompare(b.name));

  // Lists for a person: merging and de-duplicating are theirs to do.
  const scoped = (column: SQL, set: Iterable<string> | undefined) => (scope ? sql`AND ${column} IN (${list([...(set ?? [])])})` : sql``);
  const duplicateCompanies = (
    await tx.execute<{ a_id: string; a_name: string; b_id: string; b_name: string }>(sql`
      SELECT a.id AS a_id, a.name AS a_name, b.id AS b_id, b.name AS b_name
      FROM companies a JOIN companies b ON a.id < b.id
      WHERE a.normalized_name IS NOT NULL AND b.normalized_name IS NOT NULL
        AND (similarity(a.normalized_name, b.normalized_name) >= ${companyMatchThreshold}
             OR a.normalized_name LIKE b.normalized_name || ' %' OR b.normalized_name LIKE a.normalized_name || ' %')
        ${scope ? sql`AND (a.id IN (${list(scope.keys)}) OR b.id IN (${list(scope.keys)}))` : sql``}
      ORDER BY a.name, b.name`)
  ).map((r) => ({ a: { id: r.a_id, name: r.a_name }, b: { id: r.b_id, name: r.b_name } }));
  // One person with several leads, or people of one name (case and spaces
  // aside) at one company: the same person twice under two addresses.
  const duplicatePeople = (
    await tx.execute<{ why: "one person" | "same name"; name: string; contact_ids: string[]; emails: string[]; lead_ids: string[] }>(sql`
      WITH p AS (
        SELECT l.id, l.created_at, c.id AS contact_id, c.email, trim(concat_ws(' ', c.first_name, c.last_name)) AS name,
               lower(regexp_replace(trim(concat_ws(' ', c.first_name, c.last_name)), '[[:space:]]+', ' ', 'g')) AS folded,
               COALESCE(l.company_id, c.company_id, l.id) AS key
        FROM leads l JOIN contacts c ON c.id = l.contact_id
        WHERE true ${scoped(sql`l.id`, scope?.leads)}
      )
      SELECT 'one person' AS why, min(name) AS name, array_agg(DISTINCT contact_id) AS contact_ids,
             array_remove(array_agg(DISTINCT email), NULL) AS emails, array_agg(id ORDER BY created_at) AS lead_ids
      FROM p GROUP BY contact_id HAVING count(*) > 1
      UNION ALL
      SELECT 'same name', min(name), array_agg(DISTINCT contact_id), array_remove(array_agg(DISTINCT email), NULL),
             array_agg(id ORDER BY created_at)
      FROM p WHERE folded <> '' GROUP BY folded, key HAVING count(DISTINCT contact_id) > 1
      ORDER BY name, why`)
  ).map((r) => ({ why: r.why, name: r.name, contactIds: r.contact_ids, emails: r.emails, leadIds: r.lead_ids }));

  // What the log could not hold of records deleted since, for a person to decide.
  const skipped: BackfillReport["skipped"] = (await goneFacts(tx, [...gone.keys()]))
    .filter((f) => !scope || (f.company_id !== null && scope.keys.includes(f.company_id)))
    .map((f) => ({
      kind: gone.get(f.id)!.kind,
      id: f.id,
      contactId: f.contact_id,
      contact: f.contact,
      companyId: f.company_id,
      company: f.company,
      furthest: gone.get(f.id)!.stage,
      test: f.is_test,
    }))
    .sort((a, b) => (a.company ?? "").localeCompare(b.company ?? "") || a.id.localeCompare(b.id));

  // Counted the way the funnel counts: companies, by the earliest row that
  // counts for a step in a cycle, test records left out, from business midnight.
  // An opportunity without a discovery is one whose cycle has no sat row.
  const from = businessDaysAgo(90, now);
  const inScope = scope
    ? sql`AND (m.company_key IN (${list(scope.keys)}) OR m.lead_id IN (${list([...scope.leads])}) OR m.deal_id IN (${list([...scope.deals])}))`
    : sql``;
  const counts = await tx.execute<{ step: string; n: number; without: number }>(sql`
    WITH firsts AS (
      SELECT m.company_key, m.cycle, m.step, min(m.happened_at) AS at
      FROM pipeline_milestones m
      WHERE m.voided_at IS NULL AND m.step IN ('discovery_booked', 'discovery_sat', 'opportunity')
        AND NOT ${isTestCompany(sql`m.company_key`)} AND NOT ${isTestLead(sql`m.lead_id`)} AND NOT ${isTestDeal(sql`m.deal_id`)}
        ${inScope}
      GROUP BY m.company_key, m.cycle, m.step
    )
    SELECT step, count(DISTINCT company_key)::int AS n,
      count(DISTINCT company_key) FILTER (WHERE NOT EXISTS (
        SELECT 1 FROM pipeline_milestones s
        WHERE s.company_key = f.company_key AND s.cycle = f.cycle AND s.step = 'discovery_sat' AND s.voided_at IS NULL
      ))::int AS without
    FROM firsts f WHERE at >= ${from.toISOString()}::timestamptz AND at < ${now.toISOString()}::timestamptz
    GROUP BY step`);
  const count = (step: string) => counts.find((r) => r.step === step);

  return {
    runId,
    companies,
    corrections: {
      voids: voided,
      meetings: fix.meetings.map((m) => ({ leadId: m.lead, outcome: m.outcome, at: m.at ?? null })),
      test,
      questions: fix.questions,
    },
    recordingsWithoutClient,
    duplicateCompanies,
    duplicatePeople,
    refused,
    renumbered,
    replaced,
    removedMeetings,
    skipped,
    summary: {
      from,
      to: now,
      booked: Number(count("discovery_booked")?.n ?? 0),
      sat: Number(count("discovery_sat")?.n ?? 0),
      opportunities: Number(count("opportunity")?.n ?? 0),
      withoutDiscovery: Number(count("opportunity")?.without ?? 0),
    },
  };
}

/** Rolls the dry run back. */
class DryRun extends Error {}

/**
 * The build in one transaction: kept with `apply`, unless a company it writes
 * to already had rows and `replace` was not given; rolled back otherwise, so
 * the dry run writes nothing. The report is what the log holds (or would).
 */
export async function runBackfill(
  db: Db,
  input: BackfillInput & { apply: boolean },
  now = new Date(),
): Promise<{ report: BackfillReport; written: boolean }> {
  let report: BackfillReport | undefined;
  try {
    await db.transaction(async (tx) => {
      report = await buildMilestoneLog(tx, input, now);
      if (!input.apply || report.refused.length > 0) throw new DryRun();
    });
    return { report: report!, written: true };
  } catch (e) {
    if (!(e instanceof DryRun)) throw e;
    return { report: report!, written: false };
  }
}

/** The report as the script prints it: per company, then the lists, then the summary. */
export function formatReport(r: BackfillReport): string {
  const at = (d: Date) => businessIsoString(d);
  const out: string[] = [];
  out.push(`Companies in this build: ${r.companies.length}. A "+" marks a row it writes.`);
  for (const c of r.companies) {
    out.push("", `${c.name} (${c.key})${c.refused ? "  REFUSED: already in the log, pass --replace-backfill to write anyway" : ""}`);
    for (const l of c.lines) {
      const ref = l.proofRef ? ` ${l.proofRef}` : "";
      const more = l.more ? ` (+${l.more} more)` : "";
      const state = l.voidReason ? `  VOID: ${l.voidReason}` : l.new ? "  new" : "";
      out.push(`  ${l.new ? "+" : " "} cycle ${l.cycle}  ${l.step.padEnd(26)} ${at(l.at)}  ${l.proof}${ref}${more}${state}`);
    }
    for (const m of c.meetings) {
      const rec = m.recordingId ? `, recording ${m.recordingId}` : "";
      out.push(`    meeting ${at(m.scheduledAt)}  ${m.outcome} (${m.from}${rec}, lead ${m.leadId})${m.created ? "  new" : ""}`);
    }
  }
  out.push("", "Corrections:");
  for (const v of r.corrections.voids) out.push(`  void ${v.entry}: move ${v.auditId}, ${v.voided} rows voided`);
  for (const m of r.corrections.meetings) out.push(`  meeting of ${m.leadId}: ${m.outcome}${m.at ? ` on ${m.at}` : ""}`);
  for (const t of r.corrections.test) out.push(`  test record: ${t.kind} ${t.id}${t.changed ? "" : " (already flagged)"}`);
  if (r.corrections.voids.length + r.corrections.meetings.length + r.corrections.test.length === 0) out.push("  none");
  out.push("", "Recordings without the client (not counted as sat; a person decides):");
  for (const x of r.recordingsWithoutClient) out.push(`  ${x.leadId}  ${at(x.at)}  ${x.recordingId}  ${x.title ?? ""}`);
  if (r.recordingsWithoutClient.length === 0) out.push("  none");
  out.push("", "Suggested duplicate companies (merge them with merge_companies; the build merges nothing):");
  for (const d of r.duplicateCompanies) out.push(`  ${d.a.name} (${d.a.id})  and  ${d.b.name} (${d.b.id})`);
  if (r.duplicateCompanies.length === 0) out.push("  none");
  out.push("", "People with more than one lead (one person, or the same name at one company):");
  for (const p of r.duplicatePeople) {
    const emails = p.emails.length ? ` <${p.emails.join(", ")}>` : "";
    out.push(`  ${p.name}${emails} (${p.why}: ${p.contactIds.join(", ")}): ${p.leadIds.join(", ")}`);
  }
  if (r.duplicatePeople.length === 0) out.push("  none");
  out.push("", "Open questions:");
  for (const q of r.corrections.questions) out.push(`  ${q}`);
  if (r.corrections.questions.length === 0) out.push("  none");
  out.push(
    "",
    "Deleted since, and not in the log: no company left to count for, a sat with no lead left to hold its meeting, or a test (a person decides):",
  );
  for (const x of r.skipped) {
    const who = x.contactId ? `, ${x.contact ?? "a contact deleted since"} (${x.contactId})` : "";
    const where = x.companyId ? `, ${x.company} (${x.companyId})` : "";
    out.push(`  ${x.kind} ${x.id}${who}${where}: reached ${x.furthest}${x.test ? ", a test" : ""}`);
  }
  if (r.skipped.length === 0) out.push("  none");
  if (r.replaced) out.push("", `Rows from earlier runs replaced: ${r.replaced}.`);
  if (r.removedMeetings.length) out.push("", `Meetings earlier runs made that nothing derives any more, removed: ${r.removedMeetings.join(", ")}.`);
  if (r.refused.length) out.push("", `Already in the log: ${r.refused.join(", ")}.`);
  if (r.renumbered.length) {
    out.push("", "Rows written live since the deploy whose cycle the history moved:");
    for (const x of r.renumbered) out.push(`  ${x.key}  live row ${x.id} (${x.step}, ${at(x.at)}) moved from cycle ${x.from} to ${x.to}`);
  }
  const s = r.summary;
  out.push(
    "",
    `Summary, companies, from ${at(s.from)} to ${at(s.to)}, test records left out: ` +
      `Booked ${s.booked}, Sat ${s.sat}, Opportunities ${s.opportunities} (${s.withoutDiscovery} without a discovery).`,
  );
  return out.join("\n");
}
