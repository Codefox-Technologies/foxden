/**
 * Stage roles (Anselm): what an opportunity stage is for, so a rule
 * asks the role and never the stage's name. An instance gives its own stages
 * their roles (the board's stage ⋯, Settings → Pipelines, `update_stage`).
 * Pure and import-free, so the schema, the screens and the tests share it.
 *
 * Won and lost are the stage's `isWon` / `isLost` flags and read as roles
 * here; the rest are the open stages a rule knows:
 * - `qualified`: where a converted lead's opportunity starts (the partner
 *   ladder's Qualified, the lead progress's Converted).
 * - `scoping`, `trial`: the discovery and proof steps some teams run before a
 *   proposal (lead progress).
 * - `proposal`: the offer is out (the partner ladder's Proposal).
 * - `negotiation`: terms are being agreed (the negotiation milestone, the
 *   partner ladder's Decision).
 * An open stage with no role is one no rule asks about.
 *
 * The lead stages need none: they are the `lead_status` state machine, whose
 * keys already are their roles (meeting booked is `discovery_booked`, meeting
 * held `discovery_completed`), and an instance renames only their labels.
 */
export const STAGE_ROLES = ["qualified", "scoping", "trial", "proposal", "negotiation"] as const;
export type StageRole = (typeof STAGE_ROLES)[number];

export const isStageRole = (value: unknown): value is StageRole => (STAGE_ROLES as readonly unknown[]).includes(value);

/** Every role a stage can read as, won and lost included. */
export type StageRoleOrClose = StageRole | "won" | "lost";

/** A stage's role, its won or lost flag first. */
export function roleOf(stage: { role?: string | null; isWon?: boolean | null; isLost?: boolean | null }): StageRoleOrClose | null {
  if (stage.isWon) return "won";
  if (stage.isLost) return "lost";
  return isStageRole(stage.role) ? stage.role : null;
}
