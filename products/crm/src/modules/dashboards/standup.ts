import { addDays } from "@/common/date-math";
import { standupPipeline, type Coverage } from "@/modules/reporting/standup";
import type { Window } from "./period";

/**
 * Coverage is maths against a target, which the report engine cannot express. A stored widget of a retired
 * standup number is read as its preset.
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

export type StandupFigure = {
  /** Null for coverage. */
  value: number | null;
  /** Per target currency; empty when no target is set. */
  coverage?: Coverage[];
};

export type StandupData = StandupFigure & {
  builtin: StandupBuiltinId;
  /** Both days included; for a live number, this quarter where it reads one, else null. */
  period: { from: string; to: string } | null;
  previous?: StandupFigure & { period: { from: string; to: string } };
  href?: string;
};

interface StandupContext {
  db: Parameters<typeof standupPipeline>[0];
  window: Window;
  /** None is the team. */
  ownerIds?: readonly string[];
  /** ISO codes, or unknown; none is everywhere. */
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

/** One read of the pipeline, shared by every card that asks. */
export async function loadStandup(id: StandupBuiltinId, ctx: StandupContext): Promise<StandupData> {
  const ownerId = ctx.ownerIds?.length ? ctx.ownerIds : undefined;
  const country = ctx.country?.length ? ctx.country : undefined;
  const owner = `${(ctx.ownerIds ?? []).join(",")}:${(country ?? []).join(",")}`;
  const pipeline = await cached(ctx, `standupPipeline:${owner}`, () => standupPipeline(ctx.db, { ownerId, country }, ctx.now));
  const quarter = { from: pipeline.quarter.from, to: addDays(pipeline.quarter.to, -1) };
  return { builtin: id, value: null, coverage: pipeline.coverage, period: quarter };
}
