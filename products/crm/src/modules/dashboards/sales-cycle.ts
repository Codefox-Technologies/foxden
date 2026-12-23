import { MAIN_STEPS, type MainStep } from "@/modules/milestones/steps";
import type { Viz } from "./spec";

/**
 * Pure and database-free. Each number is read from the funnel read model (modules/funnel) and never
 * counted again here; `builtins.ts` loads them.
 */

/** Not a row: its template opened as a dashboard nobody owns. */
export const SALES_CYCLE = "sales_cycle";

/** Every widget's label says which kind it is. */
export type SalesKind = "funnel" | "in_the_period" | "now";

interface SalesFamily {
  kind: SalesKind;
  /** Its default first. */
  viz: readonly Viz[];
  /** In order: a single number or a line shows one of them. */
  numbers: readonly string[];
  /**
   * Its numbers also hold the pipelines' own milestone steps, which are data: the run and the catalogue add
   * them.
   */
  steps?: "main" | "route";
}

/**
 * A rate (`RATES`) is a share; every other number is a count whose list is its read model's drill of the
 * same key.
 */
const SALES_BUILTINS = {
  sales_funnel: { kind: "funnel", viz: ["funnel", "bar", "table", "number"], numbers: MAIN_STEPS, steps: "main" },
  route_steps: { kind: "funnel", viz: ["bar", "table", "number"], numbers: [], steps: "route" },
  ways_out: { kind: "funnel", viz: ["table", "bar", "number"], numbers: ["dropped_out", "nurtured", "lost", "without_discovery"] },
  booked_to_sat: { kind: "funnel", viz: ["number"], numbers: ["booked_to_sat"] },
  meeting_activity: {
    kind: "in_the_period",
    viz: ["table", "bar", "line", "number"],
    numbers: ["outreach_attempts", "conversations", "booked", "sat", "no_show", "rescheduled", "cancelled", "show_rate", "not_recorded"],
  },
  meetings_now: {
    kind: "now",
    viz: ["table", "bar", "number"],
    numbers: ["yet_to_sit", "not_recorded", "no_show_not_rebooked", "rebook_overdue"],
  },
} as const satisfies Record<string, SalesFamily>;
export type SalesBuiltinId = keyof typeof SALES_BUILTINS;

export function isSalesBuiltin(id: string): id is SalesBuiltinId {
  return Object.hasOwn(SALES_BUILTINS, id);
}

export function salesFamily(id: SalesBuiltinId): SalesFamily {
  return SALES_BUILTINS[id];
}

/**
 * A Funnel number counts the companies whose first `startStep` falls in the period: Reached out unless the
 * widget names another. Booked-to-sat is of the companies whose first discovery was booked.
 */
export function salesStart(id: SalesBuiltinId): MainStep {
  return id === "booked_to_sat" ? "discovery_booked" : "outreach_attempted";
}

/**
 * No later than Discovery booked for Booked-to-sat, since a group that starts at Discovery sat has all
 * sat. Empty for a number that is not a Funnel one.
 */
export function startSteps(id: SalesBuiltinId): readonly MainStep[] {
  if (SALES_BUILTINS[id].kind !== "funnel") return [];
  return id === "booked_to_sat" ? MAIN_STEPS.slice(0, MAIN_STEPS.indexOf("discovery_booked") + 1) : MAIN_STEPS;
}

/** None before `startStep`, where the group begins. The first is the one shown when a widget names none. */
export function salesNumbers(id: SalesBuiltinId, startStep?: string, numbers: readonly string[] = SALES_BUILTINS[id].numbers): readonly string[] {
  // A pipeline's own step on the main funnel comes after the opportunity, so it stays whatever the group's
  // start.
  const at = (step: string) => (MAIN_STEPS as readonly string[]).indexOf(step);
  return startStep ? numbers.filter((n) => at(n) < 0 || at(n) >= at(startStep)) : numbers;
}

export const RATES: readonly string[] = ["show_rate", "booked_to_sat"];

export interface SalesRow {
  /** The number, or `<number>:<reason|stage>:<value>` for a line of its breakdown. */
  key: string;
  /** A count, or for a rate its share from 0 to 1 (null with nothing to divide). */
  value: number | null;
  /** The read model's drill key that lists it: as many rows as a count says, a rate's `of.count`. */
  drill: string;
  /** A funnel step: the share of the step before that got this far. */
  conversion?: number | null;
  /** A route step: its share of the group's opportunities. */
  share?: number | null;
  of?: { count: number; total: number };
  /** With a comparison: the same number for the period before, null for no earlier data. */
  previous?: number | null;
}
