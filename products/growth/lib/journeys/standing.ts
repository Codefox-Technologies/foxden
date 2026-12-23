import { eq, sql } from "drizzle-orm";
import { stable } from "@/lib/campaigns/fingerprint";
import type { DbOrTx } from "@/lib/db/client";
import { segments, users } from "@/lib/db/schema";
import { conditionsOf } from "./definition";
import type { JourneyWithVersions } from "./journeys";
import { JOURNEY_COPY, PAUSE_WORDS } from "./words";
import { COULD_NOT_MOVE_AFTER, stallOf, stallWords, type Stall } from "./stall";

/** From the sixth failure an enrolment is listed under "Could not move" (it is still tried each hour). */
export { COULD_NOT_MOVE_AFTER };

export interface Standing {
  paused: string | null;
  askedByName: string | null;
  sentBackByName: string | null;
  inNow: number;
  held: number;
  heldByTool: number;
  couldNotMove: number;
  segmentsChanged: string[];
  fennecWait: string | null;
  stalled: string | null;
  stall: Stall;
}

const nameOf = async (dbx: DbOrTx, id: string | null): Promise<string | null> => {
  if (!id) return null;
  const [u] = await dbx.select({ name: users.name }).from(users).where(eq(users.id, id)).limit(1);
  return u?.name ?? null;
};

export async function journeyStanding(dbx: DbOrTx, j: JourneyWithVersions): Promise<Standing> {
  const { journey } = j;
  const [counts] = (await dbx.execute(sql`
    SELECT count(*) FILTER (WHERE state = 'active')::int AS in_now,
      count(*) FILTER (WHERE state = 'held')::int AS held,
      count(*) FILTER (WHERE state = 'held' AND held_by_tool)::int AS held_by_tool,
      count(*) FILTER (WHERE state = 'active' AND attempts >= ${COULD_NOT_MOVE_AFTER})::int AS stuck,
      (SELECT e.last_error FROM journey_enrolments e WHERE e.journey_id = ${journey.id} AND e.state = 'active' AND e.attempts = 0 AND e.last_error IS NOT NULL
        ORDER BY e.next_run_at DESC LIMIT 1) AS gate
    FROM journey_enrolments WHERE journey_id = ${journey.id}`)) as unknown as Array<{ in_now: number; held: number; held_by_tool: number; stuck: number; gate: string | null }>;
  const segmentsChanged: string[] = [];
  if (j.live) {
    for (const { condition } of conditionsOf(j.live.definition)) {
      if (condition.kind !== "segment" || !condition.frozen || condition.frozen.segment_kind !== "dynamic") continue;
      const [row] = await dbx.select({ rules: segments.rules }).from(segments).where(eq(segments.id, condition.segment_id)).limit(1);
      const sentence = JOURNEY_COPY.segmentChanged(condition.frozen.name);
      if (row && stable(row.rules) !== stable(condition.frozen.rules) && !segmentsChanged.includes(sentence)) segmentsChanged.push(sentence);
    }
  }
  let paused: string | null = null;
  if (journey.state === "paused" && journey.pauseReason) {
    const by = journey.pauseReason === "person" ? await nameOf(dbx, journey.pausedBy) : null;
    paused =
      journey.pauseReason === "person"
        ? `${by ?? "A person"} paused it${journey.pauseDetail ? ` after it had paused itself: ${journey.pauseDetail}` : ""}. Nothing moves and nobody enters until a person who can manage it resumes it; people still leave by its rules.`
        : journey.pauseReason === "domain"
          ? `It paused itself: ${PAUSE_WORDS.domain}.${journey.pauseDetail ? ` ${journey.pauseDetail}` : ""} Nobody chose this pause, so it resumes by itself once the domain passes two checks in a row; fix its records on Settings, Sending.`
          : `It paused itself: ${PAUSE_WORDS[journey.pauseReason]}${journey.pauseDetail ? ` (${journey.pauseDetail})` : ""}. Put that right, then resume it.`;
  }
  const stall = await stallOf(dbx, journey, j.live?.definition ?? null, new Date());
  return {
    paused,
    askedByName: await nameOf(dbx, j.draft?.askedBy ?? null),
    sentBackByName: await nameOf(dbx, j.draft?.sentBackBy ?? null),
    inNow: counts?.in_now ?? 0,
    held: counts?.held ?? 0,
    heldByTool: counts?.held_by_tool ?? 0,
    couldNotMove: counts?.stuck ?? 0,
    segmentsChanged,
    fennecWait: counts?.gate ?? null,
    stalled: stallWords(stall, j.live?.definition.time_zone ?? "UTC"),
    stall,
  };
}
