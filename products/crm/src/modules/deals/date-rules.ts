import { and, eq, gt, inArray, sql, type SQL } from "drizzle-orm";
import { businessDateString } from "@/common/business-days";
import { businessTimeZone } from "@/config/env";
import type { DbOrTx } from "@/db/client";
import { automationDatesSeen, automationRules, deals, pipelines, pipelineStages, type RuleConditions } from "@/db/schema";
import { activeCustomFields } from "@/modules/custom-fields/service";
import { OBJECTS } from "@/modules/data-model/catalog";
import { placeMatches } from "@/modules/automations/place";
import { enqueueJob } from "@/modules/jobs/service";
import { roleOf } from "@/modules/pipelines/roles";

/**
 * `deal_date_near` fires when a date on a deal (built-in, or a `cf.<key>` date field) is a rule's number
 * of days away. Looked at once a day, an hour before the working day starts. A rule tells of each date
 * once (`automation_dates_seen`); moving the date asks again.
 */

type Status = "open" | "won" | "lost";
/** The deals each date still means something on: nobody is reminded of the expected close of a won deal. */
const BUILT_IN: Record<string, { on: readonly Status[]; day: () => SQL }> = {
  renewsOn: { on: ["won"], day: () => sql`${deals.renewsOn}` },
  expectedClose: { on: ["open"], day: () => sql`${deals.expectedClose}` },
  agreedStartAt: { on: ["open", "won"], day: () => sql`(${deals.agreedStartAt} AT TIME ZONE ${businessTimeZone()})::date` },
  suggestedWinbackDate: { on: ["lost"], day: () => sql`${deals.suggestedWinbackDate}` },
};
const OWN = "cf.";
const OWN_ON: readonly Status[] = ["open", "won"];

export const MAX_DAYS_AWAY = 730;

export interface DealDateField {
  key: string;
  label: string;
  on: "open" | "won" | "lost" | "open_won";
}

export async function dealDateFields(db: DbOrTx): Promise<DealDateField[]> {
  const own = (await activeCustomFields(db, "deal")).filter((f) => f.type === "date");
  const on = (statuses: readonly Status[]) => statuses.join("_") as DealDateField["on"];
  return [
    ...Object.entries(BUILT_IN).map(([key, field]) => ({ key, label: OBJECTS.deal.fields.find((f) => f.key === key)!.label, on: on(field.on) })),
    ...own.map((f) => ({ key: `${OWN}${f.key}`, label: f.label, on: on(OWN_ON) })),
  ];
}

/** Null when it can. */
export async function dateRuleProblem(db: DbOrTx, rule: { trigger: string; conditions: RuleConditions }): Promise<string | null> {
  if (rule.trigger !== "deal_date_near") return null;
  const fields = await dealDateFields(db);
  return fields.some((f) => f.key === rule.conditions.dateField)
    ? null
    : `"${String(rule.conditions.dateField)}" is not a date a rule can watch. The dates are ${fields.map((f) => `${f.key} (${f.label})`).join(", ")}.`;
}

/** Both YYYY-MM-DD. */
const plus = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const words = (day: string) => new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(`${day}T00:00:00Z`));

/** Both days counted, only on the statuses that date still means something on. */
function dealsDated(tx: DbOrTx, field: string, from: string, to: string) {
  const builtIn = BUILT_IN[field];
  const day = builtIn ? sql<string>`${builtIn.day()}::text` : sql<string>`${deals.customFields}->>${field.slice(OWN.length)}::text`;
  return tx
    .select({ id: deals.id, title: deals.title, contactId: deals.contactId, ownerId: deals.ownerId, day, pipelineSlug: pipelines.slug, brandId: pipelines.brandId, stage: { slug: pipelineStages.slug, role: pipelineStages.role, isWon: pipelineStages.isWon, isLost: pipelineStages.isLost } })
    .from(deals)
    .innerJoin(pipelines, eq(pipelines.id, deals.pipelineId))
    .innerJoin(pipelineStages, eq(pipelineStages.id, deals.stageId))
    .where(and(inArray(deals.status, [...(builtIn?.on ?? OWN_ON)]), sql`${day} BETWEEN ${from} AND ${to}`));
}

/** `told`, or only old. Answers the ones that were not marked yet. */
async function markSeen(tx: DbOrTx, ruleId: string, field: string, told: boolean, found: ReadonlyArray<{ id: string; day: string }>): Promise<Set<string>> {
  const fresh = new Set<string>();
  for (let i = 0; i < found.length; i += 1000) {
    const rows = found.slice(i, i + 1000).map((d) => ({ ruleId, dealId: d.id, field, day: d.day, told }));
    for (const row of await tx.insert(automationDatesSeen).values(rows).onConflictDoNothing().returning({ dealId: automationDatesSeen.dealId })) fresh.add(row.dealId);
  }
  return fresh;
}

/**
 * Run when a date rule is made, switched on or changed: the dates already nearer than its days are marked
 * old and stay quiet, so it never floods anybody on its first morning.
 */
export async function startDateRule(tx: DbOrTx, rule: { id: string; trigger: string; conditions: RuleConditions }, today = businessDateString()): Promise<void> {
  if (rule.trigger !== "deal_date_near") return;
  const { dateField: field, daysAway: days } = rule.conditions;
  if (!field || days === undefined) return;
  await tx.delete(automationDatesSeen).where(and(eq(automationDatesSeen.ruleId, rule.id), eq(automationDatesSeen.told, false), gt(automationDatesSeen.day, plus(today, days))));
  if (days > 0) await markSeen(tx, rule.id, field, false, await dealsDated(tx, field, today, plus(today, days - 1)));
}

/** `today` is the business day. Answers how many deals it told of. */
export async function runDealDates(tx: DbOrTx, today: string): Promise<number> {
  const rules = await tx
    .select({ id: automationRules.id, brandId: automationRules.brandId, conditions: automationRules.conditions })
    .from(automationRules)
    .where(and(eq(automationRules.trigger, "deal_date_near"), eq(automationRules.enabled, true)))
    // A rule saved during the look waits for it, so its new days start from what was told.
    .for("share");
  const labels = new Map((await dealDateFields(tx)).map((f) => [f.key, f.label]));
  let told = 0;
  for (const { id: ruleId, brandId, conditions } of rules) {
    const { dateField: field, daysAway: days } = conditions;
    // A field archived since stops reminding; its rule's row says so (rule-state.ts).
    const label = field && labels.get(field);
    if (!label || days === undefined) continue;
    // Every date this near and not told of, including one set late or from a morning the server was off, never
    // one already behind today. Only the deals the rule is for are marked: one that moves into its stage later
    // is told of then.
    const near = (await dealsDated(tx, field, today, plus(today, days))).filter(
      (d) => (!brandId || brandId === d.brandId) && placeMatches(conditions, { pipelineSlug: d.pipelineSlug, stageSlug: d.stage.slug, stageRole: roleOf(d.stage) }),
    );
    const fresh = await markSeen(tx, ruleId, field, true, near);
    for (const deal of near) {
      if (!fresh.has(deal.id)) continue;
      await enqueueJob(tx, "automation.evaluate", {
        trigger: "deal_date_near",
        ruleId,
        dealId: deal.id,
        contactId: deal.contactId,
        ownerId: deal.ownerId,
        brandId: deal.brandId,
        pipelineSlug: deal.pipelineSlug,
        stageSlug: deal.stage.slug,
        stageRole: roleOf(deal.stage),
        about: `${deal.title}. ${label}: ${words(deal.day)}`,
      });
      told += 1;
    }
  }
  return told;
}
