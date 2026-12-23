import { readActivityMatch, type ActivityMatch } from "./activity/match";

/**
 * Client-safe: the editor reads a model with the same function the server does. Every value here is the company's
 * configuration, never a constant the engine reads.
 */

export interface ScoreGroup {
  id: string;
  name: string;
}
export type ThresholdTone = "warm" | "hot";
export interface Threshold {
  id: string;
  name: string;
  points: number;
  tone: ThresholdTone;
}
export type Repeat = { every: "once" } | { every: "once_per_object" } | { every: "day" } | { every: "time"; per_day: number };
export interface PointRule {
  /** Kept across versions, so "once" holds across them. */
  id: string;
  name: string;
  match: ActivityMatch;
  points: number;
  group_id: string | null;
  repeat: Repeat;
  /** YYYY-MM-DD: points only for activity on or after, and on or before. */
  from: string | null;
  until: string | null;
}
export interface ScoreModel {
  version: 1;
  /** Half-life of every point in days, or null: points never fade. */
  half_life_days: number | null;
  /** No score goes above this, or null. */
  ceiling: number | null;
  groups: ScoreGroup[];
  thresholds: Threshold[];
  rules: PointRule[];
  /** Send each mirrored person's score to Fennec as a field. */
  to_fennec: boolean;
}

export const MODEL_LIMITS = {
  rules: 60,
  groups: 10,
  thresholds: 5,
  bytes: 65_536,
  name: 40,
  ruleName: 80,
  points: 100,
  perDay: 20,
  halfLife: { min: 7, max: 365 },
  ceiling: { min: 10, max: 100_000 },
  thresholdPoints: { min: 1, max: 100_000 },
} as const;

export const POINTS_LIMITS = { points: 100, reason: 120 } as const;

export const EMPTY_MODEL: ScoreModel = { version: 1, half_life_days: 45, ceiling: null, groups: [], thresholds: [], rules: [], to_fennec: true };

export const MODEL_REFUSE = {
  shape: "Give the score rules as an object: rules, thresholds, groups, half_life_days, ceiling and to_fennec.",
  tooMany: (n: number, what: string) => `At most ${n} ${what}.`,
  tooBig: "The rules are too long to keep: at most 64 KB.",
  halfLife: `Points fade by half every 7 to 365 days, or not at all (null).`,
  ceiling: "A ceiling is a whole number from 10 to 100,000, or none (null).",
  name: (what: string, n: number) => `Give each ${what} a name of 1 to ${n} characters.`,
  twice: (what: string, name: string) => `Two ${what} are called ${name}: give each its own name.`,
  thresholdPoints: (name: string) => `${name} needs a whole number of points from 1 to 100,000.`,
  rising: (later: Threshold, earlier: Threshold) => `Thresholds rise: ${later.name} (${later.points}) comes after ${earlier.name} (${earlier.points}).`,
  tone: "A threshold's tone is warm or hot.",
  points: (name: string) => `${name}: a rule gives points: give it a number from -100 to 100, not 0.`,
  repeat: (name: string) => `${name}: say how often it gives points: once, once_per_object, day, or time with per_day from 1 to 20.`,
  group: (name: string) => `${name}: it counts towards a group that is not in the rules.`,
  date: (name: string) => `${name}: dates are YYYY-MM-DD, and from comes before until.`,
  rule: (name: string, sentence: string) => `${name}: ${sentence}`,
  id: "An id is the one the rules gave it (spr_, sgp_ or sth_ and 16 letters and digits), or left out for a new one.",
  twiceId: "Two parts of the rules have the same id.",
} as const;

type Refused = { error: string };
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const int = (v: unknown): number | null => (typeof v === "number" && Number.isInteger(v) ? v : typeof v === "string" && /^-?\d+$/.test(v.trim()) ? Number(v.trim()) : null);
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const validDay = (s: string) => DAY.test(s) && !Number.isNaN(new Date(`${s}T00:00:00Z`).getTime()) && new Date(`${s}T00:00:00Z`).toISOString().startsWith(s);

