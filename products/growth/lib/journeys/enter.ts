import { eq, sql } from "drizzle-orm";
import { MAILABILITY_JOINS } from "@/lib/audience/consent";
import { writeAudit } from "@/lib/audit/write";
import { WHY_LEFT_OUT } from "@/lib/campaigns/campaigns";
import type { Tx } from "@/lib/db/client";
import { journeyEnrolments, journeys } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { enqueueJob } from "@/lib/jobs/service";
import { holdOn } from "@/lib/outward/hold";
import { enrolmentsEntered } from "@/lib/outgoing-events/journeys";
import { entryBlocked } from "./conditions";
import { firstStep, type JourneyDefinition } from "./definition";
import type { JourneyRow, VersionRow } from "./journeys";
import { tellHeld } from "./notify";
import { againstTheLimit } from "./figures";

/**
 * `admit` is the only writer of new enrolments. Past the journey's daily entry limit (UTC days; the start's cohort
 * and people a person let in are not counted) candidates wait, held for a person; they never expire on their own.
 * While the hold is on, whoever comes in because of a tool's change waits too, `held_by_tool`, whatever the limit,
 * only where that change is what let them in: a subscribe a tool made, for a topic trigger; a contact whose latest
 * change was a tool's, for a condition trigger; a date a tool set; a tool that made them mailable again inside the
 * quiet window. A sign-up is the visitor's own and never holds by tool.
 */

export interface Candidate {
  contactId: string;
  /** What let them in: `cev:<event>`, `fsu:<sign-up>`, `match:<contact>:<n>`, `quiet:<contact>:<n>`, `date:<contact>:<year>`. */
  entryKey: string;
  byTool?: boolean;
}

export interface Admitted {
  active: number;
  held: number;
  heldByTool: number;
  /** Written as ended (`matched_before_start`): they matched when it started, and enter only after they stop matching. */
  passedOver: number;
}

const utcDayStart = (now: Date): string => `${now.toISOString().slice(0, 10)}T00:00:00Z`;

/**
 * With the journey row locked, so two scans never count the day's entries twice. `cohort`: up to the cap the releaser
 * saw.
 */
