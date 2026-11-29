import { configuredStageLabel, type LeadStageLabels } from "@/modules/leads/stage-labels";
import { roleOf, type StageRoleOrClose } from "@/modules/pipelines/roles";
import { STAGE_KEY } from "@/modules/leads/stage-roles";

/**
 * The one ladder a referral moves along (PRD P-3).
 *
 * The stages Bastian listed span two different systems: `leads.status` runs the
 * early life, then conversion creates a `deals` row and `pipeline_stages` takes
 * over. A partner should never have to know that, so the portal shows one
 * continuous ladder — mapped here, in one pure function, rather than in a
 * component where the rules would drift.
 *
 * Four decisions in this mapping came from reading Bastian's list rather than
 * transcribing it:
 *
 *  - **Qualified is on the ladder.** It was missing from the list, and it is the
 *    moment that matters — where a lead becomes a deal and where the partner's
 *    percentage gets confirmed. Leaving it out hides the single transition a
 *    partner most wants to see.
 *  - **Proposal & Commercials is ONE rung**, under its real name. It is one
 *    seeded pipeline stage; showing two would mean splitting a live stage,
 *    which reorders every existing deal and moves the funnel's historical
 *    baseline. That is a CRM change with reporting consequences, not a portal
 *    detail.
 *  - **Decision is a real rung.** It is where deals sit longest. A partner
 *    watching a deal go quiet between "proposal" and "deal", with no rung to
 *    explain it, will ring you.
 *  - **There is a terminal rung.** Without one a dead referral sits on the board
 *    forever and the portal quietly becomes a list of unanswered questions. The
 *    fact and the date are shown; the reason never is — `lost_reason`,
 *    `objections`, `competitor` and the win-back fields stay inside the CRM.
 *
 * And the one that would bite: **"Won" is not "paid"**. Closed Won ends the
 * sale; it does not start the commission clock. That starts at
 * `referral_revenue_started_on`, the date Codefox first *collects* revenue.
 * Labelling this rung "Deal" would invite a partner to expect payment, so it is
 * labelled Won and the revenue-start state is shown beside it (P-5). That holds
 * on every instance: a won stage renamed "Paid" or "Invoice settled" still reads
 * Won, because the instance's word is the one that would promise the money.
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

/**
 * Not a rung either: a lead in nurture, parked to come back to later (Bastian's
 * PRD of 5 October). It has no position on the ladder, but it has not ended,
 * so a partner reads "On hold" and it stays among the open referrals.
 */
export const ON_HOLD = "on_hold" as const;

export type ReferralStage = LadderRung | typeof NOT_PROCEEDING | typeof ON_HOLD;

/** A lead's status: a key of the lead stage list, an admin's own stage included (migration 0146). */
type LeadStatus = string;

/**
 * The rung each stage role stands for (Anselm: the rungs used to be
 * Codefox's seeded stage slugs). A stage's role is the instance's own choice
 * (`modules/pipelines/roles.ts`), so a reseller whose offer stage is
 * "Quotation" gives it the proposal role and its partners see Proposal. Roles
 * with no rung (scoping, trial) and stages with no role are placed by
 * `stageRung` from where they sit.
 */
const ROLE_RUNG: Partial<Record<StageRoleOrClose, ReferralStage>> = {
  qualified: "qualified",
  proposal: "proposal",
  negotiation: "decision",
  won: "won",
  lost: NOT_PROCEEDING,
};

/** The rung a stage's role stands for, or undefined. */
function roleRung(stage: StageFlags): ReferralStage | undefined {
  const role = roleOf(stage);
  return role ? ROLE_RUNG[role] : undefined;
}

/** Whether a stage's role (or won or lost flag) is a rung of its own, so it needs no placing. */
export const hasRung = (stage: StageFlags): boolean => roleRung(stage) !== undefined;

/**
 * Exhaustive over `lead_status`: this is a `Record` keyed by the enum's own
 * union, so adding a value to `lead_status` fails the type check here until
 * someone decides what a partner should see for it.
 *
 * `converted` has no rung of its own — a converted lead's position is its
 * deal's, which is why `referralStage` needs both halves.
 */
const LEAD_RUNG: Record<string, ReferralStage> = {
  [STAGE_KEY.start]: "received",
  // We called, emailed or messaged and nobody has replied yet: the partner
  // reads "We're reaching out", which tells them the introduction is in hand.
  [STAGE_KEY.attempted]: "reaching_out",
  [STAGE_KEY.reached]: "in_contact",
  [STAGE_KEY.meeting_booked]: "discovery_booked",
  // The meeting-held stage is shown to the partner as "Discovery held", the
  // same fact in the partner's own words.
  [STAGE_KEY.meeting_held]: "discovery_held",
  [STAGE_KEY.parked]: ON_HOLD,
  [STAGE_KEY.disqualified]: NOT_PROCEEDING,
};

/**
 * A stage whose role has no rung, or that has no role.
 *
 * Guessing forward is the dangerous direction — reading a new "Legal review"
 * stage as `won` would tell a partner they had earned a commission they had
 * not — so the floor is Qualified: a deal cannot exist without having been
 * qualified into one, which makes it the last rung statable truthfully.
 *
 * But the inverse matters too. If the new stage is a *terminal* one, calling it
 * Qualified shows a dead referral as live, and the partner waits on something
 * that ended. `pipeline_stages` already records which stages are won and lost,
 * so the flags decide it rather than the role.
 *
 * And a mid-pipeline one is placed, not floored, when we know where it sits.
 * Settings → Pipelines adds a stage at the end of the open run, after
 * Negotiation, so a "Contract signing" stage read as Qualified for as long as a
 * deal sat in it, and the partner watched it go backwards. It takes the rung of
 * the nearest stage with a rung at or before it in its own pipeline — never one
 * after it, and never Won, so the floor still holds.
 */