/** The server mints it (`newId`), the editor a stand-in until saved. */
export type MintId = (prefix: "spr" | "sgp" | "sth") => string;
const ID_OF = { spr: /^spr_[A-Za-z0-9]{16}$/, sgp: /^sgp_[A-Za-z0-9]{16}$/, sth: /^sth_[A-Za-z0-9]{16}$/ } as const;

function idOf(raw: unknown, prefix: "spr" | "sgp" | "sth", mint: MintId): string | Refused {
  if (raw === undefined || raw === null || raw === "") return mint(prefix);
  return typeof raw === "string" && ID_OF[prefix].test(raw) ? raw : { error: MODEL_REFUSE.id };
}
const nameOf = (raw: unknown, max: number): string | null => {
  const s = typeof raw === "string" ? raw.trim() : "";
  return s && [...s].length <= max ? s : null;
};

function readRepeat(raw: unknown): Repeat | null {
  if (raw === undefined || raw === null) return { every: "time", per_day: 1 };
  const r = typeof raw === "string" ? { every: raw } : raw;
  if (!isObj(r)) return null;
  if (r.every === "once" || r.every === "once_per_object" || r.every === "day") return { every: r.every };
  if (r.every === "time") {
    const n = int(r.per_day ?? 1);
    return n !== null && n >= 1 && n <= MODEL_LIMITS.perDay ? { every: "time", per_day: n } : null;
  }
  return null;
}

