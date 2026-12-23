import { activitySourceKey } from "@/lib/activity-source";
import type { LeadStageMove } from "./stage-history";

/**
 * What the lead detail page computes from rows it already has: the stage
 * journey and the activity feed's groups.
 *
 * Kept out of the page so they can be tested: the stage trail decides what a
 * rep reads as "stuck", and a dwell time that is quietly wrong is worse than
 * no dwell time at all.
 */

const DAY = 86_400_000;

/**
 * How many moves the trail shows. The page fetches one MORE than this: that
 * extra row is the stage the shown window opens at, and without it the oldest
 * visible stage was dated to the lead's creation — a stage it may never have
 * been created at, holding every earlier move as one enormous dwell.
 */
export const TRAIL_MOVES = 20;

export interface TrailStep {
  stage: string;
  /** When the lead entered this stage. */
  at: Date;
  /** How long it sat there — until the next move, or until now for the last. */
  dwellMs: number;
  actorName: string | null;
  /** `calendar`, `arctic` — what moved it when no person did. */
  source: string | null;
  /** Where the lead started. Nothing moved it here, so nobody set it. */
  origin: boolean;
  /** The window opens here because older moves were cut, not because the lead began here. */
  truncated: boolean;
}

/**
 * Every stage this lead has been at, in order, with how long it stayed.
 *
 * The audit trail only records MOVES, so the stage a lead was created at has no
 * row of its own — it is the `from` of the first move, dated at the lead's
 * creation. Without that first step the trail would start at the second stage
 * and the slowest part of most leads (the days before anyone called) would be
 * the one part invisible.
 */
export function stageTrail(input: {
  /** As `leadStageHistory` returns them: newest first. */
  moves: LeadStageMove[];
  createdAt: Date;
  /** Where the lead is now — the trail's only source when it has never moved. */
  currentStage: string;
  now?: Date;
}): TrailStep[] {
  const now = input.now ?? new Date();
  // Whether history was cut off is a fact about the QUERY, so it is read off
  // what the query returned — before the filter below can hide it. The page
  // asks for one row past the window; if it got one, there is older history,
  // and that stays true even when the extra row is the one dropped for
  // carrying no status. Deciding it after the filter is how a single
  // null-status audit row in the newest 21 made the trail announce the lead
  // was created at the stage the window happens to open in.
  const truncated = input.moves.length > TRAIL_MOVES;
  // A row whose payload carried no status tells us nothing about where the lead
  // went, and drawing it as a nameless stage would read as data loss.
  const moves = [...input.moves].filter((m) => m.to).reverse();
  // One row past the window is an anchor, not a guess: its `to` is the stage the
  // shown history opens in and its `at` is when the lead entered it.
  const extra = moves.length > TRAIL_MOVES ? moves.shift() : undefined;

  const steps: TrailStep[] = [
    {
      stage: extra ? extra.to : (moves[0]?.from ?? input.currentStage),
      // Truncated with no anchor row to date it, the head step sits at the
      // oldest move we can see, which gives it no dwell. That is the honest
      // answer: we know which stage the window opens in and not how long the
      // lead had already been there. Dating it at the lead's creation would
      // hand it every day since, which is the lie this guard exists to stop.
      at: extra?.at ?? (truncated ? (moves[0]?.at ?? input.createdAt) : input.createdAt),
      dwellMs: 0,
      actorName: null,
      source: null,
      // Only an untruncated trail may claim the lead was created where it starts.
      origin: !truncated,
      truncated,
    },
    ...moves.map((m) => ({
      stage: m.to,
      at: m.at,
      dwellMs: 0,
      actorName: m.actorName,
      source: m.source,
      origin: false,
      truncated: false,
    })),
  ];

  return steps.map((step, i) => ({
    ...step,
    // Clamped: audit rows are written in transaction order, but a backfilled or
    // imported one can carry an earlier timestamp than the row before it, and a
    // negative dwell would print as "-3d".
    dwellMs: Math.max(0, (steps[i + 1]?.at ?? now).getTime() - step.at.getTime()),
  }));
}