export interface StageFlags {
  role?: string | null;
  isWon?: boolean | null;
  isLost?: boolean | null;
}

/** Where a stage sits in its pipeline, and where that pipeline keeps its stages that have a rung. */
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
  /** The slug of the stage its deal sits at, if it has been converted. */
  dealStageSlug?: string | null;
  /** That stage's role and terminal flags: what decides its rung. */
  dealStageFlags?: StageFlags;
  /** Where that stage sits, so an unmapped open stage is placed rather than floored. */
  dealStagePlace?: StagePlace;
}

/**
 * Where a referral stands, as one answer across both systems.
 *
 * The deal wins when there is one: once converted, the deal is the live record
 * and the lead's `converted` status is just a pointer to it. A referral that
 * converts therefore moves along one ladder without changing identity or losing
 * its history in the list.
 */
export function referralStage(position: ReferralPosition): ReferralStage {
  if (position.dealStageSlug) {
    return stageRung(position.dealStageFlags ?? {}, position.dealStagePlace);
  }
  const status = position.leadStatus;
  if (!status) {
    // A deal-only referral with no stage should not be reachable — a deal
    // always has a stage — but answering "qualified" is the truthful floor.
    return "qualified";
  }
  if (status === STAGE_KEY.converted) {
    // Converted, but its deal was not readable — most often because the deal
    // was re-attributed to another partner, in which case its current stage is
    // not this partner's to see. Qualification is the last thing we can state.
    return "qualified";
  }
  // A stage an admin added has no role: the lead is being worked, so the partner reads "In contact".
  return LEAD_RUNG[status] ?? "in_contact";
}

/** Terminal referrals are listed apart from the ones still moving. */
export function isOpen(stage: ReferralStage): boolean {
  return stage !== NOT_PROCEEDING && stage !== "won";
}

/** Position on the ladder, for ordering and for a progress indicator. */
export function rungIndex(stage: ReferralStage): number | null {
  if (stage === NOT_PROCEEDING || stage === ON_HOLD) return null;
  return LADDER_RUNGS.indexOf(stage);
}

/**
 * The lead stage behind each early rung — `LEAD_RUNG` read backwards — so the
 * workspace's own word for the stage is the partner's word for the rung.
 *
 * Not proceeding is not here: it is a disqualified lead and a lost deal alike,
 * so neither stage's label speaks for it, and it keeps the portal's own words.
 * On hold is not a rung, and keeps the portal's own words too.
 */
const RUNG_LEAD_STATUS: Partial<Record<LadderRung, LeadStatus>> = {
  received: STAGE_KEY.start,
  reaching_out: STAGE_KEY.attempted,
  in_contact: STAGE_KEY.reached,
  discovery_booked: STAGE_KEY.meeting_booked,
  discovery_held: STAGE_KEY.meeting_held,
};

/** This instance's own words for the rungs, where it has any; the rest read from the catalogue. */
export type RungWords = Partial<Record<ReferralStage, string>>;

/**
 * A stage's name where it is the instance's own, or null where the portal has
 * a word for it: a stage whose role has a rung and that still carries the name
 * it was seeded with (`showsOwnName` false, migration 0137) reads the portal's
 * word, "Decision" rather than "Negotiation / Decision". Any other name is one
 * the instance chose, and a partner reads it as it stands, but only on an open
 * rung: a lost stage only ever reads "Not proceeding", because its name can
 * carry the reason, and a won stage only ever reads "Won", because its name can
 * promise the payment.
 */
export function ownStageName(stage: StageFlags & { name?: string | null; showsOwnName?: boolean | null }): string | null {
  if (!stage.name) return null;
  return roleRung(stage) && stage.showsOwnName === false ? null : stage.name;
}

/**
 * The instance's words for the ladder.
 *
 * An early rung takes the configured label of its lead stage; an open deal rung
 * the name of the pipeline's stage with that role, once renamed. `configuredStageLabel`
 * rather than `stageLabel`, so a workspace that configured nothing keeps the
 * partner's words ("Received", "Discovery held") instead of the CRM's ("New",
 * "Discovery sat").
 */
export function rungWords(
  labels: LeadStageLabels,
  stages: readonly { role: string | null; name: string; showsOwnName: boolean }[],
  /** The portal's own word for a step (`portal_step_words`), over everything else. */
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
 * The ladder in the four steps a partner follows: submitted, contacted, in
 * discussion, won (the brief of 13 October: "submitted, contacted, in
 * discussion, won or lost").
 *
 * The nine rungs stay the record, and the referral page still lists them with
 * their dates. They are too fine for a glance: "Discovery held", "Qualified" and
 * "Decision" are our own stages, and a partner on a phone wants to know whether
 * we are talking to their contact or not. So the rungs fold into four phases
 * here, once, rather than in each screen that draws them.
 *
 * On hold is parked after contact, so it sits in Contacted; the screens badge
 * it. Not proceeding is the fifth answer and has no step: it ends the journey
 * wherever it stopped.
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
 * How far an ENDED referral got before it stopped, as a phase index. Fennec
 * keeps no stage history, so this reads what it can prove: a deal means it was
 * discussed, a held discovery likewise, and anything else ended after it was
 * submitted. Never further than the proof.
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
