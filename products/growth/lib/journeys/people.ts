import { sql, type SQL } from "drizzle-orm";
import { clampLimit } from "@codefox/shared/list/params.ts";
import type { DbOrTx } from "@/lib/db/client";
import type { EnrolmentState, ExitReason } from "@/lib/db/schema";
import { findStep, type JourneyDefinition } from "./definition";
import { namesFor } from "./journeys";
import { actionDeed, ENROLMENT_COPY, EXIT_COPY, plainNames, stepWords } from "./words";

/** An erased contact's pass stays as a row with neither address nor name. */

export const PEOPLE_STATES = ["in_it", "held", "finished", "left"] as const;
export type PeopleState = (typeof PEOPLE_STATES)[number];
const STATE_OF: Record<PeopleState, EnrolmentState> = { in_it: "active", held: "held", finished: "done", left: "left" };

export interface JourneyPerson {
  id: string;
  contactId: string;
  email: string | null;
  name: string | null;
  journeyId: string;
  journey: string;
  journeyState: string;
  state: EnrolmentState;
  stateWords: string;
  stepId: string | null;
  stepWords: string | null;
  since: Date | null;
  nextMoveAt: Date | null;
  enteredAt: Date;
  endedAt: Date | null;
  round: number;
  exitReason: ExitReason | null;
  exitWords: string | null;
  goalMetAt: Date | null;
  attempts: number;
  lastError: string | null;
}

export async function listJourneyPeople(
  dbx: DbOrTx,
  input: {
    journeyId?: string | null;
    contactId?: string | null;
    state?: PeopleState | null;
    stepId?: string | null;
    exitReason?: ExitReason | null;
    after?: string | null;
    limit?: number;
    stuck?: boolean;
    took?: { stepId: string; lane: "yes" | "no" | "lane_a" | "lane_b" } | null;
    reached?: string | null;
    soonest?: boolean;
  },
): Promise<{ rows: JourneyPerson[]; next: string | null }> {
  const limit = clampLimit(input.limit, { fallback: 50, max: 200 });
  const where: SQL[] = [sql`e.exit_reason IS DISTINCT FROM 'matched_before_start'`];
  if (input.journeyId) where.push(sql`e.journey_id = ${input.journeyId}`);
  if (input.contactId) where.push(sql`e.contact_id = ${input.contactId}`);
  if (input.state) where.push(sql`e.state = ${STATE_OF[input.state]}`);
  if (input.stepId) where.push(sql`e.step_id = ${input.stepId}`);
  if (input.exitReason) where.push(sql`e.exit_reason = ${input.exitReason}`);
  if (input.stuck) where.push(sql`e.state = 'active' AND e.attempts >= 6`);
  if (input.reached) where.push(sql`EXISTS (SELECT 1 FROM journey_step_runs r WHERE r.enrolment_id = e.id AND r.step_id = ${input.reached})`);
  if (input.took) where.push(sql`EXISTS (SELECT 1 FROM journey_step_runs r WHERE r.enrolment_id = e.id AND r.step_id = ${input.took.stepId} AND r.outcome = ${input.took.lane})`);
  const next = sql`coalesce(e.next_run_at, 'infinity'::timestamptz)`;
  if (input.after && input.soonest) {
    const [at, id] = input.after.split("|");
    if (at && id) where.push(sql`(${next}, e.id) > (${at}::timestamptz, ${id})`);
  } else if (input.after) where.push(sql`e.id > ${input.after}`);
  const rows = (await dbx.execute(sql`
    SELECT e.id, e.contact_id, c.email, nullif(btrim(concat_ws(' ', c.first_name, c.last_name)), '') AS name, e.journey_id, j.name AS journey, j.state AS journey_state,
      e.state, e.step_id, e.step_at, e.next_run_at, e.entered_at, e.ended_at, e.round, e.exit_reason, e.goal_met_at, e.attempts, e.last_error, v.definition
    FROM journey_enrolments e
    JOIN journeys j ON j.id = e.journey_id
    JOIN journey_versions v ON v.id = e.version_id
    LEFT JOIN contacts c ON c.id = e.contact_id
    WHERE ${sql.join(where, sql` AND `)}
    ORDER BY ${input.soonest ? sql`${next}, e.id` : sql`e.id`} LIMIT ${limit + 1}`)) as unknown as Array<{
    id: string;
    contact_id: string;
    email: string | null;
    name: string | null;
    journey_id: string;
    journey: string;
    journey_state: string;
    state: EnrolmentState;
    step_id: string | null;
    step_at: string | null;
    next_run_at: string | null;
    entered_at: string;
    ended_at: string | null;
    round: number;
    exit_reason: ExitReason | null;
    goal_met_at: string | null;
    attempts: number;
    last_error: string | null;
    definition: JourneyDefinition;
  }>;
  const page = rows.slice(0, limit);
  return {
    rows: page.map((r) => {
      const step = r.step_id ? findStep(r.definition, r.step_id) : null;
      return {
        id: r.id,
        contactId: r.contact_id,
        email: r.email,
        name: r.name,
        journeyId: r.journey_id,
        journey: r.journey,
        journeyState: r.journey_state,
        state: r.state,
        stateWords: ENROLMENT_COPY[r.state],
        stepId: r.step_id,
        stepWords: step ? stepWords(step, plainNames(r.definition)) : null,
        since: r.step_at ? new Date(r.step_at) : null,
        nextMoveAt: r.next_run_at ? new Date(r.next_run_at) : null,
        enteredAt: new Date(r.entered_at),
        endedAt: r.ended_at ? new Date(r.ended_at) : null,
        round: r.round,
        exitReason: r.exit_reason,
        exitWords: r.exit_reason ? EXIT_COPY[r.exit_reason] : null,
        goalMetAt: r.goal_met_at ? new Date(r.goal_met_at) : null,
        attempts: r.attempts,
        lastError: r.last_error,
      };
    }),
    next: rows.length <= limit ? null : input.soonest ? `${page.at(-1)!.next_run_at ? new Date(page.at(-1)!.next_run_at!).toISOString() : "infinity"}|${page.at(-1)!.id}` : page.at(-1)!.id,
  };
}

