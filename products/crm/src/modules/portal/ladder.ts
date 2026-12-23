import { configuredStageLabel, type LeadStageLabels } from "@/modules/leads/stage-labels";
import { roleOf, type StageRoleOrClose } from "@/modules/pipelines/roles";
import { STAGE_KEY } from "@/modules/leads/stage-roles";

/**
 * One ladder over two systems: `leads.status`, then the deal's pipeline stage. A referral that ended shows
 * the fact and the date, never the reason: `lost_reason`, `objections`, `competitor` and the win-back
 * fields must stay inside the CRM. "Won" is not "paid": the commission clock starts at
 * `referral_revenue_started_on`, so a won stage always reads Won, even one renamed "Paid", because that
 * word would promise money.
 */
export const LADDER_RUNGS = [
  "received",
  "reaching_out",
  "in_contact",
  "discovery_booked",
  "discovery_held",
  "qualified",
  "proposal",
  "decision",
  "won",
] as const;

export type LadderRung = (typeof LADDER_RUNGS)[number];

/** Not a rung: a referral that ended. It has no position on the ladder. */
export const NOT_PROCEEDING = "not_proceeding" as const;

/** A lead in nurture: not a rung, but not ended either, so it stays among the open referrals. */
export const ON_HOLD = "on_hold" as const;

export type ReferralStage = LadderRung | typeof NOT_PROCEEDING | typeof ON_HOLD;

/** A key of the lead stage list, an admin's own stage included. */
type LeadStatus = string;

/**
 * A stage's role is the instance's own choice. Roles with no rung (scoping, trial) and stages with no role
 * are placed by `stageRung` from where they sit.
 */
const ROLE_RUNG: Partial<Record<StageRoleOrClose, ReferralStage>> = {
  qualified: "qualified",
  proposal: "proposal",
  negotiation: "decision",
  won: "won",
  lost: NOT_PROCEEDING,
};

function roleRung(stage: StageFlags): ReferralStage | undefined {
  const role = roleOf(stage);
  return role ? ROLE_RUNG[role] : undefined;
}

/** By its role, or its won or lost flag, so it needs no placing. */
export const hasRung = (stage: StageFlags): boolean => roleRung(stage) !== undefined;

/**
 * `converted` has no rung of its own: a converted lead's position is its deal's, which is why
 * `referralStage` needs both halves.
 */
const LEAD_RUNG: Record<string, ReferralStage> = {
  [STAGE_KEY.start]: "received",
  // Nobody has replied yet, but the introduction is in hand.
  [STAGE_KEY.attempted]: "reaching_out",
  [STAGE_KEY.reached]: "in_contact",
  [STAGE_KEY.meeting_booked]: "discovery_booked",
  [STAGE_KEY.meeting_held]: "discovery_held",
  [STAGE_KEY.parked]: ON_HOLD,
  [STAGE_KEY.disqualified]: NOT_PROCEEDING,
};

/**
 * For a stage with no rung of its own. Never guess forward: reading an unknown stage as `won` would tell a
 * partner they had earned a commission. The floor is Qualified, which every deal has passed. The won and
 * lost flags decide a terminal stage, so a dead referral never reads as live. An open one takes the rung
 * of the nearest stage with a rung at or before it in its pipeline, never one after it and never Won.
 */
export interface StageFlags {
  role?: string | null;
  isWon?: boolean | null;
  isLost?: boolean | null;
}

interface StagePlace {
  position: number;
  pipeline: readonly { role: string | null; position: number }[];
}

export function stageRung(flags: StageFlags = {}, place?: StagePlace): ReferralStage {
  const known = roleRung(flags);
  if (known) return known;
  if (!place) return "qualified";
  // Only an open stage with a rung anchors it, so a stage added after the won stage still reads as open.
  const before = place.pipeline
    .filter((s) => s.position <= place.position && isOpen(roleRung({ role: s.role }) ?? NOT_PROCEEDING))
    .sort((a, b) => b.position - a.position)[0];
  return (before && roleRung({ role: before.role })) ?? "qualified";
}

interface ReferralPosition {
  /** The lead's status, if this referral began life as a lead. */
  leadStatus?: LeadStatus | null;
  /** If it has been converted. */
  dealStageSlug?: string | null;
  /** Its role and terminal flags decide its rung. */
  dealStageFlags?: StageFlags;
  /** So an unmapped open stage is placed rather than floored. */
  dealStagePlace?: StagePlace;
}

