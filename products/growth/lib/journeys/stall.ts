import { sql } from "drizzle-orm";
import { formatDateTime } from "@codefox/shared/format";
import type { DbOrTx } from "@/lib/db/client";
import type { JourneyDefinition, Trigger } from "./definition";
import type { JourneyRow } from "./journeys";

/**
 * A live journey never sits stuck in silence: its page says so, and the check tells its managers once until it
 * clears. People already listed under "Could not move" are not counted.
 */

const MINUTE = 60_000;
/** They are still tried every hour. */
export const COULD_NOT_MOVE_AFTER = 6;
export const SCAN_LATE_MS: Record<Trigger["kind"], number> = {
  topic_joined: 15 * MINUTE,
  form_signup: 15 * MINUTE,
  matches: 30 * MINUTE,
  quiet: 26 * 60 * MINUTE,
  date: 26 * 60 * MINUTE,
  deal_stage: 30 * MINUTE,
  activity: 15 * MINUTE,
  score: 15 * MINUTE,
  meeting_booked: 15 * MINUTE,
  call_wrapped: 15 * MINUTE,
  release_signed: 15 * MINUTE,
};
export const MOVE_LATE_MS = 15 * MINUTE;

export interface Stall {
  scanSince: Date | null;
  due: { n: number; since: Date } | null;
}

export async function stallOf(dbx: DbOrTx, journey: Pick<JourneyRow, "id" | "state" | "scannedAt" | "startedAt">, def: JourneyDefinition | null, now: Date): Promise<Stall> {
  if (journey.state !== "live" || !def) return { scanSince: null, due: null };
  const base = journey.scannedAt ?? journey.startedAt;
  const scanSince = base && now.getTime() - base.getTime() > SCAN_LATE_MS[def.trigger.kind] ? base : null;
  const [late] = (await dbx.execute(sql`
    SELECT count(*)::int AS n, min(next_run_at) AS since FROM journey_enrolments
    WHERE journey_id = ${journey.id} AND state = 'active' AND attempts < ${COULD_NOT_MOVE_AFTER}
      AND next_run_at < ${new Date(now.getTime() - MOVE_LATE_MS).toISOString()}`)) as unknown as Array<{ n: number; since: string | null }>;
  return { scanSince, due: late && late.n > 0 && late.since ? { n: late.n, since: new Date(late.since) } : null };
}

/** What the journey's page says, or null when nothing is stuck. */
export function stallWords(stall: Stall, zone: string): string | null {
  const parts: string[] = [];
  if (stall.scanSince) parts.push(`Nobody new has entered since ${formatDateTime(stall.scanSince, { timeZone: zone })}: the check for who should enter has not finished since then.`);
  if (stall.due) {
    parts.push(
      `${stall.due.n === 1 ? "1 person due to move has" : `${stall.due.n.toLocaleString("en-GB")} people due to move have`} waited since ${formatDateTime(stall.due.since, { timeZone: zone })}: the moving on has not run.`,
    );
  }
  return parts.length ? parts.join(" ") : null;
}
