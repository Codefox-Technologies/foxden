/**
 * A product's month in a few figures. Counts and amounts only, never a name, a title or an id.
 * A UTC month in every product, so figures side by side cover the same days. Last month comes twice: up to the
 * same moment as now, and whole.
 * Two currencies are never added: an amount is a list, one sum per currency, in minor units.
 */

export const MONTH_FIGURE_IDS = [
  "deals_won",
  "pipeline_open",
  "conversations_opened",
  "conversations_waiting",
  "out_for_signature",
  "work_late",
  "sign_ups",
] as const;
export type MonthFigureId = (typeof MONTH_FIGURE_IDS)[number];

/** An amount in minor units (cents) of its currency. */
export interface Worth {
  currency: string;
  value: number;
}

export interface MonthTally {
  count: number;
  /** What they are worth, largest first; omitted where nothing carries an amount. */
  worth?: Worth[];
}

/** What stands now, or what happened this month so far; the second kind says what last month was beside it. */
export interface MonthFigure {
  now: MonthTally;
  last?: { sameDay: MonthTally; whole: MonthTally };
}

export type MonthFigures = Partial<Record<MonthFigureId, MonthFigure>>;

export interface MonthBlock {
  /** The UTC month `now` counts, "2026-12". */
  month: string;
  figures: MonthFigures;
}

/** The instants a product counts between, ISO: `lastStart` to `lastSameDay` is as long as `start` to now. */
export interface MonthSpans {
  month: string;
  start: string;
  lastStart: string;
  lastSameDay: string;
}

/** The spans of the UTC month `now` is in. Late in a long month, the same day of a shorter one is its end. */
export function monthSpans(now: Date): MonthSpans {
  const start = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1);
  const lastStart = Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1);
  const iso = (ms: number) => new Date(ms).toISOString();
  return { month: iso(start).slice(0, 7), start: iso(start), lastStart: iso(lastStart), lastSameDay: iso(Math.min(start, lastStart + (now.getTime() - start))) };
}

/** The mirror is read with a deadline of 2.5 seconds, so the figures give up well before it: they never cost Admin the rest. */
const COUNT_MS = 1_000;

/** The block for a mirror's answer, or undefined when the product could not count in time: then it says nothing, never nought. */
export async function monthBlock(count: (spans: MonthSpans) => Promise<MonthFigures>, now: Date, limitMs = COUNT_MS): Promise<MonthBlock | undefined> {
  const spans = monthSpans(now);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const figures = await Promise.race([
      count(spans),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("too slow")), limitMs);
      }),
    ]);
    return { month: spans.month, figures };
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * One count at a time per process, kept for a minute. Giving up on a slow count does not stop it, so each look
 * would otherwise start the same queries again. Wrap the count once, where the module loads.
 */
export function sharedCount(count: (spans: MonthSpans) => Promise<MonthFigures>, now: () => number = Date.now): (spans: MonthSpans) => Promise<MonthFigures> {
  let held: { month: string; at: number; running: boolean; figures: Promise<MonthFigures> } | null = null;
  return (spans) => {
    const age = held ? now() - held.at : Infinity;
    if (held && held.month === spans.month && age < (held.running ? 10 * 60_000 : 60_000)) return held.figures;
    const mine = { month: spans.month, at: now(), running: true, figures: Promise.resolve().then(() => count(spans)) };
    held = mine;
    mine.figures.then(
      () => void (mine.running = false),
      () => void (held = held === mine ? null : held),
    );
    return mine.figures;
  };
}

const record = (value: unknown): Record<string, unknown> | null =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
const whole = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;

function parseTally(value: unknown): MonthTally | null {
  const tally = record(value);
  if (!tally || !whole(tally.count)) return null;
  if (tally.worth === undefined) return { count: tally.count };
  if (!Array.isArray(tally.worth) || tally.worth.length > 200) return null;
  const worth: Worth[] = [];
  for (const entry of tally.worth) {
    const one = record(entry);
    if (!one || typeof one.currency !== "string" || !/^[A-Z]{3}$/.test(one.currency) || !whole(one.value)) return null;
    worth.push({ currency: one.currency, value: one.value });
  }
  return { count: tally.count, worth };
}

/** Read a mirror's month defensively: it crossed the network from another process. A figure that does not read is left out. */
export function parseMonthBlock(value: unknown): MonthBlock | null {
  const block = record(value);
  const sent = record(block?.figures);
  if (!block || !sent || typeof block.month !== "string" || !/^\d{4}-(0[1-9]|1[0-2])$/.test(block.month)) return null;
  const figures: MonthFigures = {};
  for (const id of MONTH_FIGURE_IDS) {
    const figure = record(sent[id]);
    const now = parseTally(figure?.now);
    if (!figure || !now) continue;
    if (figure.last === undefined) {
      figures[id] = { now };
      continue;
    }
    const last = record(figure.last);
    const sameDay = parseTally(last?.sameDay);
    const all = parseTally(last?.whole);
    if (sameDay && all) figures[id] = { now, last: { sameDay, whole: all } };
  }
  return { month: block.month, figures };
}

/** One row of a grouped count: a currency (null where nothing carries an amount) and its three spans. */
export interface MonthRow {
  currency?: string | null;
  now: number | string;
  sameDay: number | string;
  whole: number | string;
  nowValue?: number | string | null;
  sameDayValue?: number | string | null;
  wholeValue?: number | string | null;
}

/** One row per currency: the counts are added, the amounts stay apart. */
export function monthFigure(rows: readonly MonthRow[]): MonthFigure & { last: NonNullable<MonthFigure["last"]> } {
  const tally = (count: "now" | "sameDay" | "whole"): MonthTally => {
    const worth = rows.flatMap((row) => {
      const value = Number(row[`${count}Value`] ?? 0);
      return row.currency && value > 0 ? [{ currency: row.currency, value }] : [];
    });
    return { count: rows.reduce((sum, row) => sum + Number(row[count]), 0), ...(worth.length ? { worth: worth.sort((a, b) => b.value - a.value) } : {}) };
  };
  return { now: tally("now"), last: { sameDay: tally("sameDay"), whole: tally("whole") } };
}