/** The deal wins when there is one: once converted, the lead's status is only a pointer to it. */
export function referralStage(position: ReferralPosition): ReferralStage {
  if (position.dealStageSlug) {
    return stageRung(position.dealStageFlags ?? {}, position.dealStagePlace);
  }
  const status = position.leadStatus;
  if (!status) {
    // The truthful floor for a deal with no stage, which should not happen.
    return "qualified";
  }
  if (status === STAGE_KEY.converted) {
    // Converted, but its deal was not readable, most often because it was re-attributed to another partner,
    // whose stage is not this partner's to see. Qualification is the last thing we can state.
    return "qualified";
  }
  // A stage an admin added has no role: the lead is being worked, so the partner reads "In contact".
  return LEAD_RUNG[status] ?? "in_contact";
}

export function isOpen(stage: ReferralStage): boolean {
  return stage !== NOT_PROCEEDING && stage !== "won";
}

export function rungIndex(stage: ReferralStage): number | null {
  if (stage === NOT_PROCEEDING || stage === ON_HOLD) return null;
  return LADDER_RUNGS.indexOf(stage);
}

/**
 * `LEAD_RUNG` read backwards, so the workspace's word for the stage is the partner's word for the rung.
 * Not proceeding is both a disqualified lead and a lost deal, so it keeps the portal's own words, and so
 * does On hold.
 */
const RUNG_LEAD_STATUS: Partial<Record<LadderRung, LeadStatus>> = {
  received: STAGE_KEY.start,
  reaching_out: STAGE_KEY.attempted,
  in_contact: STAGE_KEY.reached,
  discovery_booked: STAGE_KEY.meeting_booked,
  discovery_held: STAGE_KEY.meeting_held,
};

/** Where it has any; the rest read from the catalogue. */
export type RungWords = Partial<Record<ReferralStage, string>>;

/**
 * Null where the portal has a word for it: a stage with a rung that still has its seeded name. A name the
 * instance chose is shown as it stands, but only on an open rung: a lost stage's name can carry the reason
 * and a won stage's can promise the payment.
 */
export function ownStageName(stage: StageFlags & { name?: string | null; showsOwnName?: boolean | null }): string | null {
  if (!stage.name) return null;
  return roleRung(stage) && stage.showsOwnName === false ? null : stage.name;
}

/**
 * An early rung takes the configured label of its lead stage, an open deal rung the renamed name of the
 * pipeline's stage with that role. `configuredStageLabel`, not `stageLabel`, so a workspace that
 * configured nothing keeps the partner's words instead of the CRM's.
 */
export function rungWords(
  labels: LeadStageLabels,
  stages: readonly { role: string | null; name: string; showsOwnName: boolean }[],
  /** The portal's own word for a step (`portal_step_words`) wins over everything else. */
  own: readonly string[] = [],
): RungWords {
  const words: RungWords = {};
  for (const rung of LADDER_RUNGS) {
    const status = RUNG_LEAD_STATUS[rung];
    const label = status ? configuredStageLabel(labels, status) : "";
    if (label) words[rung] = label;
  }
  for (const stage of stages) {
    const rung = roleRung({ role: stage.role });
    const name = ownStageName(stage);
    if (rung && isOpen(rung) && name) words[rung] = name;
  }
  for (const rung of LADDER_RUNGS) {
    const word = configuredStageLabel(own, rung);
    if (word) words[rung] = word;
  }
  return words;
}

/**
 * The nine rungs folded into the four steps a partner follows. On hold sits in Contacted; Not proceeding
 * has no step and ends the journey wherever it stopped.
 */
export const REFERRAL_PHASES = ["submitted", "contacted", "discussion", "won"] as const;

export type ReferralPhase = (typeof REFERRAL_PHASES)[number] | typeof NOT_PROCEEDING;

const RUNG_PHASE: Record<ReferralStage, ReferralPhase> = {
  received: "submitted",
  reaching_out: "contacted",
  in_contact: "contacted",
  on_hold: "contacted",
  discovery_booked: "discussion",
  discovery_held: "discussion",
  qualified: "discussion",
  proposal: "discussion",
  decision: "discussion",
  won: "won",
  not_proceeding: NOT_PROCEEDING,
};

export function referralPhase(stage: ReferralStage): ReferralPhase {
  return RUNG_PHASE[stage];
}

/**
 * Fennec keeps no stage history, so this reads only what it can prove: a deal or a held discovery means it
 * was discussed, anything else ended after it was submitted.
 */
export function endedPhaseIndex(referral: {
  dealId: string | null;
  reachedOn: Partial<Record<LadderRung, string>>;
}): number {
  if (referral.dealId || referral.reachedOn.discovery_held || referral.reachedOn.qualified) {
    return REFERRAL_PHASES.indexOf("discussion");
  }
  return 0;
}