/** "2d", "9h", "<1h" — a dwell, at the coarsest unit that still says something. */
export function dwellLabel(ms: number): string {
  if (ms >= DAY) return `${Math.round(ms / DAY)}d`;
  const hours = Math.round(ms / 3_600_000);
  return hours >= 1 ? `${hours}h` : "<1h";
}

export type JourneyState = "done" | "current" | "skipped" | "upcoming";

export interface JourneyStep {
  stage: string;
  state: JourneyState;
  /** The lead's latest visit to this stage, or null for one it never reached. */
  visit: TrailStep | null;
}

/**
 * The working stages as one journey: the ones the lead has passed, where it
 * is, the ones it skipped and the ones ahead. A stage the lead reached and
 * later moved back from is ahead again, so it reads as upcoming. A lead off the
 * ladder (converted, nurture, disqualified) is read up to the furthest working
 * stage it reached.
 */
export function journeySteps(trail: TrailStep[], stages: readonly string[], current: string): JourneyStep[] {
  const visits = new Map<string, TrailStep>();
  // Oldest first, so the latest visit to a stage is the one kept.
  for (const step of trail) visits.set(step.stage, step);
  const at = stages.indexOf(current);
  const furthest = at >= 0 ? at : Math.max(-1, ...stages.map((stage, i) => (visits.has(stage) ? i : -1)));
  return stages.map((stage, i) => {
    const visit = visits.get(stage) ?? null;
    const state: JourneyState =
      i === at ? "current" : i <= furthest ? (visit ? "done" : "skipped") : "upcoming";
    return { stage, state, visit: state === "upcoming" ? null : visit };
  });
}

/** What the activity feed filters by, in the order its chips show. */
export const ACTIVITY_GROUPS = ["calls", "emails", "meetings", "notes", "updates"] as const;
export type ActivityGroup = (typeof ACTIVITY_GROUPS)[number];

/**
 * Which group a timeline entry belongs to. A synced Gmail message is stored as
 * a note, so its source decides, not its kind. Stage moves, finished tasks and
 * the system's own lines are updates.
 */
export function activityGroup(item: { kind: string; payload?: unknown }): ActivityGroup {
  if (item.kind === "call") return "calls";
  if (item.kind === "meeting") return "meetings";
  if (item.kind === "email_sent" || item.kind === "email_event") return "emails";
  if (item.kind === "note") {
    const source = activitySourceKey(item.payload);
    return source === "gmailSync" || source === "gmailImport" || source === "outlookSync" || source === "outlookImport"
      ? "emails"
      : "notes";
  }
  return "updates";
}

/**
 * A LinkedIn outreach message: a note whose payload names the linkedin channel,
 * the way reporting keys it (`linkedinSent`). A plain note carries no channel,
 * so it is not one.
 */
function isLinkedinNote(item: { kind: string; payload?: unknown }): boolean {
  if (item.kind !== "note" || typeof item.payload !== "object" || item.payload === null) return false;
  return (item.payload as { channel?: unknown }).channel === "linkedin";
}

/**
 * The conversation group of a touch that has happened, else null: a call, a
 * meeting, an email or a LinkedIn message, but not an open or a click (the
 * other side's) and not a meeting still ahead. Last contact and touchpoints on
 * every record page count these, as the leads list's "Last touch" does.
 */
export function touchGroup(item: { kind: string; payload?: unknown; occurredAt: Date }, now: Date): "calls" | "emails" | "meetings" | "linkedin" | null {
  if (item.occurredAt > now || item.kind === "email_event") return null;
  if (isLinkedinNote(item)) return "linkedin";
  const group = activityGroup(item);
  return group === "calls" || group === "emails" || group === "meetings" ? group : null;
}
