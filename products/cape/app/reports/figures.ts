/**
 * How Reports writes its figures (stage 4b, plan 02 P4), pure so each rule is
 * unit-tested: a zero denominator is a dash (MP-4), an uncertain figure says
 * which way it may be wrong ("at least" / "at most"), the board's age is the
 * time since its read plus the projector's lag, and a figure links to the calls
 * list only where the list has the same filter.
 */
export const DASH = "—";
type Bound = "at-least" | "at-most" | null;
export type BoundWord = "at least" | "at most" | null;
export const boundWord = (bound: Bound): BoundWord => bound === "at-least" ? "at least" : bound === "at-most" ? "at most" : null;

/** A rate as a whole percent: never 100% unless every one counted, never 0% unless none did. */
export function percent(rate: { num: number; den: number; value: number | null; bound: Bound }): { text: string; bound: BoundWord } {
  if (rate.value === null || rate.den === 0) return { text: DASH, bound: null };
  let p = Math.round(rate.value * 100);
  if (p === 100 && rate.num < rate.den) p = 99;
  if (p === 0 && rate.num > 0) p = 1;
  return { text: `${p}%`, bound: boundWord(rate.bound) };
}

/** A wait: m:ss, or h:mm:ss from an hour; unknown is a dash. */
export function clock(ms: number | null): string {
  if (ms === null) return DASH;
  const s = Math.round(ms / 1000), h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, rest = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${rest}` : `${m}:${rest}`;
}

/** A worklist item's time to clear, in minutes and hours. */
export function clearTime(ms: number | null): string {
  if (ms === null) return DASH;
  const minutes = Math.round(ms / 60_000);
  if (minutes < 1) return "under 1 min";
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, "0")} min`;
}

/** Past this, the board is stale and greys (`03` §2.2): a stale board that looks live is worse than none. */
export const STALE_AFTER_MS = 60_000;
/** How old the figures are: since the read landed, plus how far the projector was behind the calls at that read. */
export function freshness(now: number, fetchedAt: number, lagMs: number): { ageMs: number; stale: boolean; text: string } {
  const ageMs = Math.max(0, now - fetchedAt) + Math.max(0, lagMs), s = Math.floor(ageMs / 1000);
  const text = s < 5 ? "Updated just now" : s < 60 ? `Updated ${s} s ago` : `Updated ${Math.floor(s / 60)} min ago`;
  return { ageMs, stale: ageMs > STALE_AFTER_MS, text };
}

/**
 * The slots the day tape draws: from line open — or the first call, if it came
 * earlier — to line close, or now, or the last call, whichever is latest. A
 * day with no hours and no calls draws whole.
 */
export function tapeSpan(slots: { start: string; inHours: boolean | null; entered: number; arrivals: number }[], now: number): { from: number; to: number } {
  const used = (i: number) => slots[i].inHours === true || slots[i].entered > 0 || slots[i].arrivals > 0;
  let from = -1, to = -1;
  slots.forEach((_, i) => { if (used(i)) { if (from < 0) from = i; to = i + 1; } });
  if (from < 0) return { from: 0, to: slots.length };
  const nowIndex = slots.findIndex((s, i) => Date.parse(s.start) <= now && (i + 1 === slots.length || Date.parse(slots[i + 1].start) > now));
  return { from, to: Math.max(to, nowIndex + 1) };
}

/** The calls list's outcome filters a figure can open (`app/calls/call-filters.ts`). */
export type Drill = "answered" | "abandoned" | "missed" | "voicemail";
/**
 * Where a figure drills: the calls list, filtered to it — today or this week
 * only (the list has no custom range), and only over all lines (it has no line
 * or queue filter). Anything else gets no link rather than a wrong one. Inbound only (full review, screens I5): the
 * tiles count inbound queue visits, and the list's `answered` alone would take answered outbound calls too.
 */
export function drillHref(kind: Drill, view: { range: "today" | "week" | "custom"; narrowed: boolean }): string | null {
  if (view.range === "custom" || view.narrowed) return null;
  return `/calls?period=${view.range}&outcome=${kind}&direction=inbound`;
}

/**
 * The T and S a report's figures were measured under (CV-2), as the board
 * words them: the versions its visits carry, or — nothing left yet — what the
 * queues are set to now. More than one version is "mixed definitions" (§11.4).
 */
export function definitionsCaption(defs: { mixed: boolean; versions: { slThresholdSeconds: number; shortAbandonSeconds: number; visits?: number }[] },
  queues: { slThresholdSeconds: number; shortAbandonSeconds: number }[]): { within: string; short: string; mixed: boolean } {
  const source = defs.versions.length ? defs.versions : queues;
  const list = (values: number[]) => [...new Set(values)].sort((a, b) => a - b).map(v => `${v} s`).join(" or ");
  const t = list(source.map(v => v.slThresholdSeconds)), s = list(source.map(v => v.shortAbandonSeconds));
  return { within: t ? `within ${t}` : "within T", short: s ? `under ${s}` : "under S", mixed: defs.mixed };
}

/**
 * Stage 4c (plan 02 P5): an agent's talk, hold and wrap as the Agents table writes them — h:mm:ss / m:ss like the
 * waits. Talk with no timed call is a dash, never 0:00, and the calls whose talk Cape could not time are said beside
 * it ("2 untimed"); hold is over the timed calls only, so it is a dash with them; a wrap ended by the grace or the next
 * call rather than a wrap-up is said too ("1 inferred").
 */
export function agentTimes(a: { talk: { ms: number; timed: number; untimed: number }; hold: { ms: number }; wrap: { ms: number; n: number; inferred: number } }):
  { talk: string; talkNote: string | null; hold: string; wrap: string; wrapNote: string | null } {
  return {
    talk: a.talk.timed ? clock(a.talk.ms) : DASH, talkNote: a.talk.untimed ? `${a.talk.untimed} untimed` : null,
    hold: a.talk.timed ? clock(a.hold.ms) : DASH,
    wrap: a.wrap.n ? clock(a.wrap.ms) : DASH, wrapNote: a.wrap.inferred ? `${a.wrap.inferred} inferred` : null,
  };
}
