/**
 * Pure. "Ever reached" names a lead stage on the instance's list, an opportunity step by its stage's role
 * (won and lost by flags; qualified is the converted lead stage), or a no-show.
 */
export const REACHED_DEAL_STEPS = ["scoping", "trial", "proposal", "negotiation", "won", "lost"] as const;
export const NO_SHOW_STEP = "no_show";

/** Older names of the opportunity steps, still taken from saved views, links and an agent's cached tools. */
const REACHED_ALIASES: Readonly<Record<string, (typeof REACHED_DEAL_STEPS)[number]>> = {
  scoping_audit: "scoping",
  poc: "trial",
  proposal_commercials: "proposal",
  negotiation_decision: "negotiation",
  closed_won: "won",
  closed_lost: "lost",
};

/** A lead stage key, an opportunity role, or no_show. */
export type LeadProgressStage = string;

/** Null for one it does not know. `stageKeys` are the instance's lead stages, archived ones too. */
export function reachedStep(value: string | null | undefined, stageKeys: readonly string[]): LeadProgressStage | null {
  const v = value?.trim();
  if (!v) return null;
  if (stageKeys.includes(v) || v === NO_SHOW_STEP || (REACHED_DEAL_STEPS as readonly string[]).includes(v)) return v;
  return REACHED_ALIASES[v] ?? null;
}
