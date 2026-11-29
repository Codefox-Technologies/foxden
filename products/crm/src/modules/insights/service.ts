import { desc } from "drizzle-orm";
import type { LlmClient } from "@codefox/shared/ai/index.ts";
import { newId } from "@/common/ids";
import { businessDaysAgo } from "@/common/business-days";
import { features } from "@/config/env";
import type { DbOrTx } from "@/db/client";
import { teamNarratives } from "@/db/schema";
import { fennecGatewayClient } from "@/modules/llm/gateway-node";
import { gatewayRefusal } from "@/modules/llm/refusal";
import { predictionAccuracy, targetProgress } from "@/modules/reporting/service";
import { normalizePeriodStart } from "@/modules/targets/service";

/**
 * Claude-written team-insights summary (brief §26). Generated once a day by a
 * nightly job (bounded spend), gated on the LLM gateway. The dashboard reads the
 * latest stored paragraph — it never calls the gateway on a page load.
 */

const TEAM_NARRATIVE_PROMPT_VERSION = "2026-10-07.1";

const SYSTEM_PROMPT =
  "You are a concise B2B sales-operations analyst. Given the team's " +
  "current metrics as JSON, write 2-3 plain-language sentences a sales manager " +
  "can read in ten seconds: how likely the team is to hit target this period, and " +
  "anything that needs attention (e.g. reps " +
  "whose pipeline can't cover their gap). No preamble, no markdown, no bullet " +
  "points, no numbers the JSON doesn't contain — just the sentences.";

/**
 * Compact metric bundle the narrative is written from. It carries no funnel
 * conversion: the activity counts convert into nothing (Bastian's PRD
 * section 8 item 3), and the Sales funnel's own conversion is on its dashboard.
 *
 * "This month" is the month of `today`, the business date the narrative is
 * filed under. It was the UTC clock's, and the job runs at 02:15 business time
 * — 22:15 UTC the day before in Dubai — so the summary dated the 1st described
 * the month that had just ended.
 */
export async function teamInsightInputs(
  db: DbOrTx,
  today: string,
): Promise<Record<string, unknown>> {
  const now = new Date();
  const from90 = businessDaysAgo(90, now);
  const [targets, accuracy] = await Promise.all([
    targetProgress(db, { period: "month", periodStart: normalizePeriodStart("month", today) }),
    predictionAccuracy(db, { from: from90, to: now }),
  ]);
  // A rep with a target in two currencies has a row in each, and short in both
  // would be named twice to the model writing about them.
  const repsBelowCoverage = [
    ...new Set(
      targets.reps
        .filter((r) => r.pipelineCoveragePct != null && r.pipelineCoveragePct < 100)
        .map((r) => r.name)
        .filter((n): n is string => Boolean(n)),
    ),
  ];
  return {
    period: "this month",
    teamAttainmentPct: targets.team?.attainmentPct ?? null,
    repsBelowCoverage,
    predictionBrierScore: accuracy.brierScore,
    scoredDeals: accuracy.scoredDeals,
  };
}

type TeamNarrativeResult = { narrativeId: string } | { skipped: string };

/** Generate + upsert today's narrative. Degrades to a no-op when the gateway is
 *  unconfigured or refuses, or the reply is empty. Pass `db`, not a transaction (network call). */
export async function generateTeamNarrative(
  db: DbOrTx,
  today: string,
  client: LlmClient = fennecGatewayClient(),
): Promise<TeamNarrativeResult> {
  if (!features.module("insights")) return { skipped: "module_off" };
  if (!client.configured) return { skipped: "gateway_unconfigured" };
  const inputs = await teamInsightInputs(db, today);
  let raw: string;
  try {
    raw = await client.complete({ system: SYSTEM_PROMPT, user: JSON.stringify(inputs), maxTokens: 300, tier: "fast" });
  } catch (err) {
    // A refusal only a manager can lift is a skip (tomorrow's run asks again); an outage retries.
    const refusal = gatewayRefusal(err);
    if (refusal) return { skipped: `gateway_${refusal}` };
    throw err;
  }
  const narrative = raw.trim().slice(0, 2000);
  if (!narrative) return { skipped: "empty_reply" };

  const modelVersion = `${client.provider}:fast`;
  const id = newId("tnar");
  await db
    .insert(teamNarratives)
    .values({ id, generatedOn: today, narrative, modelVersion, promptVersion: TEAM_NARRATIVE_PROMPT_VERSION })
    .onConflictDoUpdate({
      target: teamNarratives.generatedOn,
      set: { narrative, modelVersion, promptVersion: TEAM_NARRATIVE_PROMPT_VERSION },
    });
  return { narrativeId: id };
}

export interface TeamNarrative {
  narrative: string;
  generatedOn: string;
}

/** The most recent stored narrative, or null if none has been generated yet. */
export async function latestTeamNarrative(db: DbOrTx): Promise<TeamNarrative | null> {
  const rows = await db
    .select({ narrative: teamNarratives.narrative, generatedOn: teamNarratives.generatedOn })
    .from(teamNarratives)
    .orderBy(desc(teamNarratives.generatedOn))
    .limit(1);
  return rows[0] ?? null;
}
