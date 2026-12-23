import { features } from "@/config/env";
import type { DbOrTx } from "@/db/client";
import { handedToGrowth } from "@/modules/integrations/growth/sequences";
import type { RuleConditions } from "@/db/schema";
import { dateRuleProblem } from "@/modules/deals/date-rules";
import { paperReach, withPaperState } from "./paper-rules";

/**
 * Said on the rule's row and by list_automations, so a rule that does nothing never looks live.
 * `inactive`: the whole rule does nothing here. `stepsOff`: the rule runs, and its sequence actions do
 * nothing.
 */
const SEQUENCE_ACTIONS: ReadonlySet<string> = new Set(["enroll_in_sequence", "stop_sequence"]);

/** Why a rule may not be saved with a sequence action, and what its row says while it holds one. */
export const SEQUENCES_OFF = "Fennec no longer sends sequences, so the steps that add someone to a sequence or stop one (enroll_in_sequence, stop_sequence) do nothing here.";

function sequenceActions(rule: { actions: unknown }): "all" | "some" | "none" {
  const actions = Array.isArray(rule.actions) ? (rule.actions as Array<{ type?: unknown }>) : [];
  const n = actions.filter((a) => SEQUENCE_ACTIONS.has(String(a?.type))).length;
  return n === 0 ? "none" : n === actions.length ? "all" : "some";
}

/** Null while a rule's sequence actions reach somewhere; else the sentence that says they are off. */
export async function sequencesOff(db: DbOrTx): Promise<string | null> {
  let words: string | null = SEQUENCES_OFF;
  // Handed to Growth and still linked: the two actions ask Growth, which sends.
  if (features.growthLink()) words = (await handedToGrowth(db)) ? null : `${SEQUENCES_OFF} Hand Fennec's sequences over on Swift's Outreach page, and they ask Swift instead.`;
  return words;
}

/** Every rule with `inactive` and `stepsOff`: why it, or part of it, does nothing here; null when it runs whole. */
export async function withRuleState<T extends { trigger: string; actions: unknown; conditions: RuleConditions }>(
  db: DbOrTx,
  rules: readonly T[],
): Promise<Array<T & { inactive: string | null; stepsOff: string | null }>> {
  const off = await sequencesOff(db);
  const dated = new Map<T, string>();
  for (const rule of rules) {
    if (rule.trigger === "deal_date_near" && (await dateRuleProblem(db, { trigger: rule.trigger, conditions: rule.conditions }))) {
      dated.set(rule, "The date it watches is no longer a field, so it reminds of nothing. Choose another date.");
    }
  }
  return withPaperState(rules, paperReach()).map((rule, i) => {
    const uses = off ? sequenceActions(rule) : "none";
    return { ...rule, inactive: rule.inactive ?? dated.get(rules[i]!) ?? (uses === "all" ? off : null), stepsOff: uses === "some" ? off : null };
  });
}
