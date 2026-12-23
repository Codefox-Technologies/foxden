/**
 * No database and no server imports: the browser uses `weightedCentimes`, and the page and its CSV export
 * apply one rule.
 */
import { seesTeam } from "@/modules/auth/sees-team";

export const DEAL_GROUPS = ["stage", "owner", "brand", "source"] as const;
export type DealGroupBy = (typeof DEAL_GROUPS)[number];

/**
 * Settings `deal_stuck_days` and `deal_moved_days`. Open that long in one stage is stuck, unless the stage
 * says otherwise (`rotting_days`); "moved" is a stage entered within the other.
 */
interface FocusRules {
  stuckDays: number;
  movedDays: number;
}
export const FOCUS_RULE_DEFAULTS: FocusRules = { stuckDays: 30, movedDays: 7 };

/** `deal_warmth_bands`; `warmthBand` reads it. */
interface WarmthBands {
  cold: number;
  warm: number;
}
export const WARMTH_BAND_DEFAULTS: WarmthBands = { cold: 30, warm: 60 };

/**
 * Setting `deal_warmth_score`: up to `recency` points for the last activity, fading as `recency × e^(-idle
 * days / fadeDays)`, plus up to `frequency` points for `touches` activities in the last 30 days.
 */
export interface DealWarmthWeights {
  recency: number;
  fadeDays: number;
  frequency: number;
  touches: number;
}
export const DEAL_WARMTH_WEIGHT_DEFAULTS: DealWarmthWeights = { recency: 70, fadeDays: 7, frequency: 30, touches: 6 };

/** `deal_stage_age_shown_days`: from how many days in one stage a card shows them, below the stuck line. */
export const STAGE_AGE_SHOWN_DEFAULT = 5;

export function focusRules(settings: { dealStuckDays: number; dealMovedDays: number }): FocusRules {
  return { stuckDays: settings.dealStuckDays, movedDays: settings.dealMovedDays };
}

export const FOCI = ["closing", "overdue", "attention", "moved"] as const;
export type Focus = (typeof FOCI)[number];

export type AttentionReason = "overdue" | "cold" | "stuck";

interface FocusRow {
  status: "open" | "won" | "lost";
  /** The expected close, a business date (YYYY-MM-DD). */
  expectedClose: string | null;
  /** Whole days; for a closed deal, since it closed. */
  stageAgeDays: number;
  /** Below the team's `deal_warmth_bands`. */
  cold: boolean;
  /** Its stage's own days before stuck; null or absent is the team's `stuckDays`. */
  stageRottingDays?: number | null;
}

/** Its close date has passed, it went cold, or it sat in one stage too long. */
export function attentionReasons(deal: FocusRow, today: string, rules: FocusRules): AttentionReason[] {
  if (deal.status !== "open") return [];
  const reasons: AttentionReason[] = [];
  if (deal.expectedClose && deal.expectedClose < today) reasons.push("overdue");
  if (deal.cold) reasons.push("cold");
  if (deal.stageAgeDays >= (deal.stageRottingDays ?? rules.stuckDays)) reasons.push("stuck");
  return reasons;
}

function closesThisMonth(deal: FocusRow, today: string): boolean {
  return deal.status === "open" && !!deal.expectedClose && deal.expectedClose.slice(0, 7) === today.slice(0, 7);
}

export function matchesFocus(deal: FocusRow, focus: Focus, today: string, rules: FocusRules): boolean {
  switch (focus) {
    case "closing":
      return closesThisMonth(deal, today);
    case "overdue":
      return attentionReasons(deal, today, rules).includes("overdue");
    case "attention":
      return attentionReasons(deal, today, rules).length > 0;
    case "moved":
      return deal.stageAgeDays < rules.movedDays;
  }
}

/**
 * Rounded half up once per deal, in integer minor units: the same rounding as Overview's weighted pipeline
 * (`modules/reporting/sales-overview.ts`), so the two pages agree to the cent.
 */
export function weightedCentimes(value: bigint, probability: number): bigint {
  return (value * BigInt(probability) + 50n) / 100n;
}

export interface CurrencyTotal {
  currency: string;
  total: bigint;
}

/** Largest first. Two currencies are never added together. */
export function byCurrency(entries: Iterable<{ currency: string; value: bigint }>): CurrencyTotal[] {
  const totals = new Map<string, bigint>();
  for (const { currency, value } of entries) totals.set(currency, (totals.get(currency) ?? 0n) + value);
  return [...totals.entries()]
    .map(([currency, total]) => ({ currency, total }))
    .sort((a, b) => (a.total === b.total ? a.currency.localeCompare(b.currency) : a.total < b.total ? 1 : -1));
}