export interface ContactAction {
  journeyId: string;
  journey: string;
  stepId: string;
  words: string;
  at: Date;
}

/** The step runs are the record; there is no activity entry per person. */
export async function contactActions(dbx: DbOrTx, contactId: string, limit = 20): Promise<ContactAction[]> {
  const rows = (await dbx.execute(sql`
    SELECT r.journey_id, j.name AS journey, r.step_id, r.outcome, r.detail, r.started_at, r.version_id, v.definition
    FROM journey_step_runs r
    JOIN journey_enrolments e ON e.id = r.enrolment_id
    JOIN journeys j ON j.id = r.journey_id
    JOIN journey_versions v ON v.id = r.version_id
    WHERE e.contact_id = ${contactId} AND r.kind NOT IN ('email', 'wait', 'branch', 'end') AND r.outcome IS NOT NULL
    ORDER BY r.started_at DESC, r.id DESC LIMIT ${Math.max(1, Math.min(100, limit))}`)) as unknown as Array<{
    journey_id: string;
    journey: string;
    step_id: string;
    outcome: string;
    detail: string | null;
    started_at: string;
    version_id: string;
    definition: JourneyDefinition;
  }>;
  const out: ContactAction[] = [];
  const named = new Map<string, Awaited<ReturnType<typeof namesFor>>>();
  for (const r of rows) {
    const step = findStep(r.definition, r.step_id);
    if (!step) continue;
    if (!named.has(r.version_id)) named.set(r.version_id, await namesFor(dbx, r.definition));
    out.push({ journeyId: r.journey_id, journey: r.journey, stepId: r.step_id, words: actionDeed(step, r.outcome, r.detail, named.get(r.version_id)!), at: new Date(r.started_at) });
  }
  return out;
}

