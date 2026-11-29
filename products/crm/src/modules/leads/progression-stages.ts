/**
 * What "ever reached" names (PROC-09 and N5, the configuration plan's Day 8):
 * a lead stage on the instance's list, an admin's own included, an
 * opportunity step by its stage's role (`modules/pipelines/roles.ts`, won and
 * lost by the stage's flags; qualified is the converted lead stage), or a
 * no-show. Pure, so the Leads list, the export and `list_leads` share it.
 */
export const REACHED_DEAL_STEPS = ["scoping", "trial", "proposal", "negotiation", "won", "lost"] as const;
export const NO_SHOW_STEP = "no_show";

/**
 * The opportunity steps' names earlier, Codefox's stage names: still
 * taken, from saved views, links and an agent's cached tools, each read as its
 * role.
 */
const REACHED_ALIASES: Readonly<Record<string, (typeof REACHED_DEAL_STEPS)[number]>> = {
  scoping_audit: "scoping",
  poc: "trial",
  proposal_commercials: "proposal",
  negotiation_decision: "negotiation",
  closed_won: "won",
  closed_lost: "lost",
};

/** A step "ever reached" can name: a lead stage key, an opportunity role, or no_show. */
export type LeadProgressStage = string;

/**
 * The step `value` names, or null for one it does not: a key of `stageKeys`
 * (the instance's lead stages, archived ones too), an opportunity role or its
 * old name, or no_show.
 */
export function reachedStep(value: string | null | undefined, stageKeys: readonly string[]): LeadProgressStage | null {
  const v = value?.trim();
  if (!v) return null;
  if (stageKeys.includes(v) || v === NO_SHOW_STEP || (REACHED_DEAL_STEPS as readonly string[]).includes(v)) return v;
  return REACHED_ALIASES[v] ?? null;
}
