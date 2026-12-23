import { eq, sql } from "drizzle-orm";
import { MAILABILITY_JOINS } from "@/lib/audience/consent";
import { WHY_LEFT_OUT } from "@/lib/campaigns/campaigns";
import type { Db } from "@/lib/db/client";
import { journeyEnrolments, journeys, journeyVersions, type ExitReason } from "@/lib/db/schema";
import { runEmailChecks } from "@/lib/design/checks";
import { currentSegments, rulesBefore, topicsBefore } from "../check";
import { evaluate, whoMatches } from "../conditions";
import { emailSteps, type JourneyDefinition } from "../definition";
import { evaluateJourneySelfPause, pauseJourneyForCarrier } from "../selfpause";
import { tellStalled } from "../notify";
import { stallOf } from "../stall";
import { triggerWords, plainNames } from "../words";
import { endEnrolment } from "./leave";
import { resumeForDomain } from "../control";
import { watchJourneyDomains, whyStopped } from "../domains";
import { ENTERED } from "../figures";

/**
 * Every area's blocking email checks run again over a live journey's emails (a testimonial withdrawn while a journey
 * quotes it): one that fails pauses it.
 */

export const CHECK_EVERY_MS = 5 * 60_000;
const PAGE = 500;

interface Row {
  id: string;
  contact_id: string;
  carrier_id: string | null;
  version_id: string;
  entered_at: string;
  goal_met_at: string | null;
}

export async function runCheck(db: Db, journeyId: string, now: Date): Promise<{ left: number }> {
  const [journey] = await db.select().from(journeys).where(eq(journeys.id, journeyId)).limit(1);
  if (!journey || (journey.state !== "live" && journey.state !== "paused")) return { left: 0 };
  await db.update(journeys).set({ nextCheckAt: new Date(now.getTime() + CHECK_EVERY_MS) }).where(eq(journeys.id, journeyId));
  const versions = new Map((await db.select().from(journeyVersions).where(eq(journeyVersions.journeyId, journeyId))).map((v) => [v.id, v.definition]));
  const live = journey.liveVersionId ? versions.get(journey.liveVersionId) : undefined;
  let left = 0;
  let after = "";
  for (;;) {
    const page = (await db.execute(sql`
      SELECT id, contact_id, carrier_id, version_id, entered_at, goal_met_at FROM journey_enrolments
      WHERE journey_id = ${journeyId} AND state IN ('active', 'held') AND id > ${after}
      ORDER BY id LIMIT ${PAGE}`)) as unknown as Row[];
    if (!page.length) break;
    left += await checkPage(db, page, versions, live, now);
    after = page.at(-1)!.id;
    if (page.length < PAGE) break;
  }
  await recordGoals(db, journeyId, versions, now);
  if (journey.state === "live") {
    const { stop } = await watchJourneyDomains(db, journeyId, false, now);
    if (stop) await db.transaction((tx) => pauseJourneyForCarrier(tx, journeyId, "domain", whyStopped(stop), now));
    else {
      await evaluateJourneySelfPause(db, journeyId, now);
      if (live) await emailChecksStillPass(db, journeyId, live);
    }
  } else if (journey.pauseReason === "domain") {
    const { lift } = await watchJourneyDomains(db, journeyId, true, now);
    if (lift) await resumeForDomain(db, journeyId, lift.map((d) => d.domain), now);
  }
  await watchStall(db, journeyId, live ?? null, now);
  return { left };
}

