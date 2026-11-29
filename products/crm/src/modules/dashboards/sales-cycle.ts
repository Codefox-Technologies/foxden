import { MAIN_STEPS, type MainStep } from "@/modules/milestones/steps";
import type { Viz } from "./spec";

/**
 * The Sales cycle numbers as dashboard builtins (Bastian's PRD
 * section 6, "The numbers"), each read from the funnel read model
 * (modules/funnel) and never counted again here. Pure and database-free, so
 * the widget schema, the gallery and the tests read one list; `builtins.ts`
 * loads them.
 */

/** The Sales cycle dashboard Fennec ships: not a row, but its template opened as a dashboard nobody owns. */
export const SALES_CYCLE = "sales_cycle";

/** Section 5, "Three kinds of number": every widget's label says which. */
export type SalesKind = "funnel" | "in_the_period" | "now";

interface SalesFamily {
  kind: SalesKind;
  /** The ways it can be drawn, its default first. */
  viz: readonly Viz[];
  /** Its numbers in order: a single number or a line shows one of them. */
  numbers: readonly string[];
  /**
   * Its numbers also hold the pipelines' own milestone steps (PROC-08), which
   * are data: the run and the catalogue add them (`mainChain`, `routeSteps`).
   */
  steps?: "main" | "route";
}

/**
 * Each builtin, what kind of number it is, how it can be drawn and the numbers
 * it holds. A rate (`RATES`) is a share; every other number is a count whose
 * list is its read model's drill of the same key.
 */
export const SALES_BUILTINS = {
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
 * Section 5, "Three kinds of number": a Funnel number counts the companies
 * whose first `startStep` falls in the period. Reached out unless the widget
 * names another step; Booked-to-sat is of the companies whose first discovery
 * was booked.
 */
export function salesStart(id: SalesBuiltinId): MainStep {
  return id === "booked_to_sat" ? "discovery_booked" : "outreach_attempted";
}

/**
 * The steps a Funnel number's group can start at: any main step, but no later
 * than Discovery booked for Booked-to-sat, since a group that starts at
 * Discovery sat has all sat. Empty for a number that is not a Funnel one.
 */
export function startSteps(id: SalesBuiltinId): readonly MainStep[] {
  if (SALES_BUILTINS[id].kind !== "funnel") return [];
  return id === "booked_to_sat" ? MAIN_STEPS.slice(0, MAIN_STEPS.indexOf("discovery_booked") + 1) : MAIN_STEPS;
}

/**
 * The numbers a widget can show as one number or a line: a funnel's steps
 * begin where its group does, so none before `startStep`. The first is the
 * one a widget that names none shows.
 */
export function salesNumbers(id: SalesBuiltinId, startStep?: string, numbers: readonly string[] = SALES_BUILTINS[id].numbers): readonly string[] {
  // A pipeline's own step on the main funnel comes after the opportunity, so it stays whatever the group's start.
  const at = (step: string) => (MAIN_STEPS as readonly string[]).indexOf(step);
  return startStep ? numbers.filter((n) => at(n) < 0 || at(n) >= at(startStep)) : numbers;
}

/** The numbers that are shares, not counts. */
export const RATES: readonly string[] = ["show_rate", "booked_to_sat"];

/** One number of a Sales cycle widget, as the page draws it and get_dashboard returns it. */
export interface SalesRow {
  /** The number (`SALES_BUILTINS`), or `<number>:<reason|stage>:<value>` for a line of its breakdown. */
  key: string;
  /** A count, or for a rate its share from 0 to 1 (null with nothing to divide). */
  value: number | null;
  /** The read model's drill key that lists it: as many rows as a count says, a rate's `of.count`. */
  drill: string;
  /** A funnel step: the share of the step before that got this far. */
  conversion?: number | null;
  /** A route step: its share of the group's opportunities. */
  share?: number | null;
  /** A rate: what it divides. */
  of?: { count: number; total: number };
  /** With a comparison: the same number for the period before, null for no earlier data. */
  previous?: number | null;
}
