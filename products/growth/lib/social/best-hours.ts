import { median as medianOf } from "@codefox/shared/stats/median.ts";
import type { SocialAccountKind } from "@/lib/db/schema/social";
import { zoneDate } from "@/lib/time/zones";
import { NETWORKS } from "./networks";
import type { NetworkId } from "./networks/types";
import { BEST_HOUR_NONE } from "./words";

/**
 * It needs 10 samples, 3 in the best hour, and the best hour's median at least a quarter above the rest's; ties go to
 * the earlier hour. It never adds two networks' figures and never compares accounts. Pure and client-safe: run where
 * the clock is known.
 */

export interface Sample {
  at: string | Date;
  value: number;
}

export interface HourFigure {
  hour: string;
  median: number;
  count: number;
}

export type BestHour =
  | { hour: string; median: number; count: number; others: number; total: number; top: HourFigure[]; unit: string; sentence: string; line: string }
  | { none: "no_figures" | "few" | "thin" | "flat"; words: string; total: number; top: HourFigure[] };

const AT_LEAST = 10;
const IN_HOUR = 3;
const LEAD = 1.25;

const median = (xs: readonly number[]): number => medianOf(xs) ?? 0;
const said = (n: number) => (Number.isInteger(n) ? n.toLocaleString("en-GB") : n.toLocaleString("en-GB", { maximumFractionDigits: 1 }));

export function unitOf(network: NetworkId): string {
  const by = NETWORKS[network].limits.bestBy;
  if (!by) return "";
  if (by === "reach") return "accounts reached";
  return (NETWORKS[network].figureWords[by]?.label ?? by).toLowerCase();
}

/** LinkedIn gives apps none for a personal profile. */
export const givesFigures = (network: NetworkId, kind: SocialAccountKind): boolean => !!NETWORKS[network].limits.bestBy && !(network === "linkedin" && kind === "profile");

export function bestHour(samples: readonly Sample[], zone: string, account: { network: NetworkId; kind: SocialAccountKind }): BestHour {
  const label = NETWORKS[account.network].label;
  if (!givesFigures(account.network, account.kind)) return { none: "no_figures", words: NETWORKS[account.network].noFigures, total: 0, top: [] };
  const byHour = new Map<number, number[]>();
  for (const s of samples) {
    const h = zoneDate(new Date(s.at), zone).hour;
    byHour.set(h, [...(byHour.get(h) ?? []), s.value]);
  }
  const hours: Array<HourFigure & { h: number }> = [...byHour].map(([h, vs]) => ({ h, hour: `${String(h).padStart(2, "0")}:00`, median: median(vs), count: vs.length }));
  const ranked = hours.filter((x) => x.count >= IN_HOUR).sort((a, b) => b.median - a.median || a.h - b.h);
  const top = ranked.slice(0, 3).map(({ hour, median: m, count }) => ({ hour, median: m, count }));
  if (samples.length < AT_LEAST) return { none: "few", words: BEST_HOUR_NONE.few, total: samples.length, top };
  const best = ranked[0];
  if (!best) return { none: "thin", words: BEST_HOUR_NONE.thin, total: samples.length, top };
  const rest = samples.filter((s) => zoneDate(new Date(s.at), zone).hour !== best.h).map((s) => s.value);
  const others = rest.length ? median(rest) : 0;
  if (best.median <= 0 || (rest.length && best.median < others * LEAD)) return { none: "flat", words: BEST_HOUR_NONE.flat, total: samples.length, top };
  const unit = unitOf(account.network);
  return {
    hour: best.hour,
    median: best.median,
    count: best.count,
    others,
    total: samples.length,
    top,
    unit,
    sentence: `${label}'s best hour, from its own figures: ${best.hour}. Posts that went out in that hour had a median of ${said(best.median)} ${unit} (${best.count} posts), against ${said(others)} at other hours. Read from posts at least a week old.`,
    line: `Your ${label} posts in the ${best.hour} hour did best: a median of ${said(best.median)} ${unit} over ${best.count} posts, against ${said(others)} at other hours.`,
  };
}
