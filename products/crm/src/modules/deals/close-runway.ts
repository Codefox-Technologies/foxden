/**
 * Fennec's instrument (den canon v9, section 8): the close-date runway. A lane
 * per open stage, a square per dated open deal at its expected close date,
 * the square's area the deal's value; a deal past its close date is ruby,
 * behind the now line; one closing within the soon window is amber, on the
 * topaz band; the past is the panel. The drawing is the den library's
 * `TimeAxis` (react/Now.tsx); this file only decides what goes on it.
 *
 * Pure: the deals, the stages and the instant come in, so a test can pin
 * them. Dates are business calendar dates (YYYY-MM-DD), compared as dates.
 */
import { markSize } from "@brand/react/time-axis";

export type RunwayDeal = {
  id: string;
  title: string;
  companyName: string | null;
  valueCentimes: bigint | null;
  currency: string;
  expectedClose: string | null;
  stageId: string;
  testRecord: boolean;
};

export type RunwayStage = { id: string; name: string; pipelineName: string; isWon: boolean; isLost: boolean };

type RunwayMark = {
  at: number;
  label: string;
  note: string;
  tone: "plain" | "urgent" | "attention";
  size?: number;
  hue: `stage-${1 | 2 | 3 | 4 | 5}`;
};
type RunwayLane = { id: string; name: string; detail?: string; marks: RunwayMark[] };

type CloseRunway = {
  span: { start: number; end: number };
  soonUntil: number;
  lanes: RunwayLane[];
  /** Dated deals drawn on the runway. */
  shown: number;
  /** Open deals with no close date, per currency. */
  undated: { count: number; values: Array<{ currency: string; centimes: bigint }> };
  /** Dated deals past the end of the runway, or before its start. */
  later: number;
  earlier: number;
  /** Dated deals already past their close date. */
  overdue: number;
};

const DAY = 86_400_000;
const at = (date: string) => Date.parse(`${date}T12:00:00Z`);

/**
 * `today` is the business date; `pastDays` and `aheadDays` set the runway's
 * reach either side of it, `soonDays` the topaz band. Squares are sized by
 * value only while every dated deal is in one currency: two currencies have
 * no common scale, so then every square is the same size and the note says
 * the amount.
 */
export function closeRunway(
  deals: readonly RunwayDeal[],
  stages: readonly RunwayStage[],
  today: string,
  { pastDays = 21, aheadDays = 42, soonDays = 7, compact = defaultCompact }: { pastDays?: number; aheadDays?: number; soonDays?: number; compact?: (centimes: bigint, currency: string) => string } = {},
): CloseRunway {
  const now = at(today);
  const span = { start: now - pastDays * DAY, end: now + aheadDays * DAY };
  const open = deals.filter((deal) => !deal.testRecord);
  const dated = open.filter((deal) => deal.expectedClose);
  const inSpan = dated.filter((deal) => at(deal.expectedClose!) >= span.start && at(deal.expectedClose!) <= span.end);
  const currencies = new Set(inSpan.filter((deal) => deal.valueCentimes !== null).map((deal) => deal.currency));
  const largest = inSpan.reduce((max, deal) => Math.max(max, Number(deal.valueCentimes ?? 0n)), 0);
  const sized = currencies.size === 1 && largest > 0;

  // Each pipeline's open stages in board order carry the five stage hues (canon 5.2), the first the lightest.
  const openStages = stages.filter((stage) => !stage.isWon && !stage.isLost);
  const pipelines = new Set(openStages.map((stage) => stage.pipelineName));
  const hueOf = new Map(openStages.map((stage) => {
    const rank = openStages.filter((other) => other.pipelineName === stage.pipelineName).indexOf(stage);
    return [stage.id, `stage-${Math.min(5, rank + 1)}` as RunwayMark["hue"]];
  }));

  const lanes = openStages.map((stage): RunwayLane => ({
    id: stage.id,
    name: stage.name,
    detail: pipelines.size > 1 ? stage.pipelineName : undefined,
    marks: inSpan.filter((deal) => deal.stageId === stage.id).map((deal) => {
      const days = Math.round((at(deal.expectedClose!) - now) / DAY);
      const amount = deal.valueCentimes === null ? "no value" : compact(deal.valueCentimes, deal.currency);
      const when = days < 0 ? `${-days}d past close` : days === 0 ? "closes today" : days === 1 ? "closes tomorrow" : days <= soonDays ? `in ${days}d` : "";
      return {
        at: at(deal.expectedClose!),
        label: deal.companyName ?? deal.title,
        note: [amount, when].filter(Boolean).join(" · "),
        tone: days < 0 ? "urgent" : days <= soonDays ? "attention" : "plain",
        size: sized ? markSize(Number(deal.valueCentimes ?? 0n), largest) : undefined,
        hue: hueOf.get(stage.id) ?? "stage-1",
      };
    }),
  })).filter((lane) => lane.marks.length > 0);

  const undatedValues = new Map<string, bigint>();
  const undated = open.filter((deal) => !deal.expectedClose);
  for (const deal of undated) if (deal.valueCentimes !== null) undatedValues.set(deal.currency, (undatedValues.get(deal.currency) ?? 0n) + deal.valueCentimes);

  return {
    span,
    soonUntil: now + soonDays * DAY,
    lanes,
    shown: lanes.reduce((sum, lane) => sum + lane.marks.length, 0),
    undated: { count: undated.length, values: [...undatedValues].map(([currency, centimes]) => ({ currency, centimes })) },
    later: dated.filter((deal) => at(deal.expectedClose!) > span.end).length,
    earlier: dated.filter((deal) => at(deal.expectedClose!) < span.start).length,
    overdue: dated.filter((deal) => at(deal.expectedClose!) < now).length,
  };
}

/** "40k USD": the amount a square's note gives, rounded for a label. */
function defaultCompact(centimes: bigint, currency: string): string {
  const units = Number(centimes) / 100;
  return `${new Intl.NumberFormat("en-GB", { notation: "compact", maximumFractionDigits: 1 }).format(units)} ${currency}`;
}