export async function admit(
  tx: Tx,
  journey: Pick<JourneyRow, "id" | "name" | "heldToldOn" | "cohortCap">,
  version: Pick<VersionRow, "id" | "definition">,
  candidates: readonly Candidate[],
  now: Date,
  as: "entry" | "cohort" | "pass_over" = "entry",
): Promise<Admitted> {
  const out: Admitted = { active: 0, held: 0, heldByTool: 0, passedOver: 0 };
  if (!candidates.length) return out;
  const def: JourneyDefinition = version.definition;
  if (!def.topic_id) return out;
  const ids = [...new Set(candidates.map((c) => c.contactId))];
  const rows = (await tx.execute(sql`
    SELECT c.id, (${WHY_LEFT_OUT}) AS why, ${entryBlocked(journey.id, def, now)} AS blocked, c.changed_by_tool, c.made_by_tool, c.mailable_by_tool_at,
      (SELECT e.by_tool FROM subscriptions js JOIN consent_events e ON e.id = js.event_id WHERE js.contact_id = c.id AND js.topic_id = ${def.topic_id}) AS joined_by_tool,
      (SELECT max(b.round) FROM journey_enrolments b WHERE b.journey_id = ${journey.id} AND b.contact_id = c.id) AS last_round
    FROM contacts c ${MAILABILITY_JOINS(def.topic_id)}
    WHERE c.id IN ${ids}`)) as unknown as Array<{ id: string; why: string | null; blocked: boolean; changed_by_tool: boolean; made_by_tool: boolean; mailable_by_tool_at: string | Date | null; joined_by_tool: boolean | null; last_round: number | null }>;
  const may = new Map(rows.filter((r) => r.why === null && !r.blocked).map((r) => [r.id, (r.last_round ?? 0) + 1]));
  // The start's cohort is what the person who released it saw and let in, so it never holds by tool.
  const t = def.trigger;
  // Going quiet is time passing, unless a tool made them mailable again inside the quiet window: then the tool's change
  // is what let them in.
  const quietFrom = t.kind === "quiet" ? now.getTime() - t.days * 86_400_000 : 0;
  const setByTool = (r: (typeof rows)[number]): boolean =>
    t.kind === "matches"
      ? r.changed_by_tool
      : t.kind === "date"
        ? t.date === "added"
          ? r.made_by_tool
          : t.date === "joined_topic"
            ? r.joined_by_tool === true
            : r.changed_by_tool
        : t.kind === "quiet"
          ? r.mailable_by_tool_at !== null && new Date(r.mailable_by_tool_at).getTime() >= quietFrom
          : false;
  const flagged = new Set(rows.filter(setByTool).map((r) => r.id));
  const toolMade = (c: Candidate) => as === "entry" && (c.byTool === true || flagged.has(c.contactId));
  const holding = candidates.some(toolMade) && (await holdOn(tx));

  let room: number;
  if (as === "entry") {
    const [today] = (await tx.execute(sql`
      SELECT count(*)::int AS n FROM journey_enrolments WHERE journey_id = ${journey.id} AND ${againstTheLimit(utcDayStart(now))}`)) as unknown as Array<{ n: number }>;
    room = Math.max(0, def.entry.daily_limit - (today?.n ?? 0));
  } else if (as === "cohort") {
    // A later publish's "who matches now" is its own approved number.
    const [so] = (await tx.execute(sql`SELECT count(*)::int AS n FROM journey_enrolments WHERE journey_id = ${journey.id} AND version_id = ${version.id} AND cohort`)) as unknown as Array<{ n: number }>;
    room = journey.cohortCap === null ? Number.MAX_SAFE_INTEGER : Math.max(0, journey.cohortCap - (so?.n ?? 0));
  } else room = 0;

  const first = firstStep(def);
  const seen = new Set<string>();
  const entered: Array<{ enrolmentId: string; contactId: string }> = [];
  for (const c of candidates) {
    const round = may.get(c.contactId);
    if (round === undefined || seen.has(c.contactId)) continue;
    seen.add(c.contactId);
    const base = { id: newId("jen"), journeyId: journey.id, versionId: version.id, contactId: c.contactId, round, entryKey: c.entryKey, enteredAt: now };
    let values: typeof journeyEnrolments.$inferInsert;
    if (as === "pass_over") values = { ...base, state: "left", endedAt: now, exitReason: "matched_before_start" };
    else if (holding && toolMade(c)) values = { ...base, state: "held", heldByTool: true };
    else if (room > 0 && first) values = { ...base, cohort: as === "cohort", state: "active", activeAt: now, stepId: first, stepAt: now, nextRunAt: now };
    else values = { ...base, cohort: as === "cohort", state: "held" };
    // A key used before, or a live pass already (a race with another scan), lets nobody in twice.
    const [made] = await tx.insert(journeyEnrolments).values(values).onConflictDoNothing().returning({ state: journeyEnrolments.state, heldByTool: journeyEnrolments.heldByTool });
    if (!made) continue;
    if (made.state === "active") {
      out.active++;
      room--;
      entered.push({ enrolmentId: base.id, contactId: c.contactId });
    } else if (made.state === "held") {
      out.held++;
      if (made.heldByTool) out.heldByTool++;
    } else out.passedOver++;
  }

  await enrolmentsEntered(tx, journey, entered, now);
  // Whoever entered starts at once, not at the next minute's tick.
  if (out.active > 0) await enqueueJob(tx, "journeys.advance", {}, { idempotencyKey: `journeys.advance:${now.toISOString().slice(0, 16)}` });
  if (out.held > 0) {
    const day = now.toISOString().slice(0, 10);
    if (journey.heldToldOn !== day) {
      const [held] = (await tx.execute(sql`SELECT count(*)::int AS n FROM journey_enrolments WHERE journey_id = ${journey.id} AND state = 'held'`)) as unknown as Array<{ n: number }>;
      await tx.update(journeys).set({ heldToldOn: day }).where(eq(journeys.id, journey.id));
      await writeAudit(tx, { actor: { type: "system" }, action: "journey.held", targetType: "journey", targetId: journey.id, meta: { count: held?.n ?? out.held, ...(out.heldByTool ? { by_tool: out.heldByTool } : {}) } });
      await tellHeld(tx, journey, out.heldByTool > 0);
    }
  }
  return out;
}