export interface StepPost {
  id: string;
  contactId: string | null;
  email: string | null;
  name: string | null;
  state: "queued" | "sending" | "posted" | "failed" | "dropped";
  attempts: number;
  status: number | null;
  reason: string | null;
  at: Date;
  finishedAt: Date | null;
}

/** Never a body. */
export async function stepPosts(dbx: DbOrTx, journeyId: string, stepId: string, opts: { failed?: boolean; after?: string | null; limit?: number } = {}): Promise<{ rows: StepPost[]; next: string | null }> {
  const limit = clampLimit(opts.limit, { fallback: 50, max: 200 });
  const where: SQL[] = [sql`p.journey_id = ${journeyId}`, sql`p.step_id = ${stepId}`];
  if (opts.failed) where.push(sql`p.state IN ('failed', 'dropped')`);
  if (opts.after) {
    const [at, id] = opts.after.split("|");
    if (at && id) where.push(sql`(p.created_at, p.id) < (${at}::timestamptz, ${id})`);
  }
  const rows = (await dbx.execute(sql`
    SELECT p.id, p.contact_id, c.email, nullif(btrim(concat_ws(' ', c.first_name, c.last_name)), '') AS name, p.state, p.attempts, p.status, p.reason, p.created_at, p.finished_at
    FROM destination_posts p LEFT JOIN contacts c ON c.id = p.contact_id
    WHERE ${sql.join(where, sql` AND `)}
    ORDER BY p.created_at DESC, p.id DESC LIMIT ${limit + 1}`)) as unknown as Array<{
    id: string;
    contact_id: string | null;
    email: string | null;
    name: string | null;
    state: StepPost["state"];
    attempts: number;
    status: number | null;
    reason: string | null;
    created_at: string;
    finished_at: string | null;
  }>;
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return {
    rows: page.map((r) => ({ id: r.id, contactId: r.contact_id, email: r.email, name: r.name, state: r.state, attempts: r.attempts, status: r.status, reason: r.reason, at: new Date(r.created_at), finishedAt: r.finished_at ? new Date(r.finished_at) : null })),
    next: rows.length > limit && last ? `${new Date(last.created_at).toISOString()}|${last.id}` : null,
  };
}

export interface StepTask {
  id: string;
  contactId: string;
  email: string | null;
  name: string | null;
  title: string;
  state: "queued" | "sent" | "skipped" | "failed";
  attempts: number;
  queuedAt: Date;
  sentAt: Date | null;
}

export async function stepTasks(dbx: DbOrTx, journeyId: string, stepId: string, limit = 50): Promise<StepTask[]> {
  const rows = (await dbx.execute(sql`
    SELECT t.id, t.contact_id, c.email, nullif(btrim(concat_ws(' ', c.first_name, c.last_name)), '') AS name, t.title, t.state, t.attempts, t.queued_at, t.sent_at
    FROM journey_fennec_tasks t LEFT JOIN contacts c ON c.id = t.contact_id
    WHERE t.journey_id = ${journeyId} AND t.step_id = ${stepId}
    ORDER BY t.queued_at DESC, t.id DESC LIMIT ${clampLimit(limit, { fallback: 50, max: 200 })}`)) as unknown as Array<{
    id: string;
    contact_id: string;
    email: string | null;
    name: string | null;
    title: string;
    state: StepTask["state"];
    attempts: number;
    queued_at: string;
    sent_at: string | null;
  }>;
  return rows.map((r) => ({ id: r.id, contactId: r.contact_id, email: r.email, name: r.name, title: r.title, state: r.state, attempts: r.attempts, queuedAt: new Date(r.queued_at), sentAt: r.sent_at ? new Date(r.sent_at) : null }));
}
