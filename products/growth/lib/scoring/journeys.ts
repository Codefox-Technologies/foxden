import { eq, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { forms, guides, trackedSites } from "@/lib/db/schema";
import { places, WAIT_UNIT_HOURS, type JourneyDefinition, type Trigger, type WaitForStep } from "@/lib/journeys/definition";
import type { ActivityMatch } from "./activity/match";
import { matchSql } from "./activity/sql";
import { liveModel, scoringOn } from "./live";

export const readsActivity = (def: Pick<JourneyDefinition, "goal" | "exit">): boolean => def.goal?.condition.kind === "activity" || def.exit.when?.kind === "activity";

export const waitForEnds = (step: Pick<WaitForStep, "within">, since: Date): Date => new Date(since.getTime() + step.within.amount * WAIT_UNIT_HOURS[step.within.unit] * 3_600_000);

/** A crossing made by a rescore does not count. */
export async function waitForMet(dbx: DbOrTx, contactId: string, until: WaitForStep["until"], since: Date): Promise<boolean> {
  const [row] =
    until.kind === "activity"
      ? await dbx.execute<{ yes: boolean }>(sql`SELECT EXISTS (SELECT 1 FROM contact_activity a WHERE a.contact_id = ${contactId} AND a.live AND a.at >= ${since.toISOString()}::timestamptz AND ${matchSql(until.match)}) AS yes`)
      : await dbx.execute<{ yes: boolean }>(sql`
          SELECT EXISTS (SELECT 1 FROM score_crossings x WHERE x.contact_id = ${contactId} AND x.score_key = ${until.score_key} AND x.threshold_id = ${until.threshold_id}
            AND x.direction = 'up' AND NOT x.quiet AND x.at >= ${since.toISOString()}::timestamptz) AS yes`);
  return row?.yes === true;
}

export async function scoreAtThreshold(dbx: DbOrTx, contactId: string, until: Extract<WaitForStep["until"], { kind: "score" }>): Promise<boolean> {
  const live = await liveModel(dbx);
  const threshold = live?.model.thresholds.find((t) => t.id === until.threshold_id);
  if (!threshold) return false;
  const [row] = await dbx.execute<{ yes: boolean }>(sql`
    SELECT EXISTS (SELECT 1 FROM contact_scores s WHERE s.contact_id = ${contactId} AND s.score_key = ${until.score_key} AND round(s.value) >= ${threshold.points}) AS yes`);
  return row?.yes === true;
}

export async function wakeWaiting(dbx: DbOrTx, contactIds: readonly string[]): Promise<void> {
  const ids = [...new Set(contactIds)];
  if (!ids.length) return;
  // A person waiting on time keeps the end of their wait (`resume_at`), which their next move puts back.
  await dbx.execute(sql`
    UPDATE journey_enrolments e SET resume_at = CASE WHEN e.waiting_on = 'time' THEN coalesce(e.resume_at, e.next_run_at) ELSE e.resume_at END, next_run_at = now()
    WHERE e.contact_id IN ${ids} AND e.state = 'active' AND (e.next_run_at IS NULL OR e.next_run_at > now())
      AND (e.waiting_on = 'activity' OR (e.waiting_on = 'time' AND EXISTS (SELECT 1 FROM journeys j WHERE j.id = e.journey_id AND j.reads_activity)))`);
}

export async function starterThresholds(dbx: DbOrTx): Promise<{ highest: string; lowest: string } | null> {
  const live = await liveModel(dbx);
  const sorted = [...(live?.model.thresholds ?? [])].sort((a, b) => a.points - b.points);
  return sorted.length ? { highest: sorted.at(-1)!.id, lowest: sorted[0]!.id } : null;
}

type Until = { kind: "activity"; match: ActivityMatch } | { kind: "score"; score_key: string; threshold_id: string; direction?: "up" | "down" };

/**
 * `outcome` is what nobody would reach ("nobody enters"), `missing` the sentence for a threshold never chosen, `it`
 * how the thing names what it reads ("it waits for").
 */
async function untilProblems(dbx: DbOrTx, u: Until, outcome: string, missing: string, it: string): Promise<{ blocking: string[]; advice: string[] }> {
  const blocking: string[] = [];
  const advice: string[] = [];
  if (u.kind === "activity" && u.match.kind === "page_view") {
    const siteId = u.match.site_id;
    const sites = (await dbx.select({ id: trackedSites.id, name: trackedSites.name, mode: trackedSites.mode }).from(trackedSites)).filter((s) => !siteId || s.id === siteId);
    if (siteId && sites.length === 0) blocking.push(`The site ${it} is no longer tracked: choose another.`);
    else if (!sites.some((s) => s.mode === "remember")) {
      blocking.push(
        sites.length === 1
          ? `${sites[0]!.name} does not remember visitors: switch it to Count and remember on Settings, Websites, or ${outcome}.`
          : `No tracked site remembers visitors: switch one to Count and remember on Settings, Websites, or ${outcome}.`,
      );
    }
  }
  if (u.kind === "activity" && u.match.kind === "form_answer" && (u.match.form_id || u.match.guide_id)) {
    const m = u.match;
    const holder = m.form_id
      ? (await dbx.select({ name: forms.name, fields: forms.fields }).from(forms).where(eq(forms.id, m.form_id)).limit(1))[0]
      : (await dbx.select({ name: guides.name, fields: guides.fields }).from(guides).where(eq(guides.id, m.guide_id!)).limit(1))[0];
    const asked = (holder?.fields ?? []).map((f) => (m.form_id && f.field === "attribute" ? `attr:${f.key ?? ""}` : f.field).toLowerCase());
    if (holder && !asked.includes(m.field.toLowerCase())) blocking.push(`${holder.name} no longer asks that question: choose the answer again.`);
  }
  if (u.kind === "score") {
    const live = await liveModel(dbx);
    const threshold = live?.model.thresholds.find((x) => x.id === u.threshold_id);
    if (!live || !scoringOn(live)) blocking.push(`Scoring is off: publish score rules on People, Scores, or ${outcome}.`);
    else if (!u.threshold_id) blocking.push(missing);
    else if (!threshold) blocking.push(`The threshold ${it} is not in the live score rules: choose one again.`);
    else if (u.score_key !== "main" && !live.model.groups.some((g) => g.id === u.score_key)) blocking.push(`The interest group ${it} is not in the live score rules: choose the score again.`);
    else advice.push(`Reads the score (rules version ${live.version}: ${threshold.name} at ${threshold.points}). A manager's change to the rules changes who reaches it.`);
  }
  return { blocking, advice };
}

const stepSays = (label: string, line: string) => `${label}: ${/^(Choose|The (site|threshold|interest group)|No tracked|Scoring is off)/.test(line) ? line.charAt(0).toLowerCase() + line.slice(1) : line}`;

export async function scoringTriggerProblems(dbx: DbOrTx, t: Trigger, def?: Pick<JourneyDefinition, "steps">): Promise<{ blocking: string[]; advice: string[] }> {
  const blocking: string[] = [];
  const advice: string[] = [];
  if (t.kind === "activity" || t.kind === "score") {
    const got = await untilProblems(dbx, t, "nobody enters", "Choose the threshold that starts it.", "it reads");
    blocking.push(...got.blocking);
    advice.push(...got.advice);
  }
  for (const p of def ? places(def) : []) {
    if (p.step.kind !== "wait_for") continue;
    const label = p.step.label || "Wait until";
    const got = await untilProblems(dbx, p.step.until, "nobody goes down Did it", "Choose the threshold it waits for.", "it waits for");
    blocking.push(...got.blocking.map((line) => stepSays(label, line)));
    for (const line of got.advice) if (!advice.includes(line)) advice.push(line);
  }
  return { blocking, advice };
}
