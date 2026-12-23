import type { Refused } from "@/lib/access/manage";
import type { CollectAuto, trackedSites } from "@/lib/db/schema/revenue";
import { COLLECT_WORDS } from "./words";

/**
 * Turning something on is a raise: from a tool while the hold is on it waits in `asked_collect`; turning anything off
 * applies at once, whoever asks.
 */

type Row = typeof trackedSites.$inferSelect;
export const COLLECT_AUTO: readonly CollectAuto[] = ["outbound", "download", "form", "not_found"];
export const COLLECT_KEYS = ["events", "auto", "engagement", "endings"] as const;
export type CollectKey = (typeof COLLECT_KEYS)[number];
export interface CollectSet {
  events: boolean;
  auto: CollectAuto[];
  engagement: boolean;
  endings: string[];
}
export const COLLECT_LIMITS = { endings: 30 } as const;

const COLUMN = { events: "collectEvents", auto: "collectAuto", engagement: "collectEngagement", endings: "fileEndings" } as const satisfies Record<CollectKey, keyof Row>;

export const collectNow = (row: Pick<Row, "collectEvents" | "collectAuto" | "collectEngagement" | "fileEndings">): CollectSet => ({
  events: row.collectEvents,
  auto: [...row.collectAuto],
  engagement: row.collectEngagement,
  endings: [...row.fileEndings],
});

const bool = (raw: unknown): boolean | null => (typeof raw === "boolean" ? raw : raw === "true" || raw === "on" ? true : raw === "false" || raw === "off" ? false : null);
const ENDING = /^[a-z0-9]{1,10}$/;

export function readCollect(raw: unknown): Partial<CollectSet> | Refused {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { error: COLLECT_WORDS.refuse.shape };
  const o = raw as Record<string, unknown>;
  const out: Partial<CollectSet> = {};
  for (const key of ["events", "engagement"] as const) {
    if (o[key] === undefined) continue;
    const v = bool(o[key]);
    if (v === null) return { error: COLLECT_WORDS.refuse.flag(key) };
    out[key] = v;
  }
  if (o.auto !== undefined) {
    if (!Array.isArray(o.auto) || o.auto.some((k) => !COLLECT_AUTO.includes(k as CollectAuto))) return { error: COLLECT_WORDS.refuse.auto };
    out.auto = COLLECT_AUTO.filter((k) => (o.auto as unknown[]).includes(k));
  }
  const endings = o.file_endings ?? o.endings;
  if (endings !== undefined) {
    const list = (Array.isArray(endings) ? endings : typeof endings === "string" ? endings.split(/[\s,]+/) : null)?.map((e) => String(e).trim().toLowerCase().replace(/^\./, "")).filter(Boolean);
    if (!list || list.length > COLLECT_LIMITS.endings || list.some((e) => !ENDING.test(e))) return { error: COLLECT_WORDS.refuse.endings };
    out.endings = [...new Set(list)];
  }
  return out;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** A switch turned on, or a list that gains an item. */
function raises(key: CollectKey, wanted: unknown, now: CollectSet): boolean {
  if (key === "events" || key === "engagement") return wanted === true && !now[key];
  return (wanted as string[]).some((x) => !(now[key] as string[]).includes(x));
}

/** The latest word on a key settles its earlier ask. */
export function collectChange(row: Row, input: Partial<CollectSet>, ask: boolean): { set: Partial<Row>; asked: Record<string, unknown> | null; raised: CollectKey[]; changed: CollectKey[] } {
  const now = collectNow(row);
  const asked: Record<string, unknown> = { ...(row.askedCollect ?? {}) };
  const set: Partial<Row> = {};
  const raised: CollectKey[] = [];
  const changed: CollectKey[] = [];
  for (const key of COLLECT_KEYS) {
    const wanted = input[key];
    if (wanted === undefined) continue;
    delete asked[key];
    if (same(wanted, now[key])) continue;
    if (ask && raises(key, wanted, now)) {
      asked[key] = wanted;
      raised.push(key);
      // A list keeps what it already had and the tool kept; its new items wait.
      if (key === "auto" || key === "endings") {
        const kept = (now[key] as string[]).filter((x) => (wanted as string[]).includes(x));
        if (!same(kept, now[key])) ((set as Record<string, unknown>)[COLUMN[key]] = kept), changed.push(key);
      }
    } else {
      (set as Record<string, unknown>)[COLUMN[key]] = wanted;
      changed.push(key);
    }
  }
  return { set, asked: Object.keys(asked).length ? asked : null, raised, changed };
}

export function collectRelease(asked: Record<string, unknown> | null): Partial<Row> {
  const set: Partial<Row> = {};
  for (const key of COLLECT_KEYS) if (asked && key in asked) (set as Record<string, unknown>)[COLUMN[key]] = asked[key];
  return set;
}

export function collectAskRows(row: Row): Array<{ label: string; was: string; now: string }> {
  const asked = row.askedCollect;
  if (!asked) return [];
  const now = collectNow(row);
  const onOff = (v: boolean) => (v ? "on" : "off");
  const rows: Array<{ label: string; was: string; now: string }> = [];
  if ("events" in asked) rows.push({ label: COLLECT_WORDS.switches.events.label, was: onOff(now.events), now: onOff(asked.events === true) });
  if ("engagement" in asked) rows.push({ label: COLLECT_WORDS.switches.engagement.label, was: onOff(now.engagement), now: onOff(asked.engagement === true) });
  if ("auto" in asked) {
    const wanted = asked.auto as CollectAuto[];
    for (const k of COLLECT_AUTO) if (wanted.includes(k) !== now.auto.includes(k)) rows.push({ label: COLLECT_WORDS.switches[k].label, was: onOff(now.auto.includes(k)), now: onOff(wanted.includes(k)) });
  }
  if ("endings" in asked) rows.push({ label: COLLECT_WORDS.endings, was: now.endings.join(", "), now: (asked.endings as string[]).join(", ") });
  return rows;
}

export function collectAskWords(asked: Record<string, unknown> | null, now: CollectSet): string[] {
  if (!asked) return [];
  const adds: string[] = [];
  if (asked.events === true) adds.push(COLLECT_WORDS.switches.events.short);
  for (const k of (asked.auto as CollectAuto[] | undefined) ?? []) if (!now.auto.includes(k)) adds.push(COLLECT_WORDS.switches[k].short);
  if (asked.engagement === true) adds.push(COLLECT_WORDS.switches.engagement.short);
  const endings = ((asked.endings as string[] | undefined) ?? []).filter((e) => !now.endings.includes(e));
  return [...(adds.length ? [`${COLLECT_WORDS.willSend}: ${adds.join(", ")}`] : []), ...(endings.length ? [`${COLLECT_WORDS.endingsAdded}: ${endings.join(", ")}`] : [])];
}
