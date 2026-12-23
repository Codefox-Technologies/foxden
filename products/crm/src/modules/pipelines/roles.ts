/**
 * What an open stage is for: a rule asks the role and never the stage's name. Import-free, so the schema
 * and the screens share it. Won and lost are the stage's `isWon` / `isLost` flags and read as roles here.
 * `qualified`: where a converted lead's opportunity starts. `scoping`, `trial`: discovery and proof steps
 * before a proposal. `proposal`: the offer is out. `negotiation`: terms are being agreed. Lead stages need
 * none: their `lead_status` keys already are their roles.
 */
export const STAGE_ROLES = ["qualified", "scoping", "trial", "proposal", "negotiation"] as const;
export type StageRole = (typeof STAGE_ROLES)[number];

export const isStageRole = (value: unknown): value is StageRole => (STAGE_ROLES as readonly unknown[]).includes(value);

export type StageRoleOrClose = StageRole | "won" | "lost";

/** The won or lost flag wins over the stored role. */
export function roleOf(stage: { role?: string | null; isWon?: boolean | null; isLost?: boolean | null }): StageRoleOrClose | null {
  if (stage.isWon) return "won";
  if (stage.isLost) return "lost";
  return isStageRole(stage.role) ? stage.role : null;
}
