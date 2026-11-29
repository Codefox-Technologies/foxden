/**
 * What the Opportunities page reads off the rows it already holds: the four
 * working views (closing this month, past the close date, needs attention,
 * moved this week) and the pipeline summary above the board. Plain functions,
 * so the page, its CSV export and the tests apply one rule. No database and no
 * server imports: the board's own column totals use `weightedCentimes` in the
 * browser.
 */
import { seesTeam } from "@/modules/auth/sees-team";

/** What the opportunities board groups by: its columns are one of these. */
export const DEAL_GROUPS = ["stage", "owner", "brand", "source"] as const;
export type DealGroupBy = (typeof DEAL_GROUPS)[number];

/**
 * The team's two day counts (DEAL-10, the configuration plan's Day 6), the
 * settings `deal_stuck_days` and `deal_moved_days`, changed by the pencil on the
 * pipeline summary: open this long in one stage and a deal is stuck, unless the
 * stage says otherwise (`rotting_days`, Corwin); "moved" is a stage
 * entered within the other (a new deal, a move, a close). The defaults are what
 * the code held.
 */
interface FocusRules {
  stuckDays: number;
  movedDays: number;
}
export const FOCUS_RULE_DEFAULTS: FocusRules = { stuckDays: 30, movedDays: 7 };

/** Where a deal's warmth turns cold and warm (`deal_warmth_bands`; `warmthBand` in components/ui.tsx reads it). */
export interface WarmthBands {
  cold: number;
  warm: number;
}
export const WARMTH_BAND_DEFAULTS: WarmthBands = { cold: 30, warm: 60 };

/**
 * How an open deal's warmth (0 to 100) is made (N2, the re-scan; the
 * setting `deal_warmth_score`): up to `recency` points for its last activity,
 * fading as `recency × e^(−idle days / fadeDays)`, plus up to `frequency`
 * points for `touches` activities in the last 30 days. The defaults are what
 * the nightly job held: 70·e^(−idle/7) + 30·min(count/6, 1).
 */
export interface DealWarmthWeights {
  recency: number;
  fadeDays: number;
  frequency: number;
  touches: number;
}
export const DEAL_WARMTH_WEIGHT_DEFAULTS: DealWarmthWeights = { recency: 70, fadeDays: 7, frequency: 30, touches: 6 };

/** From how many days in one stage a card shows them (N3; `deal_stage_age_shown_days`), below the stuck line. */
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
  /** Whole days since the deal entered its current stage (for a closed deal, since it closed). */
  stageAgeDays: number;
  /** Its warmth band is cold: below the team's `deal_warmth_bands` (`warmthBand` in components/ui.tsx). */
  cold: boolean;
  /** Its stage's own days before stuck; null or absent is the team's `stuckDays`. */
  stageRottingDays?: number | null;
}

/** Why an open deal needs someone: its close date has passed, it went cold, or it sat in one stage too long. */
export function attentionReasons(deal: FocusRow, today: string, rules: FocusRules): AttentionReason[] {
  if (deal.status !== "open") return [];
  const reasons: AttentionReason[] = [];
  if (deal.expectedClose && deal.expectedClose < today) reasons.push("overdue");
  if (deal.cold) reasons.push("cold");
  if (deal.stageAgeDays >= (deal.stageRottingDays ?? rules.stuckDays)) reasons.push("stuck");
  return reasons;
}

/** Open, with an expected close in the business month `today` is in (passed or not). */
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
 * One deal's weighted value: its value times its stage's weight, rounded half
 * up once per deal, in integer minor units. The same rounding as Overview's
 * weighted pipeline (`modules/reporting/sales-overview.ts`), so the two pages
 * agree to the cent.
 */
export function weightedCentimes(value: bigint, probability: number): bigint {
  return (value * BigInt(probability) + 50n) / 100n;
}

export interface CurrencyTotal {
  currency: string;
  total: bigint;
}

/** Totals per currency, largest first. Two currencies are never added together. */
export function byCurrency(entries: Iterable<{ currency: string; value: bigint }>): CurrencyTotal[] {
  const totals = new Map<string, bigint>();
  for (const { currency, value } of entries) totals.set(currency, (totals.get(currency) ?? 0n) + value);
  return [...totals.entries()]
    .map(([currency, total]) => ({ currency, total }))
    .sort((a, b) => (a.total === b.total ? a.currency.localeCompare(b.currency) : a.total < b.total ? 1 : -1));
}

export interface PulseRow extends FocusRow {
  valueCentimes: string | null;
  currency: string;
  /** The stage's weight, 0 to 100; null where nobody set one. */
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
 * Whose deals the summary counts (access-model §5c): an admin or a manager
 * reads the owner the page picked, or the whole team (undefined); a member
 * reads their own whatever was picked, as the Overview scopes them
 * (`weekScope`). The list under it still shows every record.
 */
export function summaryOwner(viewer: { id: string; role: string; seesTeam?: boolean | null }, picked: string | undefined): string | undefined {
  return seesTeam(viewer) ? picked : viewer.id;
}

/** The summary above the board, over the rows of one pipeline (and one owner, when the page has one). */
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

/** Who holds the open pipeline: one entry per owner with an open deal, the most deals first, nobody's last. */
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

/**
 * Which warmth band a score falls in. One rule, because two things draw it (the badge on a deal and the bars on My
 * Week's radar) and the CSV export writes it: a deal that read "cooling" on one and was coloured cold on the other
 * would be two answers. `components/ui.tsx` re-exports it.
 */
export function warmthBand(score: number, bands: WarmthBands): "warm" | "cooling" | "cold" {
  return score >= bands.warm ? "warm" : score >= bands.cold ? "cooling" : "cold";
}
