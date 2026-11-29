import { addDays } from "@/common/date-math";
import { standupPipeline, type Coverage } from "@/modules/reporting/standup";
import type { Window } from "./period";

/**
 * The standup number the report engine does not count (Slack DM: the
 * numbers read at the weekly standup): pipeline coverage, maths against a
 * target (canon rule 2.3), read from `reporting/standup.ts`. The other eleven
 * are report widgets (`presets.ts`): dials, emails, opportunities and the
 * pipeline totals (Anselm), and net-new leads, prospects and
 * meetings booked and held, on the touch and meeting record
 * types (REP-01). A stored one of those is read as its preset.
 */

export const STANDUP_BUILTINS = {
  pipeline_coverage: {
    title: "Pipeline coverage",
    line: "What is expected to close this quarter against what is left of the quarter's target.",
    live: true,
  },
} as const satisfies Record<string, { title: string; line: string; drill?: string; live?: true }>;
export type StandupBuiltinId = keyof typeof STANDUP_BUILTINS;

export function isStandupBuiltin(id: string): id is StandupBuiltinId {
  return Object.hasOwn(STANDUP_BUILTINS, id);
}

/** One standup number, as the card draws it and get_dashboard returns it. */
export type StandupFigure = {
  /** A count; null for coverage. */
  value: number | null;
  /** Per target currency; empty when no target is set. */
  coverage?: Coverage[];
};

export type StandupData = StandupFigure & {
  builtin: StandupBuiltinId;
  /** The business days counted, both included; for a live number, this quarter where it reads one, else null. */
  period: { from: string; to: string } | null;
  /** With compare on: the dashboard's period before, the dates its comparison chip names, and the figure then. */
  previous?: StandupFigure & { period: { from: string; to: string } };
  /** The Overview's list of exactly these records, where there is one. */
  href?: string;
};

interface StandupContext {
  db: Parameters<typeof standupPipeline>[0];
  window: Window;
  /** One rep, or a few together; none is the team. */
  ownerIds?: readonly string[];
  /** Countries (ISO codes, or unknown); none is everywhere. */
  country?: readonly string[];
  compare?: boolean;
  now: Date;
  cache: Map<string, Promise<unknown>>;
}

function cached<T>(ctx: StandupContext, key: string, load: () => Promise<T>): Promise<T> {
  let hit = ctx.cache.get(key) as Promise<T> | undefined;
  if (!hit) {
    hit = load();
    ctx.cache.set(key, hit);
  }
  return hit;
}

/** The standup's coverage: one read of the pipeline now, shared by every card that asks. */
export async function loadStandup(id: StandupBuiltinId, ctx: StandupContext): Promise<StandupData> {
  const ownerId = ctx.ownerIds?.length ? ctx.ownerIds : undefined;
  const country = ctx.country?.length ? ctx.country : undefined;
  const owner = `${(ctx.ownerIds ?? []).join(",")}:${(country ?? []).join(",")}`;
  const pipeline = await cached(ctx, `standupPipeline:${owner}`, () => standupPipeline(ctx.db, { ownerId, country }, ctx.now));
  const quarter = { from: pipeline.quarter.from, to: addDays(pipeline.quarter.to, -1) };
  return { builtin: id, value: null, coverage: pipeline.coverage, period: quarter };
}
