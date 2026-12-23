import { sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import type { ExitReason, StepRunOutcome } from "@/lib/db/schema";
import { places, type JourneyDefinition, type Step } from "./definition";
import { ACTION_SKIP_WORDS, EXIT_COPY, laneWords, waitForLanes } from "./words";

/**
 * An open a mail app's proxy made and a click in the first minute (a scanner) are left out, so "opened" and "clicked"
 * mean a reader did.
 */
export interface FeedEntry {
  id: string;
  at: Date;
  contactId: string;
  who: string | null;
  what: string;
  stepId: string | null;
}

type Row = {
  id: string;
  at: Date | string;
  contact_id: string;
  kind: string;
  step_id: string | null;
  outcome: string | null;
  reason: string | null;
  who: string | null;
};

const HOUR_WORDS: Record<string, [string, string]> = {
  hours: ["hour", "hours"],
  days: ["day", "days"],
  weeks: ["week", "weeks"],
};

const whyWords = (detail: string | null | undefined): string => {
  const words = detail ? ACTION_SKIP_WORDS[detail] : undefined;
  return words ? `: ${words.charAt(0).toLowerCase()}${words.slice(1)}` : "";
};

const mailName = (step: Step | undefined): string => (step?.kind === "email" && step.subject ? `“${step.subject}”` : (step?.label ?? "an email"));

export function stepDeed(step: Step | undefined, outcome: string | null, detail: string | null = null): string {
  if (!step) return "moved on";
  switch (step.kind) {
    case "email":
      return outcome === "skipped" || outcome === "failed" ? `was not sent ${mailName(step)}` : `got ${mailName(step)}`;
    case "wait": {
      if (step.for) {
        const [one, many] = HOUR_WORDS[step.for.unit] ?? ["", ""];
        return `waits ${step.for.amount} ${step.for.amount === 1 ? one : many}`;
      }
      return "waits for its day and time";
    }
    case "branch":
    case "wait_for": {
      const lanes = step.kind === "wait_for" ? waitForLanes(step) : laneWords(step.condition);
      return outcome === "yes" ? `went on: ${lanes.yes.toLowerCase()}` : outcome === "no" ? `went on: ${lanes.no.toLowerCase()}` : `reached ${step.label}`;
    }
    case "split": {
      const lane = outcome === "lane_a" ? step.lanes[0] : outcome === "lane_b" ? step.lanes[1] : null;
      return lane ? `went on: ${lane.label}` : `reached ${step.label}`;
    }
    case "tag":
    case "topic_off":
    case "topic_on":
    case "field":
    case "notify":
    case "fennec_task":
    case "webhook":
    case "outreach":
      return outcome === "skipped" || outcome === "failed" ? `passed ${step.label}, nothing done${outcome === "skipped" ? whyWords(detail) : ""}` : `passed ${step.label}`;
    case "end":
      return `reached ${step.label}`;
  }
}

export function endDeed(reason: ExitReason | null): string {
  if (!reason || reason === "finished") return "finished";
  if (reason === "goal") return "reached the goal";
  return `left: ${EXIT_COPY[reason].charAt(0).toLowerCase()}${EXIT_COPY[reason].slice(1)}`;
}

export async function journeyFeed(dbx: DbOrTx, journeyId: string, def: JourneyDefinition, limit = 5): Promise<FeedEntry[]> {
  const n = Math.max(1, Math.min(20, limit));
  const name = sql`coalesce(nullif(btrim(concat_ws(' ', c.first_name, c.last_name)), ''), nullif(c.email, ''))`;
  const rows = (await dbx.execute(sql`
    (SELECT 'in:' || e.id AS id, e.active_at AS at, e.contact_id, 'entered' AS kind, NULL::text AS step_id, NULL::text AS outcome, NULL::text AS reason, ${name} AS who
       FROM journey_enrolments e LEFT JOIN contacts c ON c.id = e.contact_id
      WHERE e.journey_id = ${journeyId} AND e.active_at IS NOT NULL AND e.exit_reason IS DISTINCT FROM 'matched_before_start'
      ORDER BY e.active_at DESC LIMIT ${n})
    UNION ALL
    (SELECT 'run:' || r.id AS id, r.started_at AS at, e.contact_id, 'step' AS kind, r.step_id, r.outcome, r.detail, ${name}
       FROM journey_step_runs r JOIN journey_enrolments e ON e.id = r.enrolment_id LEFT JOIN contacts c ON c.id = e.contact_id
      WHERE r.journey_id = ${journeyId}
      ORDER BY r.started_at DESC LIMIT ${n})
    UNION ALL
    (SELECT 'out:' || e.id AS id, e.ended_at AS at, e.contact_id, 'ended' AS kind, NULL, NULL, e.exit_reason, ${name}
       FROM journey_enrolments e LEFT JOIN contacts c ON c.id = e.contact_id
      WHERE e.journey_id = ${journeyId} AND e.ended_at IS NOT NULL AND e.active_at IS NOT NULL AND e.exit_reason NOT IN ('matched_before_start', 'left_out')
      ORDER BY e.ended_at DESC LIMIT ${n})
    UNION ALL
    (SELECT 'ev:' || ev.id AS id, ev.at, ev.contact_id, ev.type AS kind, m.journey_step_id, NULL, NULL, ${name}
       FROM email_events ev JOIN campaigns m ON m.id = ev.campaign_id LEFT JOIN contacts c ON c.id = ev.contact_id
      WHERE m.journey_id = ${journeyId} AND NOT ev.automatic AND ev.client IS DISTINCT FROM 'mail_proxy'
      ORDER BY ev.at DESC LIMIT ${n})
    ORDER BY at DESC LIMIT ${n}`)) as unknown as Row[];
  const steps = new Map(places(def).map((p) => [p.step.id, p.step]));
  return rows.map((r) => {
    const step = r.step_id ? steps.get(r.step_id) : undefined;
    const what =
      r.kind === "entered"
        ? "joined"
        : r.kind === "ended"
          ? endDeed(r.reason as ExitReason | null)
          : r.kind === "open"
            ? `opened ${mailName(step)}`
            : r.kind === "click"
              ? `clicked in ${mailName(step)}`
              : stepDeed(step, r.outcome as StepRunOutcome | null, r.reason);
    return {
      id: r.id,
      at: new Date(r.at),
      contactId: r.contact_id,
      who: r.who,
      what,
      stepId: r.kind === "entered" || r.kind === "ended" ? null : (r.step_id ?? null),
    };
  });
}

export async function hereNow(dbx: DbOrTx, journeyId: string): Promise<Record<string, number>> {
  const rows = (await dbx.execute(sql`
    SELECT step_id, count(*)::int AS n FROM journey_enrolments
     WHERE journey_id = ${journeyId} AND state = 'active' AND step_id IS NOT NULL
     GROUP BY step_id`)) as unknown as Array<{ step_id: string; n: number }>;
  return Object.fromEntries(rows.map((r) => [r.step_id, r.n]));
}