async function checkPage(db: Db, page: Row[], versions: Map<string, JourneyDefinition>, live: JourneyDefinition | undefined, now: Date): Promise<number> {
  const leaving = new Map<string, { reason: ExitReason; detail: string | null }>();
  const topic = live?.topic_id ?? [...versions.values()][0]?.topic_id;
  if (topic) {
    const why = (await db.execute(sql`
      SELECT e.id, (${WHY_LEFT_OUT}) AS why, c.id AS here FROM journey_enrolments e
      LEFT JOIN contacts c ON c.id = e.contact_id ${MAILABILITY_JOINS(topic)}
      WHERE e.id IN ${page.map((r) => r.id)}`)) as unknown as Array<{ id: string; why: string | null; here: string | null }>;
    for (const r of why) {
      if (!r.here) leaving.set(r.id, { reason: "erased", detail: null });
      else if (r.why) leaving.set(r.id, { reason: "not_mailable", detail: r.why });
    }
  }
  const byVersion = new Map<string, Row[]>();
  for (const r of page) if (!leaving.has(r.id)) byVersion.set(r.version_id, [...(byVersion.get(r.version_id) ?? []), r]);
  for (const [versionId, rows] of byVersion) {
    const def = versions.get(versionId);
    if (!def) continue;
    const ids = rows.map((r) => r.id);
    if (def.exit.on_goal && def.goal) {
      const met = await evaluate(db, ids, def.goal.condition, now);
      for (const r of rows) if (r.goal_met_at || (met.has(r.id) && now.getTime() - new Date(r.entered_at).getTime() <= def.goal.within_days * 86_400_000)) leaving.set(r.id, { reason: "goal", detail: null });
    }
    if (def.exit.when) for (const id of await evaluate(db, ids, def.exit.when, now)) if (!leaving.has(id)) leaving.set(id, { reason: "exit_rule", detail: null });
    if (def.exit.on_stop_matching) {
      const where = await whoMatches(db, def.trigger, now);
      if (where && !("error" in where)) {
        const still = (await db.execute(sql`
          SELECT e.id FROM journey_enrolments e JOIN contacts c ON c.id = e.contact_id WHERE e.id IN ${ids} AND ${where}`)) as unknown as Array<{ id: string }>;
        const matching = new Set(still.map((r) => r.id));
        for (const id of ids) if (!matching.has(id) && !leaving.has(id)) leaving.set(id, { reason: "stopped_matching", detail: null });
      }
    }
  }
  let left = 0;
  for (const r of page) {
    const why = leaving.get(r.id);
    if (!why) continue;
    const done = await db.transaction(async (tx) => {
      const [e] = await tx.select().from(journeyEnrolments).where(eq(journeyEnrolments.id, r.id)).for("update").limit(1);
      if (!e || e.endedAt) return false;
      if (why.reason === "goal" && !e.goalMetAt) await tx.update(journeyEnrolments).set({ goalMetAt: now }).where(eq(journeyEnrolments.id, e.id));
      return endEnrolment(tx, e, why.reason, { now, detail: why.detail });
    });
    if (done) left++;
  }
  return left;
}

async function recordGoals(db: Db, journeyId: string, versions: Map<string, JourneyDefinition>, now: Date): Promise<void> {
  for (const [versionId, def] of versions) {
    if (!def.goal) continue;
    const since = new Date(now.getTime() - def.goal.within_days * 86_400_000).toISOString();
    let after = "";
    for (;;) {
      const rows = (await db.execute(sql`
        SELECT id FROM journey_enrolments
        WHERE journey_id = ${journeyId} AND version_id = ${versionId} AND goal_met_at IS NULL AND ${ENTERED}
          AND entered_at >= ${since} AND id > ${after}
        ORDER BY id LIMIT ${PAGE}`)) as unknown as Array<{ id: string }>;
      if (!rows.length) break;
      const met = [...(await evaluate(db, rows.map((r) => r.id), def.goal.condition, now))];
      if (met.length) await db.execute(sql`UPDATE journey_enrolments SET goal_met_at = ${now.toISOString()} WHERE id IN ${met} AND goal_met_at IS NULL`);
      after = rows.at(-1)!.id;
      if (rows.length < PAGE) break;
    }
  }
}

/** Each email is read for the people it goes to, as the start read them. */
async function emailChecksStillPass(db: Db, journeyId: string, def: JourneyDefinition): Promise<void> {
  const segs = await currentSegments(db, def);
  for (const e of emailSteps(def)) {
    const found = await runEmailChecks(db, { kind: "journey", id: journeyId, step: e.id, document: e.document, subject: e.subject, audience: { rules: rulesBefore(def, e.id, segs), topics: topicsBefore(def), words: triggerWords(def.trigger, plainNames(def)) } });
    if (found.blocking.length) {
      await db.transaction((tx) => pauseJourneyForCarrier(tx, journeyId, "blocked", `"${e.label}": ${found.blocking[0]}`));
      return;
    }
  }
}

async function watchStall(db: Db, journeyId: string, live: JourneyDefinition | null, now: Date): Promise<void> {
  await db.transaction(async (tx) => {
    const [j] = await tx.select().from(journeys).where(eq(journeys.id, journeyId)).for("update").limit(1);
    if (!j) return;
    const stall = await stallOf(tx, j, live, now);
    const stuck = stall.scanSince !== null || stall.due !== null;
    if (stuck && !j.stallToldAt) {
      await tellStalled(tx, { id: j.id, name: j.name }, stall.scanSince ? "scan" : "advance");
      await tx.update(journeys).set({ stallToldAt: now }).where(eq(journeys.id, journeyId));
    } else if (!stuck && j.stallToldAt) {
      await tx.update(journeys).set({ stallToldAt: null }).where(eq(journeys.id, journeyId));
    }
  });
}