export function readScoreModel(input: unknown, mint: MintId): ScoreModel | Refused {
  if (!isObj(input)) return { error: MODEL_REFUSE.shape };
  if (JSON.stringify(input).length > MODEL_LIMITS.bytes) return { error: MODEL_REFUSE.tooBig };
  let half: number | null = EMPTY_MODEL.half_life_days;
  if (input.half_life_days === null) half = null;
  else if (input.half_life_days !== undefined) {
    half = int(input.half_life_days);
    if (half === null || half < MODEL_LIMITS.halfLife.min || half > MODEL_LIMITS.halfLife.max) return { error: MODEL_REFUSE.halfLife };
  }
  const ceiling = input.ceiling === undefined || input.ceiling === null ? null : int(input.ceiling);
  if (input.ceiling !== undefined && input.ceiling !== null && (ceiling === null || ceiling < MODEL_LIMITS.ceiling.min || ceiling > MODEL_LIMITS.ceiling.max)) return { error: MODEL_REFUSE.ceiling };

  const rawGroups = input.groups ?? [];
  const rawThresholds = input.thresholds ?? [];
  const rawRules = input.rules ?? [];
  if (!Array.isArray(rawGroups) || !Array.isArray(rawThresholds) || !Array.isArray(rawRules)) return { error: MODEL_REFUSE.shape };
  if (rawGroups.length > MODEL_LIMITS.groups) return { error: MODEL_REFUSE.tooMany(MODEL_LIMITS.groups, "groups") };
  if (rawThresholds.length > MODEL_LIMITS.thresholds) return { error: MODEL_REFUSE.tooMany(MODEL_LIMITS.thresholds, "thresholds") };
  if (rawRules.length > MODEL_LIMITS.rules) return { error: MODEL_REFUSE.tooMany(MODEL_LIMITS.rules, "rules") };

  const groups: ScoreGroup[] = [];
  for (const g of rawGroups) {
    if (!isObj(g)) return { error: MODEL_REFUSE.shape };
    const name = nameOf(g.name, MODEL_LIMITS.name);
    if (!name) return { error: MODEL_REFUSE.name("group", MODEL_LIMITS.name) };
    if (groups.some((x) => x.name.toLowerCase() === name.toLowerCase())) return { error: MODEL_REFUSE.twice("groups", name) };
    const id = idOf(g.id, "sgp", mint);
    if (typeof id !== "string") return id;
    groups.push({ id, name });
  }

  const thresholds: Threshold[] = [];
  for (const t of rawThresholds) {
    if (!isObj(t)) return { error: MODEL_REFUSE.shape };
    const name = nameOf(t.name, MODEL_LIMITS.name);
    if (!name) return { error: MODEL_REFUSE.name("threshold", MODEL_LIMITS.name) };
    if (thresholds.some((x) => x.name.toLowerCase() === name.toLowerCase())) return { error: MODEL_REFUSE.twice("thresholds", name) };
    const points = int(t.points);
    if (points === null || points < MODEL_LIMITS.thresholdPoints.min || points > MODEL_LIMITS.thresholdPoints.max) return { error: MODEL_REFUSE.thresholdPoints(name) };
    const tone = t.tone ?? "warm";
    if (tone !== "warm" && tone !== "hot") return { error: MODEL_REFUSE.tone };
    const id = idOf(t.id, "sth", mint);
    if (typeof id !== "string") return id;
    const prev = thresholds.at(-1);
    const next: Threshold = { id, name, points, tone };
    if (prev && points <= prev.points) return { error: MODEL_REFUSE.rising(next, prev) };
    thresholds.push(next);
  }

  const rules: PointRule[] = [];
  for (const r of rawRules) {
    if (!isObj(r)) return { error: MODEL_REFUSE.shape };
    const name = nameOf(r.name, MODEL_LIMITS.ruleName);
    if (!name) return { error: MODEL_REFUSE.name("rule", MODEL_LIMITS.ruleName) };
    const match = readActivityMatch(r.match);
    if ("error" in match) return { error: MODEL_REFUSE.rule(name, match.error) };
    const points = int(r.points);
    if (points === null || points === 0 || Math.abs(points) > MODEL_LIMITS.points) return { error: MODEL_REFUSE.points(name) };
    const repeat = readRepeat(r.repeat);
    if (!repeat) return { error: MODEL_REFUSE.repeat(name) };
    const group_id = r.group_id === undefined || r.group_id === null || r.group_id === "" ? null : String(r.group_id);
    if (group_id && !groups.some((g) => g.id === group_id)) return { error: MODEL_REFUSE.group(name) };
    const from = r.from === undefined || r.from === null || r.from === "" ? null : String(r.from);
    const until = r.until === undefined || r.until === null || r.until === "" ? null : String(r.until);
    if ((from && !validDay(from)) || (until && !validDay(until)) || (from && until && from > until)) return { error: MODEL_REFUSE.date(name) };
    const id = idOf(r.id, "spr", mint);
    if (typeof id !== "string") return id;
    rules.push({ id, name, match, points, group_id, repeat, from, until });
  }
  const ids = [...groups, ...thresholds, ...rules].map((x) => x.id);
  if (new Set(ids).size !== ids.length) return { error: MODEL_REFUSE.twiceId };
  return { version: 1, half_life_days: half, ceiling, groups, thresholds, rules, to_fennec: input.to_fennec === undefined ? true : input.to_fennec === true || input.to_fennec === "true" || input.to_fennec === "on" };
}

export const MODEL_ADVICE = {
  noThreshold: "No threshold yet: a threshold names a score something can act on (Sales-ready at 60, say).",
  opens: "Opens are counted at least: some mail apps open every email.",
  noRules: "No rules: publishing this gives nobody points.",
} as const;

export function modelAdvice(model: ScoreModel): string[] {
  const out: string[] = [];
  if (!model.rules.length) out.push(MODEL_ADVICE.noRules);
  if (!model.thresholds.length) out.push(MODEL_ADVICE.noThreshold);
  if (model.rules.some((r) => r.match.kind === "email_open" && r.points > 2)) out.push(MODEL_ADVICE.opens);
  return out;
}

/** Null below the lowest. */
export function bandOf(model: Pick<ScoreModel, "thresholds">, value: number): Threshold | null {
  let band: Threshold | null = null;
  for (const t of model.thresholds) if (Math.round(value) >= t.points) band = t;
  return band;
}
