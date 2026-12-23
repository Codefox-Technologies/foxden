import type { ReportQueryInput, ReportResult } from "@/modules/reporting/report-query";
import { presetByKey, type PresetKey } from "./presets";
import type { BuiltinId, BuiltinWidget, Viz, Widget } from "./spec";
import { runWidget, type RunContext } from "./widgets";

/**
 * A query the report engine answers, or a builtin for maths the engine cannot express. The Overview and
 * the dashboards hold the same cards. A text card has no number.
 */
type Card =
  | { kind: "engine"; query: ReportQueryInput; viz?: Viz; ownPeriod?: boolean }
  | { kind: "builtin"; id: BuiltinId; params?: BuiltinWidget["config"]["params"] };

function presetCard(key: PresetKey): Extract<Card, { kind: "engine" }> {
  const { config } = presetByKey(key)!;
  return { kind: "engine", ...config };
}

/**
 * Each is the gallery's widget of the same name, so the Overview and a dashboard cannot disagree. The
 * Overview's other cards read `salesOverview`.
 */
const OVERVIEW_ENGINE_CARDS = {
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
  // An instance with no dialer and no call yet has no calls to count: its call cards read 0 instead of the
  // whole Overview failing.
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
