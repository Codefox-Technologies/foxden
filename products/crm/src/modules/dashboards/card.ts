import type { ReportQueryInput, ReportResult } from "@/modules/reporting/report-query";
import { presetByKey, type PresetKey } from "./presets";
import type { BuiltinId, BuiltinWidget, Viz, Widget } from "./spec";
import { runWidget, type RunContext } from "./widgets";

/**
 * What a card IS, wherever it sits (Anselm and Corwin: "non-hard-coded
 * dynamic cards"): a query the report engine answers, or a builtin, the
 * dedicated calculation for maths the engine cannot express (coverage against
 * a target, the forecast, the riskiest deals). The Overview and the
 * dashboards hold the same cards; edit mode places them, this says what
 * their number is. A text card has no number.
 */
type Card =
  | { kind: "engine"; query: ReportQueryInput; viz?: Viz; ownPeriod?: boolean }
  | { kind: "builtin"; id: BuiltinId; params?: BuiltinWidget["config"]["params"] };

export function cardOf(widget: Widget): Card | null {
  if (widget.kind === "report") return { kind: "engine", query: widget.config.query, viz: widget.config.viz, ...(widget.config.ownPeriod ? { ownPeriod: true } : {}) };
  if (widget.kind === "builtin") return { kind: "builtin", id: widget.config.builtin, ...(widget.config.params ? { params: widget.config.params } : {}) };
  return null;
}

/** A gallery preset as a card. */
export function presetCard(key: PresetKey): Extract<Card, { kind: "engine" }> {
  const { config } = presetByKey(key)!;
  return { kind: "engine", ...config };
}

/**
 * The Overview's own numbers that are a count or a sum over its dates and
 * person, each the gallery's widget of the same name, so the Overview and a
 * dashboard cannot disagree (Anselm: "make the report engine the
 * single source the Overview reads from too"). The rest of the Overview's
 * cards still read `salesOverview`: what needs a touch across channels or a
 * meeting as a record (net-new leads, people approached, bookings, meetings)
 * until the engine has those, and the real calculations (weighted pipeline,
 * commission, booking rates, the calling targets).
 */
export const OVERVIEW_ENGINE_CARDS = {
  outreachCalls: presetCard("outreach_calls"),
  dials: presetCard("total_dials"),
  emails: presetCard("emails_sent"),
  openPipeline: presetCard("total_open_pipeline"),
} as const;

export type OverviewEngineNumbers = Record<keyof typeof OVERVIEW_ENGINE_CARDS, Extract<ReportResult, { kind: "metric" }>>;

function engineOutput(card: Extract<Card, { kind: "engine" }>, ctx: RunContext) {
  const widget = { id: "wdg_0", kind: "report", title: "Card", w: 3, config: { query: card.query, viz: card.viz ?? "number", ...(card.ownPeriod ? { ownPeriod: true } : {}) } } as Widget;
  return runWidget(widget, ctx);
}

export async function overviewEngineNumbers(ctx: RunContext): Promise<OverviewEngineNumbers> {
  const keys = Object.keys(OVERVIEW_ENGINE_CARDS) as Array<keyof typeof OVERVIEW_ENGINE_CARDS>;
  // An instance with no dialer and no call yet (a fresh install) has no calls to count: its
  // call cards read 0, as the calling targets do, instead of the whole Overview failing (polish).
  const results = await Promise.all(
    keys.map(async (key): Promise<ReportResult> => {
      const out = await engineOutput(OVERVIEW_ENGINE_CARDS[key], ctx);
      if (out.kind === "unavailable" && out.reason.startsWith("Unavailable: call.")) return { kind: "metric", value: 0 };
      if (out.kind !== "report") throw new Error(out.kind === "error" || out.kind === "unavailable" ? ("error" in out ? out.error : out.reason) : `a card ran as ${out.kind}`);
      return out.result;
    }),
  );
  return Object.fromEntries(
    keys.map((key, i) => {
      const result = results[i]!;
      if (result.kind !== "metric") throw new Error(`${key} is not one number`);
      return [key, result];
    }),
  ) as OverviewEngineNumbers;
}