interface PulseRow extends FocusRow {
  valueCentimes: string | null;
  currency: string;
  /** 0 to 100; null where nobody set one. */
  stageProbability: number | null;
  ownerId: string | null;
  /** Listed with a badge, left out of every figure here. */
  testRecord: boolean;
}

const money = (deal: PulseRow) => (deal.valueCentimes ? BigInt(deal.valueCentimes) : 0n);
const valued = (rows: PulseRow[]) => rows.map((d) => ({ currency: d.currency, value: money(d) })).filter((e) => e.value > 0n);

export interface PipelinePulse {
  open: { count: number; values: CurrencyTotal[]; noValue: number };
  weighted: CurrencyTotal[];
  /** Open deals in a stage without a weight: counted in `open`, not in `weighted`. */
  unweighted: number;
  closing: { count: number; values: CurrencyTotal[] };
  attention: { count: number } & Record<AttentionReason, number>;
  moved: { count: number; won: number; lost: number };
  /** Test records in the rows, left out of everything above. */
  tests: number;
}

/**
 * An admin or a manager reads the owner the page picked, or the whole team (undefined); a member reads
 * their own whatever was picked, as on the Overview (`weekScope`). The list under it still shows every
 * record.
 */
export function summaryOwner(viewer: { id: string; role: string; seesTeam?: boolean | null }, picked: string | undefined): string | undefined {
  return seesTeam(viewer) ? picked : viewer.id;
}

/** `rows` are one pipeline's (and one owner's, when the page has one). */
export function pipelinePulse(rows: PulseRow[], today: string, rules: FocusRules): PipelinePulse {
  const real = rows.filter((d) => !d.testRecord);
  const open = real.filter((d) => d.status === "open");
  const weightedOn = open.filter((d) => d.stageProbability !== null);
  const closing = open.filter((d) => closesThisMonth(d, today));
  const flagged = open.map((d) => attentionReasons(d, today, rules)).filter((r) => r.length > 0);
  const moved = real.filter((d) => matchesFocus(d, "moved", today, rules));
  return {
    open: { count: open.length, values: byCurrency(valued(open)), noValue: open.filter((d) => !money(d)).length },
    weighted: byCurrency(weightedOn.map((d) => ({ currency: d.currency, value: weightedCentimes(money(d), d.stageProbability!) })).filter((e) => e.value > 0n)),
    unweighted: open.length - weightedOn.length,
    closing: { count: closing.length, values: byCurrency(valued(closing)) },
    attention: {
      count: flagged.length,
      overdue: flagged.filter((r) => r.includes("overdue")).length,
      cold: flagged.filter((r) => r.includes("cold")).length,
      stuck: flagged.filter((r) => r.includes("stuck")).length,
    },
    moved: {
      count: moved.length,
      won: moved.filter((d) => d.status === "won").length,
      lost: moved.filter((d) => d.status === "lost").length,
    },
    tests: rows.length - real.length,
  };
}

interface OwnerLoad {
  /** null: open deals nobody owns. */
  ownerId: string | null;
  open: number;
  values: CurrencyTotal[];
  weighted: CurrencyTotal[];
}

export function ownerLoads(rows: PulseRow[]): OwnerLoad[] {
  const groups = new Map<string | null, PulseRow[]>();
  for (const deal of rows) {
    if (deal.testRecord || deal.status !== "open") continue;
    groups.set(deal.ownerId, [...(groups.get(deal.ownerId) ?? []), deal]);
  }
  return [...groups.entries()]
    .map(([ownerId, deals]) => ({
      ownerId,
      open: deals.length,
      values: byCurrency(valued(deals)),
      weighted: byCurrency(
        deals
          .filter((d) => d.stageProbability !== null)
          .map((d) => ({ currency: d.currency, value: weightedCentimes(money(d), d.stageProbability!) }))
          .filter((e) => e.value > 0n),
      ),
    }))
    .sort((a, b) => Number(a.ownerId === null) - Number(b.ownerId === null) || b.open - a.open);
}

/** The one rule for the badge, the bars on My Week's radar and the CSV export. */
export function warmthBand(score: number, bands: WarmthBands): "warm" | "cooling" | "cold" {
  return score >= bands.warm ? "warm" : score >= bands.cold ? "cooling" : "cold";
}
